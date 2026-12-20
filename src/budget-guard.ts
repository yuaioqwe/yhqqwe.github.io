// Day 4：循环护栏（BudgetGuard）
// 六项预算 + 固定判定顺序 + 每个停止都有稳定 code
import { createHash } from "node:crypto";
import type {
  BeforeToolCallContext,
  BeforeToolCallResult,
  ShouldStopAfterTurnContext,
} from "@earendil-works/pi-agent-core";

export interface Budget {
  /** 最多几轮（一轮 = 一次模型回复 + 它发起的工具调用） */
  maxTurns: number;
  /** 最多执行几次工具 */
  maxToolCalls: number;
  /** 同一个工具 + 同一组参数，最多重复几次 */
  maxRepeatedCall: number;
  /** 累计 token 上限（input + output） */
  maxTotalTokens: number;
  /** 累计花费上限（美元） */
  maxCostUsd: number;
  /** 整趟 run 的墙钟上限（毫秒） */
  maxDurationMs: number;
}

export const DEFAULT_BUDGET: Budget = {
  maxTurns: 15,
  maxToolCalls: 20,
  maxRepeatedCall: 2,
  maxTotalTokens: 200_000,
  maxCostUsd: 0.2,
  maxDurationMs: 180_000,
};

export interface BudgetShortfall {
  kind: "insufficient_balance";
  currency: string;
  available: number;
  required: number;
}

/** Demo-only preflight: explicit demo values must both be configured and available must be below required. */
export function demoBudgetShortfall(env: NodeJS.ProcessEnv = process.env): BudgetShortfall | undefined {
  if (env.BUDGET_DEMO_AVAILABLE === undefined || env.BUDGET_DEMO_REQUIRED === undefined) return undefined;
  const available = Number(env.BUDGET_DEMO_AVAILABLE);
  const required = Number(env.BUDGET_DEMO_REQUIRED);
  if (!Number.isFinite(available) || !Number.isFinite(required) || available < 0 || required < 0 || available >= required) return undefined;
  return { kind: "insufficient_balance", currency: (env.BUDGET_DEMO_CURRENCY || "CNY").toUpperCase(), available, required };
}

export type StopCode =
  | "COMPLETED"
  | "MAX_TURNS_EXCEEDED"
  | "MAX_TOOL_CALLS_EXCEEDED"
  | "REPEATED_ACTION"
  | "TOKEN_BUDGET_EXCEEDED"
  | "COST_BUDGET_EXCEEDED"
  | "TIMEOUT_BUDGET_EXCEEDED"
  | "HISTORY_SUMMARY_STOPPED"
  | "CONTEXT_WINDOW_EXCEEDED"
  | "AWAITING_APPROVAL"
  | "ENDED"
  | "UPSTREAM_ERROR";   // 模型调用本身失败（上游报错/超时/上下文超限），循环直接返回

export interface StopInfo {
  code: StopCode;
  detail: string;
  /** 在哪一轮 / 第几次工具调用时触发的 */
  atTurn: number;
  atToolCall: number;
}

export interface GuardSnapshot {
  turn: number;
  toolCalls: number;
  tokens: number;
  costUsd: number;
  durationMs: number;
  repeated: Record<string, number>;
  costEstimated?: boolean;
  stop?: StopInfo;
}

/** 参数指纹：先按键名排序再序列化，同样的参数一定得到同样的指纹 */
export function fingerprint(toolName: string, args: unknown): string {
  const stable = (value: unknown): unknown => {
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
  };
  const raw = `${toolName}|${JSON.stringify(stable(args ?? {}))}`;
  return createHash("sha256").update(raw).digest("hex").slice(0, 12);
}

/** 每百万 token 的单价（美元）。厂商不返回金额时按它估算。 */
export interface Price { inPerM: number; outPerM: number }

const DEFAULT_PRICE: Price = { inPerM: 0.28, outPerM: 0.42 };

export class BudgetGuard {
  readonly state = {
    turn: 0,
    toolCalls: 0,
    tokens: 0,
    costUsd: 0,
    startedAt: Date.now(),
    repeated: new Map<string, number>(),
    stop: undefined as StopInfo | undefined,
  };

  costEstimated = false;

  constructor(readonly budget: Budget, private readonly price: Price = DEFAULT_PRICE) {}

  /** 工具执行前：先判总次数，再判重复（便宜的判断放前面） */
  beforeToolCall(context: BeforeToolCallContext): BeforeToolCallResult | undefined {
    if (this.state.stop) {
      return { block: true, reason: `已停止（${this.state.stop.code}），不再执行工具。`, terminate: true };
    }

    if (this.state.toolCalls + 1 > this.budget.maxToolCalls) {
      this.halt("MAX_TOOL_CALLS_EXCEEDED", `工具调用已达上限 ${this.budget.maxToolCalls} 次`);
      return { block: true, reason: `MAX_TOOL_CALLS_EXCEEDED：已到 ${this.budget.maxToolCalls} 次上限，不再执行。`, terminate: true };
    }

    const key = fingerprint(context.toolCall.name, context.args);
    const seen = (this.state.repeated.get(key) ?? 0) + 1;
    this.state.repeated.set(key, seen);

    if (seen > this.budget.maxRepeatedCall) {
      this.halt(
        "REPEATED_ACTION",
        `同一工具同一参数第 ${seen} 次：${context.toolCall.name}`,
      );
      return {
        block: true,
        reason: `REPEATED_ACTION：${context.toolCall.name} 用同一组参数已调用 ${seen} 次，换条件再查。`,
        terminate: true,
      };
    }

    this.state.toolCalls += 1;
    return undefined;
  }

  /** 每轮结束：累计用量，然后按固定顺序判四项预算 */
  afterTurn(context: ShouldStopAfterTurnContext): boolean {
    if (this.recordModelUsage(context.message.usage)) return true;
    if (context.toolResults.length === 0) {
      this.state.stop = { code: "COMPLETED", detail: "模型给出最终回答，无工具调用", atTurn: this.state.turn, atToolCall: this.state.toolCalls };
      return true;
    }
    return false;
  }

  recordModelUsage(usage: ShouldStopAfterTurnContext['message']['usage']): boolean {
    this.state.turn += 1;
    if (usage) {
      const input = usage.input ?? 0;
      const output = usage.output ?? 0;
      this.state.tokens += usage.totalTokens ?? input + output;

      const reported = (usage as { cost?: { total?: number } }).cost?.total ?? 0;
      if (reported > 0) {
        this.state.costUsd += reported;
      } else if (input + output > 0) {
        // 厂商没给金额：按 token 单价估算，并在结果里标注"估算"
        this.costEstimated = true;
        this.state.costUsd += (input / 1e6) * this.price.inPerM + (output / 1e6) * this.price.outPerM;
      }
    }

    if (this.state.stop) return true;

    // 固定顺序：轮数 → token → 花费 → 时长（越便宜越先判）
    if (this.state.turn >= this.budget.maxTurns) {
      this.halt("MAX_TURNS_EXCEEDED", `已跑满 ${this.budget.maxTurns} 轮`);
      return true;
    }
    if (this.state.tokens >= this.budget.maxTotalTokens) {
      this.halt("TOKEN_BUDGET_EXCEEDED", `累计 ${this.state.tokens} token，超过上限 ${this.budget.maxTotalTokens}`);
      return true;
    }
    if (this.state.costUsd >= this.budget.maxCostUsd) {
      this.halt("COST_BUDGET_EXCEEDED", `累计 $${this.state.costUsd.toFixed(4)}，超过上限 $${this.budget.maxCostUsd}`);
      return true;
    }
    if (this.durationMs() >= this.budget.maxDurationMs) {
      this.halt("TIMEOUT_BUDGET_EXCEEDED", `已耗时 ${Math.round(this.durationMs() / 1000)}s，超过上限 ${Math.round(this.budget.maxDurationMs / 1000)}s`);
      return true;
    }

    return false;
  }

  durationMs(): number {
    return Date.now() - this.state.startedAt;
  }

  snapshot(): GuardSnapshot {
    return {
      turn: this.state.turn,
      toolCalls: this.state.toolCalls,
      tokens: this.state.tokens,
      costUsd: Number(this.state.costUsd.toFixed(6)),
      durationMs: this.durationMs(),
      repeated: Object.fromEntries(this.state.repeated),
      costEstimated: this.costEstimated,
      stop: this.state.stop,
    };
  }

  /** 给模型看的停止说明（用户侧和 trace 用同一句） */
  stopMessage(): string {
    const s = this.state.stop;
    if (!s) return "run 未结束（没有触发停止条件）";
    return `${s.code}：${s.detail}（发生在第 ${s.atTurn} 轮 / 第 ${s.atToolCall} 次工具调用）`;
  }

  /** Stop before or between requests without issuing another model call. */
  stopWith(code: StopCode, detail: string): void {
    this.halt(code, detail);
  }

  private halt(code: StopCode, detail: string): void {
    if (this.state.stop) return;
    this.state.stop = { code, detail, atTurn: this.state.turn, atToolCall: this.state.toolCalls };
  }
}
