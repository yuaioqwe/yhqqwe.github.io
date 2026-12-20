// Day 1：只挂一个 echo 工具，跑通「Loop → 模型 → 工具 → 回写」+ 走网关。
// 验收：打印 runId / turn / toolCallId；网关 /v1/usage 里能看到这条调用。
import { randomUUID } from "node:crypto";
import { runAgentLoop, type AgentTool } from "@earendil-works/pi-agent-core";
import type { Message, UserMessage } from "@earendil-works/pi-ai";
import { Type } from "typebox";

import { gatewayModel, models } from "./model.js";

const EchoInput = Type.Object(
  {
    message: Type.String({ minLength: 1, description: "要原样回显的一句话" }),
  },
  { additionalProperties: false },
);

const echoTool: AgentTool = {
  name: "echo",
  label: "echo",
  description: "把 message 原样回显。用于确认 Loop、模型与工具链路是否连通。",
  parameters: EchoInput,
  async execute(toolCallId, args) {
    const message = String((args as { message?: unknown }).message ?? "");
    process.stdout.write(`  [tool] echo(${toolCallId}) ← ${message}\n`);
    return {
      content: [{ type: "text", text: `echo: ${message}` }],
      details: { toolCallId, governed: true },
    };
  },
};

const traceId = randomUUID();
const taskPrompt =
  process.argv.slice(2).join(" ") ||
  "调用 echo 工具，把这句话原样回显：triage-agent 已连上网关";

const userMessage: UserMessage = {
  role: "user",
  content: taskPrompt,
  timestamp: Date.now(),
};

let turn = 0;
let toolCalls = 0;

const messages = await runAgentLoop(
  [userMessage],
  {
    systemPrompt:
      "你是分诊系统的编排器雏形。需要调用工具时调用，不要凭空回答；工具返回后如实汇报。",
    messages: [],
    tools: [echoTool],
  },
  {
    model: gatewayModel,
    convertToLlm: (items) =>
      items.filter((item): item is Message =>
        item.role === "user" || item.role === "assistant" || item.role === "toolResult",
      ),
    reasoning: undefined,
    maxTokens: 512,
  },
  async (event) => {
    if (process.env.DEBUG_EVENTS === "1") {
      process.stdout.write(`\n[event] ${event.type}\n`);
      const err = (event as { error?: unknown }).error;
      if (err) process.stdout.write(`[error] ${JSON.stringify(err).slice(0, 400)}\n`);
    }
    if (event.type === "turn_start") {
      turn += 1;
      process.stdout.write(`\n[turn ${turn}] 开始\n`);
    }
    if (event.type === "tool_execution_start") {
      toolCalls += 1;
      process.stdout.write(`[tool] 调用 ${event.toolName} id=${event.toolCallId}\n`);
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
    ? ((last as { content: Array<{ type: string; text?: string }> }).content
        .filter((part) => part.type === "text")
        .map((part) => part.text ?? "")
        .join(""))
    : "";

process.stdout.write("\n\n===== 运行结果 =====\n");
process.stdout.write(`traceId   : ${traceId}\n`);
process.stdout.write(`turns     : ${turn}\n`);
process.stdout.write(`toolCalls : ${toolCalls}\n`);
process.stdout.write(`gateway   : ${gatewayModel.baseUrl}\n`);
process.stdout.write(`model     : ${gatewayModel.id}\n`);
process.stdout.write(`messages  : ${messages.length}\n`);
process.stdout.write(`final     : ${finalText.slice(0, 300)}\n`);
