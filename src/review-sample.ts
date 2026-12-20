import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { appendFile, mkdir, readFile } from "node:fs/promises";
import path from "node:path";

export const ONLINE_REVIEW_FILE = process.env.ONLINE_REVIEW_FILE ?? path.join("data", "online-review.jsonl");
const RUNS_FILE = process.env.RUNS_FILE ?? path.join("data", "runs.jsonl");

export interface OnlineReviewItem {
  reviewId: string;
  traceId: string;
  sessionId?: string;
  project?: string;
  task?: string;
  stop?: string;
  stopDetail?: string;
  turns?: number;
  toolCalls?: number;
  tokens?: number;
  costUsd?: number;
  durationMs?: number;
  sampledAt: string;
  status: "pending";
  origin: "online-sample";
}

export function sampleBucket(traceId: string): number {
  return parseInt(createHash("sha256").update(traceId).digest("hex").slice(0, 4), 16) / 0x10000;
}

/** 按 traceId 的稳定哈希抽样，同一 run 重复执行不会反复抖进/抖出。 */
export function selectReviewSamples(runs: any[], opts: { rate?: number; limit?: number } = {}): OnlineReviewItem[] {
  const rate = Math.max(0, Math.min(1, opts.rate ?? 0.2));
  const limit = Math.max(1, Math.floor(opts.limit ?? 5));
  const now = new Date().toISOString();
  return runs
    .filter((r) => r && r.traceId && r.task && !r.budgetStop)
    .filter((r) => sampleBucket(String(r.traceId)) < rate)
    .slice(-limit)
    .map((r) => ({
      reviewId: `RV-${String(r.traceId).slice(0, 8)}`,
      traceId: String(r.traceId),
      sessionId: r.sessionId,
      project: r.project,
      task: String(r.task).slice(0, 500),
      stop: r.stop,
      stopDetail: r.stopDetail,
      turns: r.turns,
      toolCalls: r.toolCalls,
      tokens: r.tokens,
      costUsd: r.costUsd,
      durationMs: r.durationMs,
      sampledAt: now,
      status: "pending",
      origin: "online-sample",
    }));
}

export async function sampleOnlineReview(opts: { rate?: number; limit?: number; runsFile?: string; outFile?: string } = {}) {
  const runsFile = opts.runsFile ?? RUNS_FILE;
  const outFile = opts.outFile ?? ONLINE_REVIEW_FILE;
  if (!existsSync(runsFile)) return { added: 0, total: 0, outFile };
  const runs = (await readFile(runsFile, "utf-8")).split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const existing = existsSync(outFile)
    ? (await readFile(outFile, "utf-8")).split("\n").filter(Boolean).map((l) => JSON.parse(l))
    : [];
  const seen = new Set(existing.map((x) => x.traceId));
  const picks = selectReviewSamples(runs, opts).filter((x) => !seen.has(x.traceId));
  await mkdir(path.dirname(outFile), { recursive: true });
  for (const item of picks) await appendFile(outFile, `${JSON.stringify(item)}\n`, "utf-8");
  return { added: picks.length, total: existing.length + picks.length, outFile };
}

export async function listOnlineReviewSamples(limit = 30): Promise<OnlineReviewItem[]> {
  if (!existsSync(ONLINE_REVIEW_FILE)) return [];
  return (await readFile(ONLINE_REVIEW_FILE, "utf-8"))
    .split("\n").filter(Boolean).map((l) => JSON.parse(l))
    .slice(-limit).reverse();
}
