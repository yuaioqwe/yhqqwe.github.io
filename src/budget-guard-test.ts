// Day 4 验收：六项预算各自能不能触发（不调模型，纯断言）
import assert from "node:assert/strict";
import { BudgetGuard, DEFAULT_BUDGET, fingerprint, type Budget } from "./budget-guard.js";

const base: Budget = { ...DEFAULT_BUDGET };
const tool = (name: string, args: unknown) =>
  ({ assistantMessage: {}, toolCall: { name }, args, context: {} }) as never;
const turn = (usage?: { input: number; output: number; totalTokens: number; cost?: { total?: number } }) =>
  ({ message: { usage }, toolResults: [{}], context: {}, newMessages: [] }) as never;

const results: string[] = [];
const check = (name: string, fn: () => void) => {
  try {
    fn();
    results.push(`✅ ${name}`);
  } catch (error) {
    results.push(`❌ ${name} — ${(error as Error).message}`);
  }
};

check("REPEATED_ACTION：同工具同参数第二次拦下", () => {
  const g = new BudgetGuard({ ...base, maxRepeatedCall: 1 });
  assert.equal(g.beforeToolCall(tool("log_search", { code: "A" })), undefined);
  const blocked = g.beforeToolCall(tool("log_search", { code: "A" }));
  assert.equal(blocked?.block, true);
  assert.match(blocked?.reason ?? "", /REPEATED_ACTION/);
  assert.equal(g.snapshot().stop?.code, "REPEATED_ACTION");
});

check("参数顺序不同但内容相同，算同一个指纹", () => {
  assert.equal(fingerprint("t", { a: 1, b: 2 }), fingerprint("t", { b: 2, a: 1 }));
  assert.notEqual(fingerprint("t", { a: 1 }), fingerprint("t", { a: 2 }));
});

check("MAX_TOOL_CALLS_EXCEEDED：超过总次数拦下", () => {
  const g = new BudgetGuard({ ...base, maxToolCalls: 1 });
  assert.equal(g.beforeToolCall(tool("a", {})), undefined);
  const blocked = g.beforeToolCall(tool("b", {}));
  assert.equal(blocked?.block, true);
  assert.equal(g.snapshot().stop?.code, "MAX_TOOL_CALLS_EXCEEDED");
});

check("MAX_TURNS_EXCEEDED：跑满轮数停止", () => {
  const g = new BudgetGuard({ ...base, maxTurns: 2 });
  assert.equal(g.afterTurn(turn({ input: 1, output: 1, totalTokens: 2 })), false);
  assert.equal(g.afterTurn(turn({ input: 1, output: 1, totalTokens: 2 })), true);
  assert.equal(g.snapshot().stop?.code, "MAX_TURNS_EXCEEDED");
});

check("TOKEN_BUDGET_EXCEEDED：token 超预算停止", () => {
  const g = new BudgetGuard({ ...base, maxTotalTokens: 100 });
  assert.equal(g.afterTurn(turn({ input: 80, output: 40, totalTokens: 120 })), true);
  assert.equal(g.snapshot().stop?.code, "TOKEN_BUDGET_EXCEEDED");
});

check("COST_BUDGET_EXCEEDED：花费超预算停止", () => {
  const g = new BudgetGuard({ ...base, maxCostUsd: 0.001 });
  assert.equal(g.afterTurn(turn({ input: 10_000, output: 10_000, totalTokens: 20_000 })), true);
  assert.equal(g.snapshot().stop?.code, "COST_BUDGET_EXCEEDED");
});

check("TIMEOUT_BUDGET_EXCEEDED：超时停止", async () => {
  const g = new BudgetGuard({ ...base, maxDurationMs: 1 });
  const until = Date.now() + 10;
  while (Date.now() < until) {}
  assert.equal(g.afterTurn(turn({ input: 1, output: 1, totalTokens: 2 })), true);
  assert.equal(g.snapshot().stop?.code, "TIMEOUT_BUDGET_EXCEEDED");
});

check("COMPLETED：没有工具结果 = 自然收尾", () => {
  const g = new BudgetGuard(base);
  const ctx = { message: { usage: { input: 1, output: 1, totalTokens: 2 } }, toolResults: [], context: {}, newMessages: [] } as never;
  assert.equal(g.afterTurn(ctx), true);
  assert.equal(g.snapshot().stop?.code, "COMPLETED");
});

console.log(results.join("\n"));
const failed = results.filter(r => r.startsWith("❌")).length;
console.log(`\n结果：${results.length - failed}/${results.length} 通过`);
process.exit(failed === 0 ? 0 : 1);
