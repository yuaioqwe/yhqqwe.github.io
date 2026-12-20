import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { summaryPolicy, summaryBudget, summaryPrompt, loadSummaryConfig } from "../src/history-summary.js";

const dirs: string[] = [];
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });

describe("旧历史摘要阈值", () => {
  it("正常模式按 128K 窗口扣除输出和余量后取 75%", () => {
    const policy = summaryPolicy(128_000, 2048, undefined, 75);
    expect(policy.available).toBe(119_552);
    expect(policy.threshold).toBe(89_664);
    expect(policy.thresholdPercent).toBe(75);
    expect(policy.outputBudget.targetRatio).toBe(0.2);
    expect(policy.outputBudget.windowCapRatio).toBe(0.05);
  });
  it("只调整百分比就会改变阈值", () => {
    const low = summaryPolicy(128_000, 2048, undefined, 5);
    const high = summaryPolicy(128_000, 2048, undefined, 60);
    expect(low.threshold).toBe(Math.floor(119_552 * 5 / 100));
    expect(high.threshold).toBe(Math.floor(119_552 * 60 / 100));
  });
  it("配置文件只读一个阈值百分数，非法值回退 75", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "triage-summary-config-")); dirs.push(dir);
    const file = path.join(dir, "triage.config.json");
    writeFileSync(file, JSON.stringify({ summaryThresholdPercent: 12 }));
    expect(loadSummaryConfig(file).thresholdPercent).toBe(12);
    writeFileSync(file, JSON.stringify({ summaryThresholdPercent: 0 }));
    expect(loadSummaryConfig(file).thresholdPercent).toBe(75);
    expect(loadSummaryConfig(path.join(dir, "missing.json")).thresholdPercent).toBe(75);
  });
  it("摘要输出预算按内容 20% 计算，并受窗口 5% 和 10K 封顶", () => {
    const small = summaryBudget([{ content: "x".repeat(20_000) }], 128_000);
    expect(small.contentTokens).toBe(10_001);
    expect(small.target).toBe(2000);
    const large = summaryBudget([{ content: "x".repeat(200_000) }], 128_000);
    expect(large.windowCap).toBe(6400);
    expect(large.target).toBe(6400);
  });
  it("提示词带目标 Token 数和固定交接结构", () => {
    const text = summaryPrompt(6400);
    expect(text).toContain("目标约 6400 Token");
    expect(text).toContain("最近未完成的任务");
    expect(text).toContain("已完成与已核实");
    expect(text).toContain("不授予任何权限");
  });
});
