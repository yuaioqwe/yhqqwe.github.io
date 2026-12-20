// Day 3：把日志检索 + 代码检索接进 loop，让模型自己决定先查什么
import { randomUUID } from "node:crypto";
import { runAgentLoop, type AgentTool } from "@earendil-works/pi-agent-core";
import type { Message, UserMessage } from "@earendil-works/pi-ai";

import { gatewayModel, models } from "./model.js";
import { createLogSearchTool } from "./tools/log-search.js";
import { createCodeSearchTool, createCodeReadTool, repoRevision } from "./tools/code-search.js";

const traceId = randomUUID();
const task =
  process.argv.slice(2).join(" ") ||
  "客户反馈：登录大约 30 分钟后被强制退出。请先查日志定位（data/logs 下 2026-12-08 的日志），再看相关代码，最后给出结论：问题是什么、证据是哪几条（日志的 文件:行、代码的 文件:行）。";

const tools: AgentTool[] = [createLogSearchTool(), createCodeSearchTool(), createCodeReadTool()];

const repoRev = await repoRevision(process.env.TRIAGE_CODE_ROOT ?? "fixtures/demo-app");
console.log(`traceId=${traceId}`);
console.log(`tools=${tools.map((t) => t.name).join(", ")}`);
console.log(`repo_revision=${repoRev}`);
console.log(`task=${task}\n`);

const userMessage: UserMessage = { role: "user", content: task, timestamp: Date.now() };

let turn = 0;
let calls = 0;

const messages = await runAgentLoop(
  [userMessage],
  {
    systemPrompt: [
      "你是分诊 agent，帮客服定位线上的 bug。",
      "规则：先查证据再下结论；结论必须引用日志的「文件:行」和代码的「文件:行」；查不到就说查不到，不要猜。",
      "工具用法（按这个顺序，不要跳步）：",
      "1) 日志：log_search 用 from+to 加 code 收窄；要还原一次请求，用 trace_id 拉整条链路；",
      "2) 找文件：用 code_search 的 pattern（拿日志里的原话/字段名/路径片段，例如 session、lease、expired）找到候选文件——**不要凭空猜函数名**；",
      "3) 定位置：在候选文件里看到函数名后，再用 symbol + kind=def 精确找定义；kind=call 看谁在调用（影响面）；",
      "4) 读代码：code_read 读定义附近 10-20 行；",
      "5) 下结论：每条结论都带 文件:行，代码还要带 revision；总共不超过 8 次工具调用。",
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
  },
  async (event) => {
    if (event.type === "turn_start") {
      turn += 1;
      console.log(`\n───── turn ${turn} ─────`);
    }
    if (event.type === "tool_execution_start") {
      calls += 1;
      console.log(`[tool ${calls}] ${event.toolName} 参数=${JSON.stringify(event.args).slice(0, 160)}`);
    }
    if (event.type === "tool_execution_end") {
      const text =
        (event.result as { content?: Array<{ type: string; text?: string }> } | undefined)?.content?.[0]?.text ?? "";
      console.log(`[tool 结果] ${String(text).slice(0, 400).replace(/\n/g, " ⏎ ")}`);
    }
    if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
      process.stdout.write(event.assistantMessageEvent.delta);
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

console.log("\n\n═════ 结果 ═════");
console.log(`traceId : ${traceId}`);
console.log(`turns   : ${turn}`);
console.log(`tools   : ${calls} 次`);
console.log(`final   :\n${finalText}`);
