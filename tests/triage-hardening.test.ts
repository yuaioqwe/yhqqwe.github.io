import { describe, expect, it } from "vitest";
import { validChange } from "../src/data-change.js";
import { selectReviewSamples } from "../src/review-sample.js";
import { buildReleaseStatus } from "../src/release-status.js";
import { buildLangfuseEvents, buildOtlpPayload } from "../src/langfuse.js";

const goodChange = {
  project: "daily-fresh",
  title: "修正订单金额",
  detail: "订单表金额与服务端计算不一致，已核对源码与数据库记录。",
  severity: "P1",
  sql: "UPDATE df_order_orderinfo SET ototal = 301 WHERE id = 1",
  impact: "仅影响订单 id=1 的金额字段",
  rollback: "UPDATE df_order_orderinfo SET ototal = 291 WHERE id = 1",
};

describe("data change rollback gate", () => {
  it("accepts a data ticket with project/sql/impact/rollback", () => {
    expect(validChange("ticket_create", goodChange)).toBe(true);
  });
  it("rejects missing rollback or impact", () => {
    expect(validChange("ticket_create", { ...goodChange, rollback: "" })).toBe(false);
    expect(validChange("ticket_create", { ...goodChange, impact: "" })).toBe(false);
  });
  it("rejects multi-statement SQL", () => {
    expect(validChange("ticket_create", { ...goodChange, sql: "UPDATE df_order_orderinfo SET ototal=1 WHERE id=1; DROP TABLE x" })).toBe(false);
  });
});

describe("online review sampling", () => {
  it("is stable for the same trace id and can sample all with rate=1", () => {
    const runs = [
      { traceId: "a", task: "q1", stop: "COMPLETED" },
      { traceId: "b", task: "q2", stop: "COMPLETED" },
      { traceId: "c", task: "q3", stop: "COST_BUDGET_EXCEEDED", budgetStop: { kind: "cost_limit" } },
    ];
    const one = selectReviewSamples(runs, { rate: 1, limit: 2 });
    const two = selectReviewSamples(runs, { rate: 1, limit: 2 });
    expect(one.map((x) => x.traceId)).toEqual(["a", "b"]);
    expect(two.map((x) => x.traceId)).toEqual(one.map((x) => x.traceId));
    expect(one.some((x) => x.traceId === "c" && x.stop === "COST_BUDGET_EXCEEDED")).toBe(false);
  });
});

describe("release status", () => {
  it("marks 5/7 as NOT_READY", () => {
    const s = buildReleaseStatus({ total: 7, pass: 5 }, null, { sampled: 2, pending: 2 });
    expect(s.stage).toBe("NOT_READY");
    expect(s.blockers.some((b) => b.includes("离线评测 5/7"))).toBe(true);
  });
  it("marks 8/10 with signoff as RELEASED", () => {
    const s = buildReleaseStatus({ total: 10, pass: 8 }, { approvedBy: "admin", approvedAt: "2026-12-20T00:00:00Z" }, { sampled: 3, pending: 0 });
    expect(s.stage).toBe("RELEASED");
  });
  it("marks 8/10 without signoff as CANDIDATE", () => {
    const s = buildReleaseStatus({ total: 10, pass: 8 }, null, { sampled: 3, pending: 3 });
    expect(s.stage).toBe("CANDIDATE");
  });
});

describe("Langfuse event builder", () => {
  it("builds a local trace event and OTLP span", () => {
    const [e] = buildLangfuseEvents({ traceId: "t1", sessionId: "s1", input: { q: "x" }, output: { a: "y" } });
    expect(e.type).toBe("trace");
    expect((e.body as any).id).toBe("t1");
    const payload = buildOtlpPayload({ traceId: "t1", sessionId: "s1", input: { q: "x" }, output: { a: "y" } }) as any;
    const span = payload.resourceSpans[0].scopeSpans[0].spans[0];
    expect(span.traceId).toHaveLength(32);
    expect(span.traceId.startsWith("t1")).toBe(true);
    expect(span.attributes.some((a: any) => a.key === "langfuse.session.id")).toBe(true);
  });
});
