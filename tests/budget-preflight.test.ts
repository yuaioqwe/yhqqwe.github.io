import { describe, expect, it } from "vitest";
import { demoBudgetShortfall } from "../src/budget-guard.js";
import { budgetShortfallNotice, costLimitNotice } from "../src/outcome-notice.js";

describe("预算不足提示", () => {
  it("余额低于所需额度时给出差额", () => {
    expect(demoBudgetShortfall({ BUDGET_DEMO_AVAILABLE: "0.65", BUDGET_DEMO_REQUIRED: "0.70", BUDGET_DEMO_CURRENCY: "CNY" }))
      .toEqual({ kind: "insufficient_balance", currency: "CNY", available: 0.65, required: 0.7 });
  });
  it("未配置演示预算或余额足够时不拦截", () => {
    expect(demoBudgetShortfall({})).toBeUndefined();
    expect(demoBudgetShortfall({ BUDGET_DEMO_AVAILABLE: "0.70", BUDGET_DEMO_REQUIRED: "0.70" })).toBeUndefined();
    expect(demoBudgetShortfall({ BUDGET_DEMO_AVAILABLE: "bad", BUDGET_DEMO_REQUIRED: "0.70" })).toBeUndefined();
  });
  it("提示明确未发送模型请求，不冒充完成", () => {
    const text = budgetShortfallNotice({ kind: "insufficient_balance", currency: "CNY", available: 0.65, required: 0.7 });
    expect(text).toContain("本轮未完成");
    expect(text).toContain("¥0.65");
    expect(text).toContain("¥0.70");
    expect(text).toContain("本轮没有发送模型请求");
    expect(text).not.toContain("调查完成");
    expect(costLimitNotice(0.2, 0.2)).toContain("费用预算已用尽");
  });
});
