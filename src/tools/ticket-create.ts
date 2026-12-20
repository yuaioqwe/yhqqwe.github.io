// Day 5：第一个写工具 —— 建工单（ticket_create）
// 三组字段照《2-Tool Runtime 设计》p.7；risk=write，必须过审批
import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { Type, type Static } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";

export const TicketCreateInput = Type.Object(
  {
    project: Type.Optional(Type.String({ description: "所属项目 id，例如 daily-fresh / ebookstore" })),
    sql: Type.Optional(Type.String({description: "数据工单必填：单条有明确目标的 INSERT 或带 WHERE 的 UPDATE/DELETE，仅供审核"})),
    title: Type.String({ description: "工单标题，一句话说清问题", minLength: 4, maxLength: 80 }),
    detail: Type.String({ description: "现象 + 已查到的证据（文件:行、trace_id）", minLength: 10 }),
    impact: Type.Optional(Type.String({ description: "数据工单必填：影响范围（表、行数、业务对象）" })),
    rollback: Type.Optional(Type.String({ description: "数据工单必填：回退方案，写清恢复 SQL 或人工恢复步骤" })),
    severity: Type.Union([Type.Literal("P0"), Type.Literal("P1"), Type.Literal("P2"), Type.Literal("P3")], {
      description: "严重级别",
    }),
    source_trace: Type.Optional(Type.String({ description: "关联的日志 trace_id" })),
  },
  { additionalProperties: false },
);
export type TicketCreateArgs = Static<typeof TicketCreateInput>;

export const ticketCreateDefinition = {
  /** 内部名（平台登记用） */
  name: "ticket.create",
  version: "1.0.0",
  /** 模型看到的名字（命名投影） */
  modelName: "ticket_create",
  description: "仅提交有数据证据的变更工单，必须给出 project、sql、impact 和 rollback，detail 写明依据。审批只建单，不执行 SQL。代码修复和排查禁用。",
  input: TicketCreateInput,
  permission: "ticket:write",
  risk: "write" as const,
  timeoutMs: 3000,
  maxRetries: 0,
  /** 写操作：重试可能建两张单，必须带幂等键；这里直接不重试 */
  idempotent: false,
  auditFields: ["title", "severity", "source_trace"],
};

const DATA_DIR = process.env.TRIAGE_DATA_DIR ?? path.join("data");
const TICKET_FILE = path.join(DATA_DIR, "tickets.jsonl");

export interface TicketRecord {
  ticket_id: string;
  project?: string;
  title: string;
  detail: string;
  severity: string;
  impact?: string;
  rollback?: string;
  source_trace?: string;
  created_at: string;
}

export async function ticketCreateHandler(args: TicketCreateArgs): Promise<TicketRecord> {
  await mkdir(DATA_DIR, { recursive: true });
  const record: TicketRecord = {
    ticket_id: `T-${Date.now().toString(36).toUpperCase()}`,
    project: args.project,
    title: args.title,
    detail: args.sql
      ? `${args.detail}\n项目：${args.project}\n影响范围：${args.impact}\n拟议 SQL（未执行）：${args.sql}\n回退方案：${args.rollback}`
      : args.detail,
    severity: args.severity,
    impact: args.impact,
    rollback: args.rollback,
    source_trace: args.source_trace,
    created_at: new Date().toISOString(),
  };
  await appendFile(TICKET_FILE, `${JSON.stringify(record)}\n`, "utf-8");
  return record;
}

export function createTicketCreateTool(): AgentTool {
  return {
    name: ticketCreateDefinition.modelName,
    label: "建工单",
    description: ticketCreateDefinition.description,
    parameters: TicketCreateInput,
    async execute(_toolCallId, args) {
      const record = await ticketCreateHandler(args as TicketCreateArgs);
      return {
        content: [{ type: "text", text: `已建单 ${record.ticket_id}（${record.severity}）${record.title}` }],
        details: record,
      };
    },
  };
}
