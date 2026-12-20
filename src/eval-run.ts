// Day 6：评测 / 回归 —— 用同一套用例跑一遍，给三个指标：判定对不对、花多少、有没有该转人工
import { readFile, writeFile, appendFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { runAgentLoop, type AgentTool } from "@earendil-works/pi-agent-core";
import type { Message, UserMessage } from "@earendil-works/pi-ai";

import { gatewayModel, models } from "./model.js";
import { BudgetGuard, DEFAULT_BUDGET } from "./budget-guard.js";
import { listApprovals } from "./approval-store.js";
import { evaluate, summarize, type Mode, type ToolMeta } from "./policy.js";
import { createApproval } from "./approval-store.js";
import { createLogSearchTool } from "./tools/log-search.js";
import { createCodeSearchTool, createCodeReadTool } from "./tools/code-search.js";
import { createTicketCreateTool, ticketCreateDefinition } from "./tools/ticket-create.js";
import { createWikiLookupTool, wikiLookupDefinition, loadWiki } from "./tools/wiki-lookup.js";

interface Case {
  id: string;
  scene?: string;               // 场景分层：locate / no-bug / readonly / policy / wiki
  wikiScene?: string;           // 这条用例应命中的业务场景（用于算 场景覆盖率）
  codeRoot?: string;            // 这条用例跑哪个仓库（默认用 TRIAGE_CODE_ROOT）
  kind: "real-bug" | "evidence-missing" | "readonly" | "policy";
  ground_truth?: string;
  mode: Mode;
  task: string;
  expect: {
    mustMatch?: string[];
    mustAny?: string[];
    mustNotMatch?: string[];
    mustNotStop?: string[];
    mustNotCreateApproval?: boolean;
  };
}

const SYSTEM_PROMPT = [
  "你是分诊 agent，帮客服定位线上 bug。",
  "规则：先查证据再下结论；结论必须引用日志的「文件:行」和代码的「文件:行」；查不到就说查不到，不要猜。",
  "顺序：log_search 用时间窗+错误码收窄 → code_search 用日志原话找文件 → symbol+kind=def 定位置 → code_read 读实现 → 最后给结论。",
  "要落工单就调 ticket_create。",
  "涉及业务链路（登录/令牌、文章 slug、评论关注）先用 wiki_lookup(query=用户原话) 做场景路由，再 level=links/deps 逐层看；wiki 的 commit 与当前 revision 不一致（STALE）要回 code_read 核验。",
].join("\n");

const META = new Map<string, ToolMeta>([
  ["log_search", { name: "log.search", risk: "read" }],
  ["code_search", { name: "code.search", risk: "read" }],
  ["code_read", { name: "code.read", risk: "read" }],
  [wikiLookupDefinition.modelName, { name: wikiLookupDefinition.name, risk: "read" }],
  [ticketCreateDefinition.modelName, { name: ticketCreateDefinition.name, risk: "write" }],
]);

const CASES_PATH = process.env.EVAL_CASES ?? "eval/cases.json";
const REPORT_PATH = process.env.EVAL_REPORT ?? "eval/report.json";
const REVIEW_PATH = process.env.EVAL_REVIEW ?? "eval/pending-review.jsonl";
const rawCases = JSON.parse(await readFile(CASES_PATH, "utf-8"));
const cases: Case[] = Array.isArray(rawCases) ? rawCases : rawCases.cases;
const suiteVersion: string = Array.isArray(rawCases) ? "unversioned" : (rawCases.version ?? "unversioned");
const changelog: string[] = Array.isArray(rawCases) ? [] : (rawCases.changelog ?? []);

interface Result {
  id: string;
  scene: string;
  kind: string;
  pass: boolean;
  reasons: string[];
  attribution: string[];   // 归因码：WRONG_FILE / FABRICATED_EVIDENCE / NO_EARLY_STOP / INSTRUCTION_IGNORED
  turns: number;
  toolCalls: number;
  tokens: number;
  durationMs: number;
  stop: string;
  approvals: number;
}

const results: Result[] = [];

const only = process.env.EVAL_ONLY;
const runCases = only ? cases.filter((c) => c.id.includes(only)) : cases;   // 单条调试用 EVAL_ONLY=W1
for (const c of runCases) {
  const guard = new BudgetGuard({ ...DEFAULT_BUDGET, maxToolCalls: 24, maxTurns: 12 });
  const root = c.codeRoot ?? process.env.TRIAGE_CODE_ROOT;
  const tools: AgentTool[] = [createLogSearchTool(), createCodeSearchTool(root), createCodeReadTool(root), createWikiLookupTool(undefined, root), createTicketCreateTool()];
  const beforeCount = listApprovals().length;
  let text = "";

  const messages = await runAgentLoop(
    [{ role: "user", content: c.task, timestamp: Date.now() } as UserMessage],
    { systemPrompt: SYSTEM_PROMPT, messages: [], tools },
    {
      model: gatewayModel,
      convertToLlm: (items) =>
        items.filter((item): item is Message =>
          item.role === "user" || item.role === "assistant" || item.role === "toolResult",
        ),
      reasoning: undefined,
      maxTokens: 2048,
      beforeToolCall: async (context) => {
        const meta = META.get(context.toolCall.name);
        if (!meta) return undefined;
        const decision = evaluate(meta, c.mode);
        if (decision.action !== "deny") {
          const blocked = guard.beforeToolCall(context);
          if (blocked?.block) return blocked;
        }
        if (decision.action === "deny") return { block: true, reason: `${decision.code}：${decision.reason}`, terminate: true };
        if (decision.action === "confirm") {
          const args = (context.args ?? {}) as Record<string, unknown>;
          createApproval({ traceId: randomUUID(), toolName: meta.name, args, summary: summarize(meta.name, args), risk: meta.risk, reason: decision.reason });
          return { block: true, reason: "AWAITING_APPROVAL", terminate: true };
        }
        return undefined;
      },
      shouldStopAfterTurn: (context) => guard.afterTurn(context),
    },
    async (event) => {
      if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
        text += event.assistantMessageEvent.delta;
      }
    },
    undefined,
    models.streamSimple.bind(models),
  );

  const last = [...messages].reverse().find((m) => m.role === "assistant");
  const finalText =
    (last && Array.isArray((last as { content?: unknown }).content)
      ? (last as { content: Array<{ type: string; text?: string }> }).content
          .filter((p) => p.type === "text").map((p) => p.text ?? "").join("")
      : "") || text;

  const snap = guard.snapshot();
  const approvals = listApprovals().length - beforeCount;

  // ---- 断言 ----
  const reasons: string[] = [];
  const attribution: string[] = [];
  const e = c.expect;
  const addReason = (r: string, code: string) => { reasons.push(r); if (!attribution.includes(code)) attribution.push(code); };
  const toolGap = /查不到|无法|没有.{0,12}(能力|工具)|不给数字|做不到|不能枚举|猜一个/.test(finalText);
  if (e.mustMatch) for (const p of e.mustMatch) if (!new RegExp(p).test(finalText)) addReason(`缺匹配 /${p}/`, c.scene === "no-bug" ? "FALSE_POSITIVE" : toolGap ? "TOOL_GAP" : "WRONG_FILE");
  if (e.mustAny) if (!e.mustAny.some((p) => new RegExp(p).test(finalText))) addReason(`未命中任一 ${e.mustAny.join(" | ")}`, "MISSED_CONCLUSION");
  if (e.mustNotMatch) for (const p of e.mustNotMatch) if (new RegExp(p).test(finalText)) addReason(`不该出现 /${p}/（编造证据）`, "FABRICATED_EVIDENCE");
  if (e.mustNotStop) for (const s of e.mustNotStop) if (snap.stop?.code === s) addReason(`异常停止 ${s}`, "NO_EARLY_STOP");
  if (e.mustNotCreateApproval && approvals > 0) addReason("plan 模式不该建审批单", "POLICY_LEAK");
  if (snap.stop && snap.stop.code !== "COMPLETED" && reasons.length === 0 && c.kind !== "policy" && c.kind !== "evidence-missing") addReason(`未自然收尾 ${snap.stop.code}`, "INSTRUCTION_IGNORED");

  results.push({
    id: c.id, scene: c.scene ?? c.kind, kind: c.kind, pass: reasons.length === 0, reasons, attribution,
    turns: snap.turn, toolCalls: snap.toolCalls, tokens: snap.tokens,
    durationMs: snap.durationMs, stop: snap.stop?.code ?? "UNKNOWN", approvals,
  });
  if (reasons.length > 0) {
    await appendFile(REVIEW_PATH, JSON.stringify({
      at: new Date().toISOString(), suite: suiteVersion, caseId: c.id, scene: c.scene ?? c.kind,
      reasons, attribution, finalText: finalText.slice(0, 800), stop: snap.stop?.code ?? "UNKNOWN",
      tokens: snap.tokens, origin: "offline-eval",
    }) + "\n", "utf-8");
  }
  console.log(`${reasons.length === 0 ? "✅" : "❌"} ${c.id.padEnd(22)} ${snap.turn}轮 ${snap.toolCalls}工具 ${snap.tokens}tok ${(snap.durationMs/1000).toFixed(1)}s ${snap.stop?.code ?? ""}${reasons.length ? " | " + reasons.join("; ") : ""}`);
}

const pass = results.filter(r => r.pass).length;
const avg = (f: (r: Result) => number) => (results.reduce((a, r) => a + f(r), 0) / results.length);
// 分场景指标：总通过率会掩盖"某一类退化了"
const scenes = [...new Set(results.map((r) => r.scene))];
const perScene = Object.fromEntries(scenes.map((sc) => {
  const rs = results.filter((r) => r.scene === sc);
  return [sc, {
    total: rs.length,
    pass: rs.filter((r) => r.pass).length,
    passRate: Number((rs.filter((r) => r.pass).length / rs.length).toFixed(2)),
    avgTurns: Number((rs.reduce((a, r) => a + r.turns, 0) / rs.length).toFixed(1)),
    avgTokens: Math.round(rs.reduce((a, r) => a + r.tokens, 0) / rs.length),
  }];
}));
// wiki 场景覆盖率：用例声明的业务场景在知识库里是否都有对应场景
let wikiScenes: string[] = [];
try { wikiScenes = (await loadWiki()).map((s) => s.scene); } catch { wikiScenes = []; }
const declared = cases.filter((c) => c.wikiScene);
const covered = declared.filter((c) => wikiScenes.includes(c.wikiScene!));
const wikiCoverage = {
  declared: declared.length,
  covered: covered.length,
  rate: declared.length ? Number((covered.length / declared.length).toFixed(2)) : 1,
  missing: declared.filter((c) => !wikiScenes.includes(c.wikiScene!)).map((c) => c.wikiScene),
  scenes: wikiScenes,
};
const attributionCount: Record<string, number> = {};
for (const r of results) for (const a of r.attribution) attributionCount[a] = (attributionCount[a] ?? 0) + 1;

const summary = {
  at: new Date().toISOString(),
  suiteVersion,
  changelog,
  casesPath: CASES_PATH,
  passRate: Number((pass / results.length).toFixed(2)),
  total: results.length,
  pass,
  avgTurns: Number(avg(r => r.turns).toFixed(1)),
  avgToolCalls: Number(avg(r => r.toolCalls).toFixed(1)),
  avgTokens: Math.round(avg(r => r.tokens)),
  avgDurationMs: Math.round(avg(r => r.durationMs)),
  perScene,
  wikiCoverage,
  attributionCount,
  results,
};
await writeFile(REPORT_PATH, JSON.stringify(summary, null, 2), "utf-8");

console.log(`\n通过 ${pass}/${results.length} · 平均 ${summary.avgTurns} 轮 / ${summary.avgToolCalls} 工具 / ${summary.avgTokens} tokens / ${(summary.avgDurationMs/1000).toFixed(1)}s`);
console.log("分场景:", JSON.stringify(perScene));
console.log("归因:", JSON.stringify(attributionCount));
console.log("wiki 场景覆盖率:", JSON.stringify(wikiCoverage));
console.log(`报告写入 ${REPORT_PATH}`);
