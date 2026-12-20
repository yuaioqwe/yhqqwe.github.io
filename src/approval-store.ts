import { validChange } from "./data-change.js";
// Day 5：审批单存储 + 状态机（pending → approved → executing → consumed | expired | denied）
// 依据：5-5 笔记「审批要做成可恢复状态，不是聊天里点一下」
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

export type ApprovalStatus = "pending" | "approved" | "executing" | "consumed" | "expired" | "denied";

export interface Approval {
  id: string;
  traceId: string;
  toolName: string;
  args: unknown;
  /** 参数摘要：参数一变，旧审批立刻失效 */
  argsHash: string;
  /** 给人看的一句话：做什么、动什么 */
  summary: string;
  risk: string;
  reason: string;
  status: ApprovalStatus;
  createdAt: number;
  expiresAt: number;
  approvedBy?: string;
  approvedAt?: number;
  consumedAt?: number;
  result?: unknown;
}

const STORE = process.env.APPROVAL_STORE ?? path.join("data", "approvals.json");
const TTL_MS = Number(process.env.APPROVAL_TTL_MS ?? 10 * 60 * 1000);

/** 稳定序列化：键排序，保证同样参数得到同样摘要 */
function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object") {
    return Object.keys(value as Record<string, unknown>)
      .sort()
      .reduce<Record<string, unknown>>((acc, key) => {
        acc[key] = stable((value as Record<string, unknown>)[key]);
        return acc;
      }, {});
  }
  return value;
}

export function argsDigest(toolName: string, args: unknown): string {
  return createHash("sha256").update(`${toolName}|${JSON.stringify(stable(args ?? {}))}`).digest("hex");
}

function readAll(): Approval[] {
  if (!existsSync(STORE)) return [];
  try {
    const raw = readFileSync(STORE, "utf-8").trim();
    return raw ? (JSON.parse(raw) as Approval[]) : [];
  } catch {
    return [];
  }
}

function writeAll(items: Approval[]): void {
  mkdirSync(path.dirname(STORE), { recursive: true });
  const tmp = `${STORE}.tmp`;
  writeFileSync(tmp, JSON.stringify(items, null, 2), "utf-8");
  renameSync(tmp, STORE); // 先写临时文件再改名，避免半个文件
}

export interface CreateInput {
  traceId: string;
  toolName: string;
  args: unknown;
  summary: string;
  risk: string;
  reason: string;
}

export function createApproval(input: CreateInput): Approval {
  const now = Date.now();
  const approval: Approval = {
    id: randomUUID().slice(0, 8),
    traceId: input.traceId,
    toolName: input.toolName,
    args: input.args,
    argsHash: argsDigest(input.toolName, input.args),
    summary: input.summary,
    risk: input.risk,
    reason: input.reason,
    status: "pending",
    createdAt: now,
    expiresAt: now + TTL_MS,
  };
  const items = readAll();
  items.push(approval);
  writeAll(items);
  return approval;
}

export function getApproval(id: string): Approval | undefined {
  return readAll().find((a) => a.id === id);
}

export function listApprovals(): Approval[] {
  return readAll();
}

export type ClaimResult =
  | { ok: true; approval: Approval }
  | { ok: false; code: "NOT_FOUND" | "ALREADY_CONSUMED" | "EXPIRED" | "DENIED" | "IN_PROGRESS" | "HASH_MISMATCH" | "INVALID_STATE"; message: string };

/**
 * 原子领取：pending/approved → executing。
 * 只有领取成功的那一次才能执行，防止双击/并发批准执行两遍。
 */
export function claim(id: string, approvedBy = "cli"): ClaimResult {
  const items = readAll();
  const target = items.find((a) => a.id === id);
  if (!target) return { ok: false, code: "NOT_FOUND", message: `没有这张审批单：${id}` };

  if (target.status === "consumed") {
    return { ok: false, code: "ALREADY_CONSUMED", message: `已经执行过（${new Date(target.consumedAt ?? 0).toLocaleString()}）` };
  }
  if (target.status === "denied") return { ok: false, code: "DENIED", message: "这张单已被拒绝" };
  if (target.status === "executing") return { ok: false, code: "IN_PROGRESS", message: "正在执行中，不要重复提交" };

  if (Date.now() > target.expiresAt) {
    target.status = "expired";
    writeAll(items);
    const ttlSec = Math.round((target.expiresAt - target.createdAt) / 1000);
    return { ok: false, code: "EXPIRED", message: `审批已过期（有效期 ${ttlSec} 秒）` };
  }

  // 参数摘要复核：args 被改过就不许执行
  if (!validChange(target.toolName, target.args)) return {ok:false,code:"DENIED",message:"仅数据变更工单允许批准"};
  const digest = argsDigest(target.toolName, target.args);
  if (digest !== target.argsHash) {
    return { ok: false, code: "HASH_MISMATCH", message: "参数与审批时不一致，旧审批失效" };
  }

  target.status = "executing";
  target.approvedBy = approvedBy;
  target.approvedAt = Date.now();
  writeAll(items);
  return { ok: true, approval: target };
}

export function consume(id: string, result: unknown): Approval | undefined {
  const items = readAll();
  const target = items.find((a) => a.id === id);
  if (!target) return undefined;
  target.status = "consumed";
  target.consumedAt = Date.now();
  target.result = result;
  writeAll(items);
  return target;
}

/** 执行阶段门禁失败（已知失败，非"结果未知"）：记录原因并落到 denied，避免一直卡在 executing */
export function failDuringExecution(id: string, reason: string): ClaimResult {
  const items = readAll();
  const target = items.find((a) => a.id === id);
  if (!target) return { ok: false, code: "NOT_FOUND", message: `没有这张审批单：${id}` };
  if (target.status !== "executing") {
    return { ok: false, code: "INVALID_STATE", message: `当前状态 ${target.status}，不能标记执行失败` };
  }
  target.status = "denied";
  target.result = { failed: reason };
  writeAll(items);
  return { ok: true, approval: target };
}

export function deny(id: string): ClaimResult {
  const items = readAll();
  const target = items.find((a) => a.id === id);
  if (!target) return { ok: false, code: "NOT_FOUND", message: `没有这张审批单：${id}` };
  if (target.status !== "pending" && target.status !== "approved") {
    return { ok: false, code: "ALREADY_CONSUMED", message: `当前状态 ${target.status}，不能再拒绝` };
  }
  target.status = "denied";
  writeAll(items);
  return { ok: true, approval: target };
}
