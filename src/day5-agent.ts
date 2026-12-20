// Day 5：把"写操作"接到审批上——工具不执行，只建一张审批单，然后停下
import { randomUUID } from "node:crypto";
import { runAgentLoop, type AgentTool } from "@earendil-works/pi-agent-core";
import type { Message, UserMessage } from "@earendil-works/pi-ai";

import { gatewayModel, models } from "./model.js";
import { BudgetGuard, DEFAULT_BUDGET } from "./budget-guard.js";
import { createApproval, listApprovals } from "./approval-store.js";
import { evaluate, summarize, type Mode, type ToolMeta } from "./policy.js";
import { createLogSearchTool } from "./tools/log-search.js";
import { createCodeSearchTool, createCodeReadTool } from "./tools/code-search.js";
import { createTicketCreateTool, ticketCreateDefinition } from "./tools/ticket-create.js";

const mode: Mode = (process.env.APPROVAL_MODE as Mode) ?? "execute";
const traceId = randomUUID();
const task =
  process.argv.slice(2).join(" ") ||
  "客户反馈：登录大约 30 分钟后被强制退出。请先查日志定位（data/logs 下 2026-12-08），再确认代码原因，然后**建一张工单**记录这个问题和证据。";

const tools: AgentTool[] = [
  createLogSearchTool(),
  createCodeSearchTool(),
  createCodeReadTool(),
  createTicketCreateTool(),
];

/** 工具名 → 风险等级（运行侧字段，模型看不到） */
const META = new Map<string, ToolMeta>([
  ["log_search", { name: "log.search", risk: "read" }],
  ["code_search", { name: "code.search", risk: "read" }],
  ["code_read", { name: "code.read", risk: "read" }],
  [ticketCreateDefinition.modelName, { name: ticketCreateDefinition.name, risk: "write" }],
]);

const guard = new BudgetGuard({ ...DEFAULT_BUDGET, maxToolCalls: 30 });
let approvalId: string | undefined;

console.log(`traceId=${traceId}`);
console.log(`mode=${mode}`);
console.log(`task=${task}\n`);

const messages = await runAgentLoop(
  [{ role: "user", content: task, timestamp: Date.now() } as UserMessage],
  {
    systemPrompt: [
      "你是分诊 agent，帮客服定位线上 bug 并能建工单。",
      "规则：先查证据再下结论；结论带日志和代码的「文件:行」；查不到就说查不到。",
      "需要落工单时调用 ticket_create：标题一句话，详情写现象 + 证据，级别按影响面给 P0–P3。",
    ].join("\n"),
    messages: [],
    tools,
  },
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

      const decision = evaluate(meta, mode);

      if (decision.action === "deny") {
        return { block: true, reason: `${decision.code}：${decision.reason}`, terminate: true };
      }

      if (decision.action === "confirm") {
        const args = (context.args ?? {}) as Record<string, unknown>;
        const approval = createApproval({
          traceId,
          toolName: meta.name,
          args,
          summary: summarize(meta.name, args),
          risk: meta.risk,
          reason: decision.reason,
        });
        approvalId = approval.id;
        return {
          block: true,
          reason: [
            `AWAITING_APPROVAL：${meta.name} 是写操作，已生成审批单 ${approval.id}，本次未执行。`,
            `摘要：${approval.summary}`,
            `参数指纹：${approval.argsHash.slice(0, 16)}…`,
          ].join(" "),
          terminate: true,
        };
      }

      return undefined;
    },
    shouldStopAfterTurn: (context) => guard.afterTurn(context),
  },
  async (event) => {
    if (event.type === "tool_execution_start") {
      console.log(`[工具] ${event.toolName} ${JSON.stringify(event.args).slice(0, 120)}`);
    }
    if (event.type === "tool_execution_end") {
      const text =
        (event.result as { content?: Array<{ type: string; text?: string }> } | undefined)?.content?.[0]?.text ?? "";
      const flag = event.isError ? "✗ 拦截" : "✓";
      console.log(`[结果 ${flag}] ${String(text).slice(0, 300).replace(/\n/g, " ⏎ ")}`);
    }
  },
  undefined,
  models.streamSimple.bind(models),
);

const last = [...messages].reverse().find((m) => m.role === "assistant");
const finalText =
  last && Array.isArray((last as { content?: unknown }).content)
    ? (last as { content: Array<{ type: string; text?: string }> }).content
        .filter((p) => p.type === "text")
        .map((p) => p.text ?? "")
        .join("")
    : "";

console.log(`\n───── 本轮结束（${guard.snapshot().stop?.code ?? "未触发"}）─────`);
console.log(finalText || "（模型没有给出最终回答）");

const pending = listApprovals().filter((a) => a.status === "pending");
if (approvalId || pending.length > 0) {
  console.log("\n═════ 待审批 ═════");
  for (const item of pending) {
    console.log(`单号   : ${item.id}`);
    console.log(`摘要   : ${item.summary}`);
    console.log(`风险   : ${item.risk}`);
    console.log(`指纹   : ${item.argsHash.slice(0, 16)}…`);
    console.log(`过期   : ${new Date(item.expiresAt).toLocaleString()}`);
    console.log(`批准   : "D:\\nvm\\v24.11.0\\node.exe" --import tsx src\\approve.ts ${item.id}`);
    console.log(`拒绝   : "D:\\nvm\\v24.11.0\\node.exe" --import tsx src\\approve.ts ${item.id} --deny`);
  }
  console.log("\n注意：参数一旦变化，旧审批自动失效（执行前会复核指纹）。");
}
