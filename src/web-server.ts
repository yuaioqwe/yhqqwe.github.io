import {planSummary, summaryContext, summaryPolicy, summaryThreshold, loadSummaryConfig, summaryBudget, summaryPrompt} from './history-summary.js';
import {outcomeNotice, budgetShortfallNotice, costLimitNotice} from './outcome-notice.js';
import { validChange, publicHistory } from "./data-change.js";
// Day 5+：分诊系统的 Web MVP —— 一个进程同时提供页面和接口
// 接口：GET /api/health · POST /api/triage(SSE) · GET /api/approvals · POST /api/approvals/:id/approve|deny
//       GET /api/tickets · GET /api/runs
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { runAgentLoop, type AgentTool } from "@earendil-works/pi-agent-core";
import type { Message, UserMessage } from "@earendil-works/pi-ai";

import { gatewayModel, models } from "./model.js";
import { BudgetGuard, DEFAULT_BUDGET, demoBudgetShortfall } from "./budget-guard.js";
import { createApproval, claim, consume, deny, listApprovals } from "./approval-store.js";
import { evaluate, summarize, type Mode, type ToolMeta } from "./policy.js";
import { resolveProject, resolveProjectScope, projectListText, PROJECTS, type TargetProject } from "./projects.js";
import { createLogSearchTool } from "./tools/log-search.js";
import { createCodeSearchTool, createCodeReadTool } from "./tools/code-search.js";
import { createWikiLookupTool, wikiLookupDefinition } from "./tools/wiki-lookup.js";
import { createApplyPatchTool, applyPatchDefinition } from "./tools/apply-patch.js";
import { createDbSchemaTool, createDbQueryTool, dbSchemaDefinition, dbQueryDefinition } from "./tools/db-query.js";
import {
  createTicketCreateTool,
  ticketCreateDefinition,
  ticketCreateHandler,
  type TicketCreateArgs,
} from "./tools/ticket-create.js";

import { createHmac } from "node:crypto";
import { langfuseStatus, recordLangfuseTrace } from "./langfuse.js";
import { listOnlineReviewSamples, sampleOnlineReview } from "./review-sample.js";
import { evaluateRelease } from "./release-status.js";

const PORT = Number(process.env.WEB_PORT ?? 8790);
const SECRET = process.env.WEB_SECRET ?? "triage-dev-secret";

type Role = "admin";
const USERS: Record<string, { pass: string; role: Role; name: string }> = {
  admin: { pass: "admin123", role: "admin", name: "管理员" },
};

const sign = (user: string) => `${user}.${createHmac("sha256", SECRET).update(user).digest("hex").slice(0, 24)}`;

function currentUser(req: IncomingMessage): { user: string; role: Role; name: string } | null {
  const raw = req.headers.cookie ?? "";
  const hit = raw.split(";").map(s => s.trim()).find(s => s.startsWith("triage_sid="));
  if (!hit) return null;
  const token = decodeURIComponent(hit.slice("triage_sid=".length));
  const [user] = token.split(".");
  if (user !== "admin") return null;
  if (sign(user) !== token) return null;
  return { user, role: USERS[user].role, name: USERS[user].name };
}

const audit = async (actor: string, action: string, target: string, result: string) => {
  try {
    const { appendFile, mkdir } = await import("node:fs/promises");
    await mkdir("data", { recursive: true });
    await appendFile("data/audit.jsonl", JSON.stringify({ at: new Date().toISOString(), actor, action, target, result }) + "\n", "utf-8");
  } catch { /* 审计失败不影响主流程 */ }
};
const ROOT = process.cwd();
const RUNS = path.join("data", "runs.jsonl");

const META = new Map<string, ToolMeta>([
  ["log_search", { name: "log.search", risk: "read" }],
  ["code_search", { name: "code.search", risk: "read" }],
  ["code_read", { name: "code.read", risk: "read" }],
  [wikiLookupDefinition.modelName, { name: wikiLookupDefinition.name, risk: "read" }],
  [applyPatchDefinition.modelName, { name: applyPatchDefinition.name, risk: "write" }],
  [dbSchemaDefinition.modelName, { name: dbSchemaDefinition.name, risk: "read" }],
  [dbQueryDefinition.modelName, { name: dbQueryDefinition.name, risk: "read" }],
  [ticketCreateDefinition.modelName, { name: ticketCreateDefinition.name, risk: "write" }],
]);

function buildSystemPrompt(project: TargetProject, hasLogs = false): string {
  return [
    "你是内部研发分诊助手。优先核实反馈，不预设有故障或需要建单。",
    `本次只查这个项目：${project.name}（id=${project.id}，代码根 ${project.root}）。不要搜其他仓库，更不要搜 agent 自己的代码。`,
    "规则：先查证据再下结论；查不到就说查不到，不要猜。",
    "顺序：log_search 用时间窗+错误码收窄 → code_search 用日志原话找文件 → symbol+kind=def 定位置 → code_read 读实现 → 最后给结论。",
    "涉及业务链路时先 wiki_lookup(query=用户原话) 做场景路由，只在需要时看 links 或 deps，已有直接证据且解答充分就停止；wiki 的 commit 与当前 revision 不一致（STALE）就要回代码核验。",
    "咨询、调查、仅提供建议时只读。证据不足说明缺口，不得凭猜测申请审批。代码问题不建工单；用户明确要求修复才用 apply_patch 在当前项目独立副本免审批修改，必须按返回状态说明是否编译、测试、失败原因和副本路径，编译或测试代码失败时基于原仓重提完整补丁，最多三次，不得称已合并或把未测试说成通过。",
    "只有明确要求处理数据异常且已查到异常记录才可用 ticket_create，必须带 project、具体 SQL、impact、rollback 和证据。批准仅登记工单，不执行 SQL。",
    "要确认数据事实（金额、库存、数量、状态）用 db_schema 看表结构、db_query 做只读查询；数据有错但不是代码 bug 时不要改代码，改写 ticket_create 建数据工单。",
    "",
    "【答复】普通咨询只写三句：结论、一条可复查的关键证据（相对路径:行或表名及样本范围）、最小下一步。控制在160字内，不用标题、表格、过程复述。明确要求详细时再展开。未复现不代表不可能，账面差异不代表实际扣款，不得把猜测写成原因。续查可以引用有来源的历史工具结果，明确是此前查询；当前轮未执行查询或读取时，不得声称刚查过。历史回答本身不是原始证据；若原始证据不足、或要确认新的代码或数据事实，先用对应只读工具核实，不能凭未检索断言文件、字段或入口不存在。总结只覆盖用户指代的当前问题。中断只报已核实事实及缺口。",
    "【修改计算逻辑】先读取展示端和落库端的完整计算规则，逐项核对附加费用（如运费）、减免、精度与单位；只改变不可信输入的来源，保留既有业务口径。用真实样本对照改前期望值与新公式，不一致先修正方案。只说明改动、副本、编译及业务验证状态。",
    "不要出现内部实现词：知识库、wiki、commit、STALE、revision、版本号、code_search、code_read、wiki_lookup、log_search、db_query、工具调用次数、命中 0 处 之类的过程描述。",
    "知识库与代码不一致时以代码为准，直接给业务结论，不要向客户解释核验/比对的过程。",
    "核验过程自己做完就行；确实查不到就直说哪块缺（例如“这个仓库里没有这部分代码/数据”），并给出下一步选项。",
  ].join("\n");
}

const json = (res: ServerResponse, code: number, body: unknown) => {
  res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
};

const body = async (req: IncomingMessage): Promise<Record<string, unknown>> => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const raw = Buffer.concat(chunks).toString("utf-8").trim();
  return raw ? JSON.parse(raw) : {};
};

let busy = false;

/** 会话历史：key = 用户:会话ID，值 = pi 的完整消息列表（内存 + 落盘 data/sessions/<user>.json） */
import {createHash as buildHash} from 'node:crypto';
const runtimeBuild='v0.6.19-'+buildHash('sha256').update(['src/web-server.ts','src/tools/code-search.ts','src/request-window.ts','src/turn-context.ts','src/task-memory.ts','src/history-summary.ts','src/outcome-notice.ts','src/projects.ts','src/budget-guard.ts','web/index.html'].map(file=>readFileSync(file,'utf8')).join('\n')).digest('hex').slice(0,8);
const HISTORY = new Map<string, any[]>();
import {renameSync,rmSync} from 'node:fs';
import {resumeTask,workingHistory} from './task-memory.js';
import {guardWindow, WINDOW_STOP, WINDOW_NOTICE, checkWindow} from './request-window.js';
const SESS_DIR = path.join("data", "sessions");

const sessionKey = (user: string, sessionId: string) => `${user}:${sessionId}`;

type StoredSession = { state?:TaskState;  id: string; title: string; createdAt: number; updatedAt: number; messages: any[] };
const sessFile = (user: string) => path.join(SESS_DIR, `${user}.json`);
function readSessions(user: string): Record<string, StoredSession> {
  try {
    const f = sessFile(user);
    if (!existsSync(f)) return {};
    return JSON.parse(readFileSync(f, "utf-8")) as Record<string, StoredSession>;
  } catch { throw new Error('SESSION_READ_FAILED'); }
}
function writeSessions(user: string, map: Record<string, StoredSession>) {
  mkdirSync(SESS_DIR,{recursive:true});
  const dest=sessFile(user),temp=dest+'.'+randomUUID()+'.tmp';
  try {
    writeFileSync(temp,JSON.stringify(map),'utf-8');
    renameSync(temp,dest);
  } finally {rmSync(temp,{force:true});}
}
function titleOf(messages: any[], fallback = "新会话"): string {
  const u = messages.find((m) => m.role === "user");
  if (!u) return fallback;
  const t = typeof u.content === "string" ? u.content : Array.isArray(u.content) ? u.content.map((c: any) => c.text ?? "").join("") : "";
  return (t || fallback).replace(/\s+/g, " ").trim().slice(0, 28) || fallback;
}
/** 会话历史：先内存，内存没有就读盘（进程重启不丢） */
function getHistory(user: string, sessionId: string): any[] {
  const k = sessionKey(user, sessionId);
  if (HISTORY.has(k)) return HISTORY.get(k)!;
  const stored = readSessions(user)[sessionId];
  if (stored?.messages) {
    HISTORY.set(k, stored.messages);
    return stored.messages;
  }
  return [];
}
function persistSession(user: string, sessionId: string, messages: any[], state:TaskState) {
  const map = readSessions(user);
  const prev = map[sessionId];
  map[sessionId] = {
    id: sessionId,
    state,
    title: prev?.title && prev.title !== "新会话" ? prev.title : titleOf(messages),
    createdAt: prev?.createdAt ?? Date.now(),
    updatedAt: Date.now(),
    messages,
  };
  writeSessions(user, map);
}

import {checkpoint,type TaskState} from './turn-context.js';

function plainTranscript(messages: any[]) {
  messages = publicHistory(messages);
  const out: Array<{ role: string; text: string; at?: string; budgetStop?: unknown }> = [];
  for (const m of messages) {
    if (m.role !== "user" && m.role !== "assistant") continue;
    const text = Array.isArray(m.content)
      ? m.content.filter((p: any) => p.type === "text").map((p: any) => p.text ?? "").join("")
      : String(m.content ?? "");
    if (!text.trim()) continue;
    // codex 的 phase 概念：带工具调用的 assistant 文本 = 过程（commentary），最后一条 = 最终回答
    const hasTools =
      (Array.isArray((m as any).toolCalls) && (m as any).toolCalls.length > 0) ||
      (Array.isArray(m.content) && m.content.some((p: any) => p?.type === "toolCall"));
    const role = m.role === "assistant" && hasTools ? "commentary" : m.role;
    const row:any={ role, text, at: m.timestamp ? new Date(m.timestamp).toISOString() : undefined };
    if((m as any).budgetStop) row.budgetStop=(m as any).budgetStop;
    out.push(row);
  }
  return out;
}

function reviewPair(dir:unknown,file:string){
  if(typeof dir!=='string'||!/^fix-[a-f0-9-]{36}$/.test(path.basename(dir))||path.dirname(path.resolve(dir))!==path.resolve(process.env.TRIAGE_DATA_DIR??'data','workspaces'))return;
  try{const pairs=JSON.parse(readFileSync(path.resolve(dir,'../../review-pairs',path.basename(dir)+'.json'),'utf8'));
    return pairs.find((item:any)=>item.file===file);
  }catch{return;}
}
function toTranscript(messages:any[],includeReview=true){
  const rows:any[]=[];
  let steps:string[]=[], edits:any[]=[], start=0;
  const names:Record<string,string>={code_read:'读取代码',code_search:'搜索代码',db_query:'查询数据',db_schema:'查看表结构',wiki_lookup:'查阅业务规则',apply_patch:'应用补丁',log_search:'查询日志',ticket_create:'申请数据工单'};
  for(const m of publicHistory(messages)){
    if(m.role==='toolResult'){
      steps.push((names[m.toolName]??'执行工具')+(m.isError?' · 失败':''));
      if(m.toolName==='apply_patch'&&!m.isError&&Array.isArray(m.details?.changes)){
        for(const c of m.details.changes)if(c.file&&c.diff)edits.push({file:c.file,diff:c.diff,pair:includeReview?reviewPair(m.details.dir,c.file):undefined,status:m.details.verification?.status});
      }
      continue;
    }
    const row=plainTranscript([m])[0];if(!row)continue;
    if(row.role==='user'){start=m.timestamp;steps=[];edits=[];rows.push(row);continue;}
    if(row.role==='commentary')continue;
    rows.push({...row,steps,edits,elapsed:start&&m.timestamp>=start?m.timestamp-start:null});steps=[];edits=[];start=0;
  }
  return rows;
}

async function handleTriage(req: IncomingMessage, res: ServerResponse, user: string) {
  if (busy) return json(res, 429, { error: "上一轮还在跑，稍等" });
  const payload = await body(req);
  const sessionId = String(payload.sessionId ?? "default");
  const key = sessionKey(user, sessionId);
  const task = String(payload.task ?? "").trim() ||
    "客户反馈：登录大约 30 分钟后被强制退出。请先查日志定位（data/logs 下 2026-12-08），再看代码确认原因，最后建一张工单记录。";
  const mode: Mode = payload.mode === "execute" ? "execute" : "plan";

  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache",
    connection: "keep-alive",
  });
  const send = (event: unknown) => res.write(`data: ${JSON.stringify(event)}\n\n`);

  busy = true;
  const traceId = randomUUID();
  const startedAt = new Date();
  const guard = new BudgetGuard({
    ...DEFAULT_BUDGET,
    maxToolCalls: Number(process.env.BUDGET_MAX_TOOL_CALLS ?? 60),
    maxTurns: Number(process.env.BUDGET_MAX_TURNS ?? 30),
    maxTotalTokens: Number(process.env.BUDGET_MAX_TOKENS ?? 200_000),
  });
  const shortfall = demoBudgetShortfall();
  if (shortfall) guard.stopWith('COST_BUDGET_EXCEEDED', `预算不足：可用 ${shortfall.currency} ${shortfall.available}，低于本次所需 ${shortfall.required}`);
  let toolSeq = 0;
  let turn = 0;
  const seqByCall = new Map<string, number>();
  const createdApprovals: string[] = [];

  send({ type: "start", traceId, mode, task });

  // 目标项目作用域：显式传 project 优先 → 任务文本 → 本会话历史里说过的话
  let history = getHistory(user, sessionId);
  const prior=readSessions(user)[sessionId]?.state;
  const histText = history.filter(m=>m.role==='user').slice(-1).map(m=>String(m.content)).join(' ');
  // 项目作用域：界面显式选中的项目优先；未指定时才从任务文本、既有会话推断。
  const project = resolveProjectScope(
    payload.project == null ? undefined : String(payload.project), task, prior?.project, histText,
  );
  const transcriptHistory=history;
  const priorState=resumeTask(prior,project.id,task);
  const taskId=priorState?.taskId??traceId;
  const summaryConfig=loadSummaryConfig();
  const policy=summaryPolicy(gatewayModel.contextWindow, 2048, undefined, summaryConfig.thresholdPercent);
  const threshold=policy.threshold;
  const plan=planSummary(history,project.id,threshold ? prior?.historySummary : undefined,threshold);
  let savedSummary=plan.prev;
  let context=[...(savedSummary ? [summaryContext(savedSummary.text)] : []),...plan.view];
  let summaryRun:{status:string; ms?:number; tokens?:number; before?:number; after?:number; targetTokens?:number}={status:'not_triggered'};
  let summaryNotice='';
  let output={contentTokens:0,windowCap:0,target:0};
  const windowChecks: ReturnType<typeof checkWindow>[] = [];
  const gatedStream = guardWindow(models.streamSimple.bind(models), check=>windowChecks.push(check));
  send({ type: "project", id: project.id, name: project.name });

  try {
    const logsDir = path.join("data", "logs", project.id);
    const hasLogs = existsSync(logsDir);
    const tools: AgentTool[] = [
      createLogSearchTool(logsDir),
      createCodeSearchTool(project.root),
      createCodeReadTool(project.root),
      createWikiLookupTool(undefined, project.root),
      createApplyPatchTool({root:project.root}),
      createDbSchemaTool(project.db),
      createDbQueryTool(project.db),
      createTicketCreateTool(),
    ];

    const userMessage = { role: "user", content: task, timestamp: Date.now() } as UserMessage;

    if (plan.trigger && !shortfall) {
      const start=Date.now();
      output=summaryBudget(plan.prefix, policy.window);
      const systemPrompt=summaryPrompt(output.target);
      const source=JSON.stringify({previous:savedSummary?.text, history:plan.prefix.map(m=>({role:m.role,traceId:m.traceId,content:m.content}))});
      const input:Message={role:'user',content:source,timestamp:Date.now()};
      const summaryCheck=checkWindow(gatewayModel.contextWindow,Math.min(gatewayModel.maxTokens,output.windowCap),{system:systemPrompt,messages:[{role:input.role,content:input.content}]});
      let usage=0;
      try {
        if(summaryCheck.blocked) throw new Error('input_window');
        send({type:'history_summary',status:'running',targetTokens:output.target});
        // Hermes does not put a wire max_tokens cap on the summary call; the prompt
        // carries the token target and a length-truncated summary is rejected.
        const response=await gatedStream(gatewayModel,{systemPrompt,messages:[input]},{signal:AbortSignal.timeout(25000)}).result();
        usage=response.usage?.totalTokens ?? 0;
        const budgetStop=guard.recordModelUsage(response.usage);
        if(budgetStop) throw new Error('budget_stop');
        if(response.stopReason==='length') throw new Error('truncated');
        if(response.stopReason!=='stop') throw new Error('summary_failed');
        const text=response.content.flatMap(c=>c.type==='text'?[c.text]:[]).join('').trim();
        const candidate=[summaryContext(text),...plan.suffix];
        const size=(items:any[])=>Buffer.byteLength(JSON.stringify(items.map(m=>m.content)),'utf8');
        const before=size(context),after=size(candidate);
        if(!text||after>before*0.9) throw new Error('no_gain');
        savedSummary={project:project.id,through:plan.through,text};
        context=candidate;
        summaryRun={status:'completed',ms:Date.now()-start,tokens:usage,before,after,targetTokens:output.target};
      } catch(e) {
        const reason=(e as Error).message;
        const status=reason==='no_gain'?'no_gain':reason==='input_window'?'input_window':reason==='truncated'?'truncated':'failed';
        summaryRun={status,ms:Date.now()-start,tokens:usage,targetTokens:output.target};
        summaryNotice=reason==='truncated'
          ? '本轮未完成：旧历史摘要被输出上限截断，未采用残缺摘要，未继续发送调查请求。原始记录已保留；请缩小调查范围，或在新会话分步调查。'
          : '本轮未完成：旧历史摘要未能安全缩减上下文，未继续发送调查请求。原始记录已保留；请缩小调查范围，或在新会话分步调查。';
      }
      send({type:'history_summary',...summaryRun});
    }
    const messages = (summaryNotice || shortfall) ? [userMessage] : await runAgentLoop(
        [userMessage],
        { systemPrompt: buildSystemPrompt(project, hasLogs)+`\n当前模式 ${mode}。简短追问要承接最近的具体问题；要求修复时先复核对应源码，execute 下确认缺陷后实际调用 apply_patch，不重复索要已有信息。plan 只读。没有成功写入证据不得称已修改。历史推测不是事故结论。`, messages: context as never, tools },
      {
        model: gatewayModel,
        convertToLlm: (items) => items.filter((item): item is Message =>
          item.role === "user" || item.role === "assistant" || item.role === "toolResult"),
        reasoning: undefined,
        maxTokens: 2048,
        beforeToolCall: async (context) => {
          const meta = META.get(context.toolCall.name);
          if (!meta) return undefined;
          const decision = evaluate(meta, mode);

          if (decision.action !== "deny") {
            const blocked = guard.beforeToolCall(context);
            if (blocked?.block) {
              send({ type: "policy_deny", tool: meta.name, reason: String(blocked.reason ?? "预算拦下") });
              return blocked;
            }
          }

          if (decision.action === "deny") {
            send({ type: "policy_deny", tool: meta.name, reason: decision.reason });
            return { block: true, reason: `${decision.code}：${decision.reason}`, terminate: true };
          }

          if (decision.action === "confirm") {
            const args = { ...(context.args as Record<string, unknown>), project: project.id };
            if (!validChange(meta.name,args)) return {block:true,reason:"只接受有依据、含明确变更 SQL 的数据工单；不要为代码或调查建单"};
            const approval = createApproval({
              traceId,
              toolName: meta.name,
              args,
              summary: summarize(meta.name, args),
              risk: meta.risk,
              reason: decision.reason,
            });
            createdApprovals.push(approval.id);
            send({
              type: "approval_created",
              id: approval.id,
              summary: approval.summary,
              hash: approval.argsHash.slice(0, 16),
              expiresAt: approval.expiresAt,
            });
            return {
              block: true,
              reason: `AWAITING_APPROVAL：已生成审批单 ${approval.id}，本次未执行。`,
              terminate: true,
            };
          }

          return undefined;
        },
        shouldStopAfterTurn: (context) => guard.afterTurn(context),
      },
      async (event) => {
        if (event.type === "turn_start") turn += 1;
        if (event.type === "tool_execution_start") {
          toolSeq += 1;
          const callId = (event as { toolCallId?: string }).toolCallId;
          if (callId) seqByCall.set(callId, toolSeq);
          send({ type: "tool_start", seq: toolSeq, turn, tool: event.toolName, args: event.args });
        }
        if (event.type === "tool_execution_end") {
          const text =
            (event.result as { content?: Array<{ type: string; text?: string }> } | undefined)?.content?.[0]?.text ?? "";
          const callId = (event as { toolCallId?: string }).toolCallId;
          send({
            type: "tool_end",
            seq: (callId && seqByCall.get(callId)) || toolSeq,
            turn,
            tool: event.toolName,
            isError: Boolean(event.isError),
            text: String(text).slice(0, 1200),
          });
        }
        if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
          send({ type: "delta", turn, text: event.assistantMessageEvent.delta });
        }
      },
      undefined,
      gatedStream,
    );

    let last = [...messages].reverse().find((m) => m.role === "assistant");
    // pi-agent-core 在「模型这次调用失败(stopReason=error/aborted)」时会直接 return，
    // 既不走 shouldStopAfterTurn 也不给文字 → 这里把它记成一个明确的停止原因
    const lastStopReason = (last as any)?.stopReason;
    const upstreamErr = lastStopReason === "error" || lastStopReason === "aborted"
      ? String((last as any)?.errorMessage || lastStopReason)
      : "";
    let final = last && Array.isArray((last as { content?: unknown }).content)
      ? (last as { content: Array<{ type: string; text?: string }> }).content
          .filter((p) => p.type === "text")
          .map((p) => p.text ?? "")
          .join("")
      : "";
    // 「最后一条 assistant 还在发 toolCall」= 这轮被掐断了，只有过程旁白没有结论
    const lastHadTools = !!last && Array.isArray((last as any).content) && (last as any).content.some((x: any) => x?.type === "toolCall");

    const windowBlocked = upstreamErr === WINDOW_STOP;
    const guarded = guard.snapshot();
    const costBlocked = guarded.stop?.code === 'COST_BUDGET_EXCEEDED';
    const budgetText = costBlocked ? (shortfall ? budgetShortfallNotice(shortfall) : costLimitNotice(guarded.costUsd, guard.budget.maxCostUsd)) : '';
    const budgetStop = shortfall ? {...shortfall, modelRequests:0} : costBlocked ? {kind:'cost_limit',currency:'USD',usedUsd:guarded.costUsd,limitUsd:guard.budget.maxCostUsd} : undefined;
    const awaitingApproval = createdApprovals.length > 0 && !guarded.stop;
    const stopEarly = costBlocked ? 'COST_BUDGET_EXCEEDED' : summaryNotice ? 'HISTORY_SUMMARY_STOPPED' : windowBlocked ? WINDOW_STOP : upstreamErr ? "UPSTREAM_ERROR"
      : awaitingApproval ? "AWAITING_APPROVAL" : guarded.stop?.code;
    if (windowBlocked || costBlocked || !final.trim() || lastHadTools || (stopEarly && stopEarly !== 'COMPLETED')) {
      const edited=messages.some((m:any)=>m.role==='toolResult' && m.toolName==='apply_patch' && !m.isError && m.details?.changes?.length);
      final=costBlocked ? budgetText : summaryNotice || (windowBlocked ? WINDOW_NOTICE + (edited ? ' 已有代码副本，请先核查变更，不要重复提交。' : '')
        : outcomeNotice(stopEarly??'EMPTY',toolSeq,createdApprovals.length,edited));
      messages.push({role:'assistant',content:[{type:'text',text:final}],timestamp:Date.now(),stopReason:'error',runtimeNotice:true,...(budgetStop?{budgetStop}: {})} as any);
      last=[...messages].reverse().find(m=>m.role==="assistant");
    }
    const merged=[...transcriptHistory,...messages.map((m:any)=>({...m,traceId,taskId,triageProject:project.id}))];
    const snapshot = guard.snapshot();
    // 被审批拦下 / 上游报错时 guard 没写 stop，补一个稳定 code
    if (!snapshot.stop) {
      snapshot.stop = summaryNotice ? {code:'HISTORY_SUMMARY_STOPPED',detail:summaryNotice,atTurn:snapshot.turn,atToolCall:snapshot.toolCalls} : windowBlocked
        ? { code: WINDOW_STOP, detail: WINDOW_NOTICE, atTurn: snapshot.turn, atToolCall: snapshot.toolCalls }
        : createdApprovals.length
        ? { code: "AWAITING_APPROVAL", detail: `生成 ${createdApprovals.length} 张审批单，等待人工确认`, atTurn: snapshot.turn, atToolCall: snapshot.toolCalls }
        : upstreamErr
          ? { code: "UPSTREAM_ERROR", detail: upstreamErr.slice(0, 200), atTurn: snapshot.turn, atToolCall: snapshot.toolCalls }
          : { code: "ENDED", detail: "循环结束但没有停止原因", atTurn: snapshot.turn, atToolCall: snapshot.toolCalls };
    }
    const state=checkpoint(project.id,priorState,task,messages,(last as any)?.runtimeNotice?priorState?.lastAnswer??'':final);
    persistSession(user,sessionId,merged,{...state,historySummary:savedSummary??prior?.historySummary,taskId,traceId,stop:snapshot.stop?.code,approvals:createdApprovals.map(String)});
    HISTORY.set(key,merged);
    const run = {
      traceId,sessionId,taskId,project:project.id,build:runtimeBuild,windowChecks,summaryRun,budgetStop,
      at: new Date().toISOString(),
      task,
      stop: snapshot.stop?.code ?? "UNKNOWN",
      stopDetail: snapshot.stop?.detail ?? "",
      turns: snapshot.turn,
      toolCalls: snapshot.toolCalls,
      tokens: snapshot.tokens,
      costUsd: snapshot.costUsd,
      durationMs: snapshot.durationMs,
      approvals: createdApprovals,
    };
    try {
      const { appendFile, mkdir } = await import("node:fs/promises");
      await mkdir("data", { recursive: true });
      await appendFile(RUNS, `${JSON.stringify(run)}\n`, "utf-8");
    } catch { /* 记账失败不影响主流程 */ }
    try {
      await recordLangfuseTrace({
        traceId,
        name: "triage-agent",
        sessionId,
        userId: user,
        input: { task, project: project.id, mode },
        output: { final: final.slice(0, 4000) },
        metadata: { build: runtimeBuild, stop: run.stop, turns: run.turns, toolCalls: run.toolCalls, tokens: run.tokens, costUsd: run.costUsd, durationMs: run.durationMs, approvals: run.approvals.length, budgetStop: run.budgetStop ?? null, summaryRun: run.summaryRun },
        startTime: startedAt,
        endTime: new Date(),
      });
    } catch { /* 可观测失败不影响主流程 */ }

    send({ type: "done", traceId, final, snapshot: run, transcript: toTranscript(merged) });
  } catch (error) {
    send({ type: "error", message: (error as Error).message });
  } finally {
    busy = false;
    res.end();
  }
}

async function handleApprove(id: string, res: ServerResponse, actor = "cli") {
  const claimed = claim(id);
  if (!claimed.ok) return json(res, 409, { ok: false, code: claimed.code, message: claimed.message });

  const approval = claimed.approval;
  try {
    let result: unknown;
    if (approval.toolName === "ticket.create") {
      result = await ticketCreateHandler(approval.args as TicketCreateArgs);
    } else {
      throw new Error(`没有为 ${approval.toolName} 注册执行器`);
    }
    consume(id, result);
    await audit(actor, "approve", id, "ok");
    return json(res, 200, { ok: true, result });
  } catch (error) {
    await audit(actor, "approve", id, "failed");
    return json(res, 500, { ok: false, code: "EXEC_FAILED", message: (error as Error).message });
  }
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://127.0.0.1:${PORT}`);
  const p = url.pathname;

  try {
    if (req.method === "GET" && (p === "/" || p === "/index.html")) {
      const html = await readFile(path.join(ROOT, "web", "index.html"), "utf-8");
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store, must-revalidate",   // 改完立刻生效，避免浏览器用旧页面
      });
      return res.end(html);
    }

    if (req.method === "POST" && p === "/api/login") {
      const payload = await body(req);
      const user = String(payload.user ?? "").trim();
      const pass = String(payload.pass ?? "");
      const found = user === "admin" ? USERS.admin : undefined;
      if (!found || found.pass !== pass) return json(res, 401, { ok: false, error: "用户名或密码不对" });
      res.setHeader("set-cookie", `triage_sid=${sign(user)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=28800`);
      await audit(user, "login", "-", "ok");
      return json(res, 200, { ok: true, user, role: found.role, name: found.name });
    }

    if (req.method === "POST" && p === "/api/logout") {
      res.setHeader("set-cookie", "triage_sid=; Path=/; HttpOnly; Max-Age=0");
      return json(res, 200, { ok: true });
    }

    if (req.method === "GET" && p === "/api/me") {
      const me = currentUser(req);
      return me ? json(res, 200, { ok: true, ...me, canApprove: me.role === "admin" }) : json(res, 401, { ok: false });
    }

    if (req.method === "GET" && p === "/api/health") {
      let gateway = "down";
      try {
        const r = await fetch("http://127.0.0.1:8090/healthz", { signal: AbortSignal.timeout(1500) });
        gateway = r.ok ? "ok" : `http ${r.status}`;
      } catch { gateway = "down"; }
      const policy=summaryPolicy(gatewayModel.contextWindow, 2048, undefined, loadSummaryConfig().thresholdPercent);
      let release = null;
      try { if (existsSync("data/release-status.json")) release = JSON.parse(readFileSync("data/release-status.json", "utf-8")); } catch {}
      return json(res, 200, { ok: true, gateway, build:runtimeBuild, summaryThreshold:policy.threshold, summaryPolicy:policy, budgetPreflight:demoBudgetShortfall() ?? null, langfuse:langfuseStatus(), release, busy, port: PORT });
    }

    const me = currentUser(req);

    if (req.method === "GET" && p === "/api/release") {
      if (!me) return json(res, 401, { error: "未登录" });
      return json(res, 200, await evaluateRelease());
    }

    if (req.method === "POST" && p === "/api/review/sample") {
      if (!me) return json(res, 401, { error: "未登录" });
      if (me.role !== "admin") return json(res, 403, { error: "FORBIDDEN" });
      const out = await sampleOnlineReview({ rate: Number(process.env.REVIEW_SAMPLE_RATE ?? 0.2), limit: Number(process.env.REVIEW_SAMPLE_LIMIT ?? 5) });
      await audit(me.user, "review-sample", "-", "ok");
      return json(res, 200, { ok: true, ...out, items: await listOnlineReviewSamples(30) });
    }

    if (req.method === "GET" && p === "/api/review/samples") {
      if (!me) return json(res, 401, { error: "未登录" });
      return json(res, 200, { items: await listOnlineReviewSamples(30) });
    }

    if (req.method === "GET" && p === "/api/approvals") {
      if (!me) return json(res, 401, { error: "未登录" });
      return json(res, 200, { items: listApprovals().filter(a=>validChange(a.toolName,a.args)).slice(-30).reverse() });
    }

    const approveMatch = p.match(/^\/api\/approvals\/([\w-]+)\/(approve|deny)$/);
    if (req.method === "POST" && approveMatch) {
      if (!me) return json(res, 401, { error: "未登录" });
      if (me.role !== "admin") return json(res, 403, { error: "FORBIDDEN：写操作需要审批人角色" });
      const [, id, action] = approveMatch;
      if (action === "deny") {
        const result = deny(id);
        await audit(me.user, "deny", id, result.ok ? "ok" : String(result.code));
        return json(res, result.ok ? 200 : 409, result);
      }
      const candidate=listApprovals().find(a=>a.id===id);
      if(!candidate || !validChange(candidate.toolName,candidate.args)) return json(res,409,{error:"DATA_TICKET_ONLY"});
      const out = await handleApprove(id, res, me.user);
      return out;
    }

    if (req.method === "GET" && p === "/api/tickets") {
      if (!me) return json(res, 401, { error: "未登录" });
      const file = path.join("data", "tickets.jsonl");
      const items = existsSync(file)
        ? readFileSync(file, "utf-8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)).reverse().slice(0, 30)
        : [];
      return json(res, 200, { items });
    }

    if (req.method === "GET" && p === "/api/runs") {
      if (!me) return json(res, 401, { error: "未登录" });
      const items = existsSync(RUNS)
        ? readFileSync(RUNS, "utf-8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)).reverse().slice(0, 30)
        : [];
      return json(res, 200, { items });
    }

    if (req.method === "POST" && p === "/api/triage") {
      if (!me) return json(res, 401, { error: "未登录" });
      return handleTriage(req, res, me.user);
    }

    if (req.method === "GET" && p === "/api/sessions") {
      if (!me) return json(res, 401, { error: "未登录" });
      const map = readSessions(me.user);
      const items = Object.values(map)
        .map((s) => {
          const transcript = toTranscript(s.messages,false);
          const firstUser = s.messages.find((m) => m.role === "user");
          return { id:s.id, project:s.state?.project ?? firstUser?.triageProject,
            title:s.title, updatedAt:s.updatedAt, count:transcript.length,
            firstQuestion:transcript.find((m) => m.role === "user")?.text ?? "" };
        })
        .sort((a, b) => b.updatedAt - a.updatedAt);
      return json(res, 200, { items });
    }

    if(req.method==='PATCH' && p.startsWith('/api/sessions/')){
      if(!me)return json(res,401,{error:'未登录'});
      const sid=decodeURIComponent(p.slice('/api/sessions/'.length));
      const title=String((await body(req)).title??'').trim();
      if(!title||title.length>60||/[\r\n]/.test(title))return json(res,400,{error:'标题限 1–60 字'});
      const map=readSessions(me.user);
      if(!Object.hasOwn(map,sid))return json(res,404,{error:'会话不存在'});
      map[sid].title=title;writeSessions(me.user,map);
      return json(res,readSessions(me.user)[sid]?.title===title?200:500,{title});
    }
    if (req.method === "DELETE" && p.startsWith("/api/sessions/")) {
      if (!me) return json(res, 401, { error: "未登录" });
      const sid = decodeURIComponent(p.slice("/api/sessions/".length));
      const map = readSessions(me.user);
      if(busy)return json(res,409,{error:"正在处理请求，请稍后删除"});
      if(!Object.hasOwn(map,sid))return json(res,404,{error:"会话不存在"});
      delete map[sid];
      writeSessions(me.user, map);
      if(Object.hasOwn(readSessions(me.user),sid))return json(res,500,{error:"删除失败"});
      HISTORY.delete(sessionKey(me.user, sid));
      await audit(me.user, "delete-session", sid, "ok");
      return json(res, 200, { ok: true });
    }

    if (req.method === "GET" && p === "/api/history") {
      if (!me) return json(res, 401, { error: "未登录" });
      const sessionId = url.searchParams.get("session") ?? "default";
      const messages = getHistory(me.user, sessionId);
      return json(res, 200, { items: toTranscript(messages) });
    }

    if (req.method === "POST" && p === "/api/history/reset") {
      if (!me) return json(res, 401, { error: "未登录" });
      const payload = await body(req);
      const sessionId = String(payload.sessionId ?? "default");
      HISTORY.delete(sessionKey(me.user, sessionId));
      const map = readSessions(me.user);
      delete map[sessionId];
      writeSessions(me.user, map);
      await audit(me.user, "reset-session", sessionId, "ok");
      return json(res, 200, { ok: true });
    }

    return json(res, 404, { error: "not found", path: p });
  } catch (error) {
    return json(res, 500, { error: (error as Error).message });
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`[web] http://127.0.0.1:${PORT}`);
  console.log(`[web] 网关需要先跑在 8090`);
});
