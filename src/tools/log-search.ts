// log.search —— 日志检索工具（只读）
// 依据：《2-Tool Runtime 设计》p.7 三组字段（调用契约 / 运行治理 / 真实实现）
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Type, type Static } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";

// ---------------- 第一组：调用契约 ----------------
export const LogSearchInput = Type.Object(
  {
    date: Type.Optional(Type.String({ description: "日志日期，如 2026-12-08（默认 2026-12-08）" })),
    from: Type.Optional(Type.String({ description: "开始时间，HH:MM，如 14:00" })),
    to: Type.Optional(Type.String({ description: "结束时间，HH:MM，如 14:30" })),
    service: Type.Optional(Type.String({ description: "服务名，如 auth-api" })),
    code: Type.Optional(Type.String({ description: "错误码，如 SESSION_EXPIRED（推荐，稳定）" })),
    level: Type.Optional(Type.String({ description: "DEBUG/INFO/WARN/ERROR，默认 INFO 及以上" })),
    trace_id: Type.Optional(Type.String({ description: "链路 id，用来拉同一次请求的全部日志" })),
    keyword: Type.Optional(Type.String({ description: "关键词，只在已收窄的范围内匹配" })),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 50, description: "最多返回几条，默认 20" })),
    offset: Type.Optional(Type.Integer({ minimum: 0, description: "从第几条开始（翻页用），默认 0" })),
    budget_chars: Type.Optional(
      Type.Integer({ minimum: 500, maximum: 20000, description: "本次返回的字符预算，默认 6000；超了就截断并给 next_offset" }),
    ),
  },
  { additionalProperties: false },
);

export type LogSearchArgs = Static<typeof LogSearchInput>;

// ---------------- 第二组：运行治理（给 Runtime 看，不给模型看） ----------------
export const logSearchDefinition = {
  name: "log.search",
  version: "1.0.0",
  modelName: "log_search", // 模型看到的投影名（内部名带点，模型名用下划线）
  description: "按时间窗 / 错误码 / trace_id 检索业务日志，只读。返回命中总数、按错误码分组、以及带行号的原文摘要。",
  permission: "log:read",
  risk: "read" as const,
  timeoutMs: 3000,
  maxRetries: 1,
  idempotent: true, // 只读，可安全重试
  auditFields: ["code", "trace_id", "service"] as string[],
  sensitiveFields: ["phone", "access_token"] as string[],
};

// ---------------- 脱敏 ----------------
export function redact(text: string): string {
  return text
    .replace(/(phone=)(1[3-9]\d{9})/g, (_m, p: string, n: string) => `${p}${n.slice(0, 3)}****${n.slice(7)}`)
    .replace(/(access_token=)([A-Za-z0-9._-]+)/g, "$1***")
    .replace(/\b(sk-[A-Za-z0-9]{6,})/g, "sk-***");
}

// ---------------- 类型 ----------------
type LogRecord = {
  ts: string;
  level: string;
  service: string;
  trace_id: string;
  code: string;
  message: string;
  [k: string]: unknown;
};

export type LogHit = {
  file: string;
  line: number;
  ts: string;
  level: string;
  service: string;
  code: string;
  trace_id: string;
  message: string; // 已脱敏
};

export type LogSearchResult =
  | {
      ok: true;
      query: Record<string, unknown>;
      total: number;
      returned: number;
      truncated: boolean;
      offset?: number;
      next_offset?: number | null;
      chars?: number;
      time_range: [string, string] | null;
      by_code: Record<string, number>;
      hits: LogHit[];
      summary: string;
    }
  | { ok: false; code: string; message: string };

const LEVEL_RANK: Record<string, number> = { DEBUG: 0, INFO: 1, WARN: 2, ERROR: 3 };
const MIN_LEVEL_DEFAULT = "INFO";
const MAX_WINDOW_MINUTES = 60;

function toMinutes(hhmm: string): number {
  const m = /^(\d{2}):(\d{2})$/.exec(hhmm);
  if (!m) throw new Error(`时间格式必须是 HH:MM，收到 ${hhmm}`);
  return Number(m[1]) * 60 + Number(m[2]);
}

/** 真正的实现：读文件 → 收窄 → 过滤 → 排序截断 → 摘要 */
export async function logSearch(args: LogSearchArgs, dataDir?: string): Promise<LogSearchResult> {
  const dir = dataDir ?? process.env.TRIAGE_LOG_DIR ?? path.resolve(process.cwd(), "data/logs");
  const date = args.date ?? "2026-12-08";

  // --- 1. 校验：至少给一个收窄条件 ---
  const narrowed = Boolean((args.from && args.to) || args.code || args.trace_id || args.service);
  if (!narrowed) {
    return {
      ok: false,
      code: "INVALID_ARGUMENT",
      message: "至少给一个收窄条件：from+to（时间窗）、code、trace_id 或 service。否则就是全量扫描。",
    };
  }
  if ((args.from && !args.to) || (!args.from && args.to)) {
    return { ok: false, code: "INVALID_ARGUMENT", message: "from 和 to 必须成对出现" };
  }
  if (args.from && args.to) {
    const span = toMinutes(args.to) - toMinutes(args.from);
    if (span <= 0) return { ok: false, code: "INVALID_ARGUMENT", message: "时间窗必须 from < to" };
    if (span > MAX_WINDOW_MINUTES)
      return { ok: false, code: "INVALID_ARGUMENT", message: `时间窗不能超过 ${MAX_WINDOW_MINUTES} 分钟，请收窄` };
  }

  // --- 2. 读文件 ---
  const file = path.join(dir, `${date}.jsonl`);
  let raw: string;
  try {
    raw = await readFile(file, "utf-8");
  } catch {
    return { ok: false, code: "DATA_NOT_FOUND", message: `日志文件不存在：${file}` };
  }

  // --- 3. 收窄 + 过滤 ---
  const minLevel = LEVEL_RANK[args.level ?? MIN_LEVEL_DEFAULT] ?? LEVEL_RANK.INFO;
  const fromMin = args.from ? toMinutes(args.from) : null;
  const toMin = args.to ? toMinutes(args.to) : null;
  const kw = args.keyword?.toLowerCase();

  const hits: LogHit[] = [];
  const lines = raw.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) continue;
    let rec: LogRecord;
    try {
      rec = JSON.parse(line) as LogRecord;
    } catch {
      continue; // 坏行跳过，不让一条脏数据搞挂整个检索
    }

    const hhmm = rec.ts.slice(11, 16);
    if (fromMin !== null && toMin !== null) {
      const t = toMinutes(hhmm);
      if (t < fromMin || t >= toMin) continue;
    }
    if (args.service && rec.service !== args.service) continue;
    if (args.code && rec.code !== args.code) continue;
    if (args.trace_id && rec.trace_id !== args.trace_id) continue;
    if ((LEVEL_RANK[rec.level] ?? 0) < minLevel) continue;
    if (kw && !line.toLowerCase().includes(kw)) continue;

    hits.push({
      file: path.basename(file),
      line: i + 1,
      ts: rec.ts,
      level: rec.level,
      service: rec.service,
      code: rec.code,
      trace_id: rec.trace_id,
      message: redact(rec.message),
    });
  }

  // --- 4. 排序 + 截断 ---
  // 按 trace 拉链路：纯时间正序（要讲故事，顺序不能乱）
  // 普通检索：错误优先，其次时间正序（先把可疑的顶上来）
  const chainMode = Boolean(args.trace_id);
  hits.sort((a, b) => {
    if (!chainMode) {
      const lr = (LEVEL_RANK[b.level] ?? 0) - (LEVEL_RANK[a.level] ?? 0);
      if (lr !== 0) return lr;
    }
    return a.ts.localeCompare(b.ts);
  });

  const limit = args.limit ?? 20;
  const offset = args.offset ?? 0;
  const total = hits.length;
  const kept = hits.slice(offset, offset + limit);
  const nextOffset = offset + kept.length < total ? offset + kept.length : null;

  // --- 5. 摘要 ---
  const byCode: Record<string, number> = {};
  for (const h of hits) byCode[h.code] = (byCode[h.code] ?? 0) + 1;
  const timeRange: [string, string] | null = hits.length
    ? [hits[0].ts.slice(11, 19), hits[hits.length - 1].ts.slice(11, 19)]
    : null;

  const budget = args.budget_chars ?? 6000;
  const clip = (t: string, n = 300) => (t.length > n ? t.slice(0, n) + "…" : t);

  const head = [
    `命中 ${total} 条${nextOffset !== null ? `，本次显示 ${offset + 1}-${offset + kept.length}` : ""}`,
    timeRange ? `时间范围 ${timeRange[0]} → ${timeRange[1]}` : "时间范围：无",
    `按错误码分组：${Object.entries(byCode).map(([k, v]) => `${k}=${v}`).join("，") || "无"}`,
    "",
  ].join("\n");

  let chars = head.length;
  const rows: string[] = [];
  for (const h of kept) {
    const row = `[${h.file}:${h.line}] ${h.ts.slice(11, 19)} ${h.level} ${h.service} ${h.code} | ${clip(h.message)}`;
    if (chars + row.length + 1 > budget && rows.length > 0) break;
    rows.push(row);
    chars += row.length + 1;
  }
  const tail =
    nextOffset !== null ? `\n（还有 ${total - offset - rows.length} 条，offset=${nextOffset} 继续）` : "";
  const summary = [head, ...rows, tail].filter(Boolean).join("\n");

  return {
    ok: true,
    query: { ...args, date, minLevel: args.level ?? MIN_LEVEL_DEFAULT },
    total,
    returned: rows.length,
    truncated: nextOffset !== null,
    offset,
    next_offset: nextOffset,
    chars,
    time_range: timeRange,
    by_code: byCode,
    hits: kept,
    summary,
  };
}

/** 包成 pi 的 AgentTool：模型只看到 name/description/parameters */
export function createLogSearchTool(dataDir?: string): AgentTool {
  return {
    name: logSearchDefinition.modelName,
    label: "日志检索",
    description: logSearchDefinition.description,
    parameters: LogSearchInput,
    async execute(_toolCallId, args) {
      const result = await logSearch(args as LogSearchArgs, dataDir);
      if (!result.ok) {
        return {
          content: [{ type: "text", text: `检索失败：${result.code} ${result.message}` }],
          details: { ok: false, code: result.code },
        };
      }
      return {
        content: [{ type: "text", text: result.summary }],
        details: result, // 完整命中留给程序，不进模型上下文
      };
    },
  };
}
