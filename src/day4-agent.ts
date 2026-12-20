// Day 4：把循环护栏接进 loop，跑一次"被拦住"和"正常收尾"的对比
import { randomUUID } from "node:crypto";
import { runAgentLoop, type AgentTool } from "@earendil-works/pi-agent-core";
import type { Message, UserMessage } from "@earendil-works/pi-ai";

import { gatewayModel, models } from "./model.js";
import { BudgetGuard, DEFAULT_BUDGET, type Budget } from "./budget-guard.js";
import { createLogSearchTool } from "./tools/log-search.js";
import { createCodeSearchTool, createCodeReadTool } from "./tools/code-search.js";

const num = (name: string, fallback: number): number => {
  const raw = process.env[name];
  const value = raw === undefined ? NaN : Number(raw);
  return Number.isFinite(value) ? value : fallback;
};

const budget: Budget = {
  maxTurns: num("BUDGET_MAX_TURNS", DEFAULT_BUDGET.maxTurns),
  maxToolCalls: num("BUDGET_MAX_TOOL_CALLS", DEFAULT_BUDGET.maxToolCalls),
  maxRepeatedCall: num("BUDGET_MAX_REPEATED", DEFAULT_BUDGET.maxRepeatedCall),
  maxTotalTokens: num("BUDGET_MAX_TOKENS", DEFAULT_BUDGET.maxTotalTokens),
  maxCostUsd: num("BUDGET_MAX_COST", DEFAULT_BUDGET.maxCostUsd),
  maxDurationMs: num("BUDGET_MAX_MS", DEFAULT_BUDGET.maxDurationMs),
};

const traceId = randomUUID();
const task =
  process.argv.slice(2).join(" ") ||
  "客户反馈：登录大约 30 分钟后被强制退出。请先查日志定位（data/logs 下 2026-12-08 的日志），再看相关代码，最后给出结论：问题是什么、证据是哪几条（日志的 文件:行、代码的 文件:行）。";

const tools: AgentTool[] = [createLogSearchTool(), createCodeSearchTool(), createCodeReadTool()];
const guard = new BudgetGuard(budget);

console.log(`traceId=${traceId}`);
console.log(`budget=${JSON.stringify(budget)}`);
console.log(`task=${task}\n`);

let seq = 0;

const messages = await runAgentLoop(
  [{ role: "user", content: task, timestamp: Date.now() } as UserMessage],
  {
    systemPrompt: [
      "你是分诊 agent，帮客服定位线上的 bug。",
      "规则：先查证据再下结论；结论必须引用日志的「文件:行」和代码的「文件:行」；查不到就说查不到，不要猜。",
      "工具用法（按这个顺序，不要跳步）：",
      "1) 日志：log_search 用 from+to 加 code 收窄；要还原一次请求，用 trace_id 拉整条链路；",
      "2) 找文件：用 code_search 的 pattern（拿日志里的原话/字段名/路径片段）找到候选文件——不要凭空猜函数名；",
      "3) 定位置：看到函数名后，再用 symbol + kind=def 精确找定义；kind=call 看谁在调用；",
      "4) 读代码：code_read 读实现；",
      "5) 下结论：每条结论都带 文件:行，代码还要带 revision；",
      "6) 证据够了下结论，不要反复验证同一件事；解释不了的部分直接写「仓库里查不到」。",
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
    beforeToolCall: async (context) => guard.beforeToolCall(context),
    shouldStopAfterTurn: (context) => guard.afterTurn(context),
  },
  async (event) => {
    if (event.type === "tool_execution_start") {
      seq += 1;
      console.log(`[工具 ${seq}] ${event.toolName} ${JSON.stringify(event.args).slice(0, 120)}`);
    }
    if (event.type === "tool_execution_end") {
      const text =
        (event.result as { content?: Array<{ type: string; text?: string }> } | undefined)?.content?.[0]?.text ?? "";
      const flag = event.isError ? "✗" : "✓";
      console.log(`[结果 ${flag}] ${String(text).slice(0, 220).replace(/\n/g, " ⏎ ")}`);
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

const snap = guard.snapshot();

console.log("\n═════ 护栏结果 ═════");
console.log(`停止原因 : ${guard.stopMessage()}`);
console.log(`轮数     : ${snap.turn}`);
console.log(`工具调用 : ${snap.toolCalls}`);
console.log(`tokens   : ${snap.tokens}`);
console.log(`花费     : $${snap.costUsd}${guard.costEstimated ? "（按 token 估算）" : ""}`);
console.log(`耗时     : ${(snap.durationMs / 1000).toFixed(1)}s`);
console.log(`最终回答 :\n${finalText || "（被拦截，模型没有给出最终回答）"}`);
