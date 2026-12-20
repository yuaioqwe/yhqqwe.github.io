// Day 5：策略判断——只读放行，仅数据工单需要人工确认；plan 模式一律拒
export type Mode = "plan" | "execute";

export type Decision =
  | { action: "allow" }
  | { action: "deny"; code: string; reason: string }
  | { action: "confirm"; reason: string };

export interface ToolMeta {
  name: string;
  risk: "read" | "write";
}

/** 顺序固定：先看模式，再看风险，最后放行 */
export function evaluate(tool: ToolMeta, mode: Mode): Decision {
  if (mode === "plan" && tool.risk !== "read") {
    return { action: "deny", code: "PLAN_MODE_DENIED", reason: `plan 模式是只读预演，不执行 ${tool.name}（risk=${tool.risk}）` };
  }

  if (tool.risk === "write") {
    if (tool.name === "patch.apply" || tool.name === "apply_patch") return { action: "allow" };
    if (tool.name === "ticket.create" || tool.name === "ticket_create") return { action: "confirm", reason: "审核数据变更方案，仅建单，不执行 SQL" };
    return { action: "deny", code: "UNSUPPORTED_WRITE", reason: "未授权写操作" };
  }
  return { action: "allow" };
}

/** 给人看的参数摘要：只挑关键字段，不打印全量 */
export function summarize(toolName: string, args: Record<string, unknown>): string {
  if (toolName === "ticket.create" || toolName === "ticket_create") {
    const title = String(args.title ?? "");
    const severity = String(args.severity ?? "");
    const trace = args.source_trace ? `，trace=${String(args.source_trace)}` : "";
    return `数据工单 · ${args.project}「${title}」（${severity}）${trace} ｜ ${args.detail} ｜ ${args.sql} ｜ 批准仅建单`;
  }
  const keys = Object.keys(args).slice(0, 4).join(", ");
  return `${toolName} 参数：${keys}`;
}
