import { existsSync } from "node:fs";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";

export type ReleaseStage = "NOT_READY" | "CANDIDATE" | "RELEASED";

export interface ReleaseSignoff {
  approvedBy?: string;
  approvedAt?: string;
}

export interface ReleaseStatus {
  stage: ReleaseStage;
  report: string;
  checks: {
    offlineEval: { ok: boolean; pass: number; total: number; passRate: number; threshold: number };
    onlineReview: { sampled: number; pending: number };
    manualSignoff: { ok: boolean; approvedBy?: string; approvedAt?: string };
  };
  blockers: string[];
  updatedAt: string;
}

export const RELEASE_REPORT = process.env.RELEASE_REPORT ?? "eval/report-v2.json";
export const RELEASE_SIGNOFF = process.env.RELEASE_SIGNOFF ?? "data/release-signoff.json";
export const RELEASE_STATUS_FILE = process.env.RELEASE_STATUS_FILE ?? "data/release-status.json";
export const RELEASE_PASS_THRESHOLD = Number(process.env.RELEASE_PASS_THRESHOLD ?? 0.8);

export function buildReleaseStatus(report: any, signoff: ReleaseSignoff | null, online: { sampled: number; pending: number }): ReleaseStatus {
  const total = Number(report?.total ?? 0);
  const pass = Number(report?.pass ?? 0);
  const passRate = total > 0 ? Number((pass / total).toFixed(2)) : 0;
  const offlineOk = total > 0 && passRate >= RELEASE_PASS_THRESHOLD;
  const signoffOk = Boolean(signoff?.approvedBy && signoff?.approvedAt);
  const blockers: string[] = [];
  if (!offlineOk) blockers.push(`离线评测 ${pass}/${total}（${Math.round(passRate * 100)}%）低于发布阈值 ${Math.round(RELEASE_PASS_THRESHOLD * 100)}%`);
  if (!signoffOk) blockers.push("缺少人工发布签收（data/release-signoff.json）");
  const stage: ReleaseStage = !offlineOk ? "NOT_READY" : signoffOk ? "RELEASED" : "CANDIDATE";
  return {
    stage,
    report: RELEASE_REPORT,
    checks: {
      offlineEval: { ok: offlineOk, pass, total, passRate, threshold: RELEASE_PASS_THRESHOLD },
      onlineReview: online,
      manualSignoff: { ok: signoffOk, approvedBy: signoff?.approvedBy, approvedAt: signoff?.approvedAt },
    },
    blockers,
    updatedAt: new Date().toISOString(),
  };
}

export async function evaluateRelease(opts: { reportFile?: string; signoffFile?: string; outFile?: string } = {}): Promise<ReleaseStatus> {
  const reportFile = opts.reportFile ?? RELEASE_REPORT;
  const signoffFile = opts.signoffFile ?? RELEASE_SIGNOFF;
  const outFile = opts.outFile ?? RELEASE_STATUS_FILE;
  const report = existsSync(reportFile) ? JSON.parse(await readFile(reportFile, "utf-8")) : null;
  const signoff = existsSync(signoffFile) ? JSON.parse(await readFile(signoffFile, "utf-8")) as ReleaseSignoff : null;
  const onlineFile = process.env.ONLINE_REVIEW_FILE ?? path.join("data", "online-review.jsonl");
  const onlineItems = existsSync(onlineFile) ? (await readFile(onlineFile, "utf-8")).split("\n").filter(Boolean) : [];
  const status = buildReleaseStatus(report, signoff, {
    sampled: onlineItems.length,
    pending: onlineItems.filter((l) => JSON.parse(l).status === "pending").length,
  });
  await mkdir(path.dirname(outFile), { recursive: true });
  await writeFile(outFile, JSON.stringify(status, null, 2), "utf-8");
  return status;
}
