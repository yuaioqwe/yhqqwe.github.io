// Day 9 前置：数据取证工具（只读）—— db_schema / db_query
// 用于"数据问题"判定：从仓库自带的 sqlite3 里查事实，而不是靠模型猜
import { existsSync } from "node:fs";
import path from "node:path";
import { Type, type Static } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";

const MAX_ROWS = 50;
const MAX_CELL = 120;
const FORBIDDEN = /\b(attach|detach|pragma|vacuum|insert|update|delete|drop|alter|create|replace|truncate|begin|commit|rollback)\b/i;

export const DbSchemaInput = Type.Object(
  { db: Type.Optional(Type.String({ description: "数据库文件：仓库名（如 food-app）或仓库内相对路径；不填用当前项目的默认库" })) },
  { additionalProperties: false },
);
export const DbQueryInput = Type.Object(
  {
    db: Type.Optional(Type.String({ description: "数据库文件：仓库名（如 food-app）或仓库内相对路径；不填用当前项目的默认库" })),
    sql: Type.String({ description: "只读 SQL：只能 SELECT / WITH 开头，单条语句" }),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: MAX_ROWS, description: `最多返回多少行，默认 20（上限 ${MAX_ROWS}）` })),
  },
  { additionalProperties: false },
);
export type DbQueryArgs = Static<typeof DbQueryInput>;

export const dbSchemaDefinition = {
  name: "db.schema",
  version: "1.0.0",
  modelName: "db_schema",
  description: "看一个 sqlite 数据库有哪些表、每张表的列和行数（只读）。先看结构再写 SQL，别猜表名。",
  permission: "db:read",
  risk: "read" as const,
  timeoutMs: 3000,
  maxRetries: 1,
  idempotent: true,
  auditFields: ["db"] as string[],
};

export const dbQueryDefinition = {
  name: "db.query",
  version: "1.0.0",
  modelName: "db_query",
  description: "对一个 sqlite 数据库执行只读查询（只允许 SELECT/WITH、单条语句、最多 50 行）。用于确认数据问题：订单金额、库存、数量对不上时查事实。",
  permission: "db:read",
  risk: "read" as const,
  timeoutMs: 3000,
  maxRetries: 1,
  idempotent: true,
  auditFields: ["db", "sql"] as string[],
};

const REPO_ROOT = process.env.TRIAGE_REPO_ROOT ?? path.resolve("fixtures/repos");

/** db 参数 → 文件路径；必须在 fixtures/repos 之内（挡 ../ 与绝对路径越界） */
export function resolveDb(db: string): string {
  const rel = db.includes("/") || db.includes("\\") ? db : path.join("fixtures/repos", db, "db.sqlite3");
  const full = path.resolve(rel);
  const base = path.resolve("fixtures/repos");
  const relToBase = path.relative(base, full);
  if (relToBase.startsWith("..") || path.isAbsolute(relToBase)) throw new Error(`PATH_ESCAPE：${db} 不在 fixtures/repos 内`);
  if (!existsSync(full)) throw new Error(`DB_NOT_FOUND：${db}`);
  return full;
}

export function assertReadOnlySql(sql: string): string {
  const cleaned = sql.trim().replace(/;+\s*$/, "");
  if (!cleaned) throw new Error("INVALID_SQL：空 SQL");
  if (cleaned.includes(";")) throw new Error("INVALID_SQL：只允许单条语句");
  if (!/^(select|with)\b/i.test(cleaned)) throw new Error("READONLY_ONLY：只允许 SELECT / WITH 查询");
  if (FORBIDDEN.test(cleaned)) throw new Error("READONLY_ONLY：SQL 里出现了写操作或危险关键字");
  return cleaned;
}

function clip(v: unknown): string {
  const s = v === null || v === undefined ? "NULL" : String(v);
  return s.length > MAX_CELL ? s.slice(0, MAX_CELL) + "…" : s;
}

function fmtTable(rows: Array<Record<string, unknown>>): string {
  if (rows.length === 0) return "(0 行)";
  const cols = Object.keys(rows[0]);
  const lines = [cols.join(" | ")];
  for (const r of rows) lines.push(cols.map((c) => clip(r[c])).join(" | "));
  return lines.join("\n");
}

async function openDb(file: string) {
  const mod = await import("node:sqlite" as string);
  const db = new mod.DatabaseSync(file, { readOnly: true });
  return db;
}

export interface DbResult {
  ok: boolean;
  code?: string;
  message?: string;
  text: string;
  rows?: number;
  truncated?: boolean;
}

export async function dbSchema(db: string): Promise<DbResult> {
  try {
    const file = resolveDb(db);
    const conn = await openDb(file);
    try {
      const tables = conn.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as Array<{ name: string }>;
      const out: string[] = [`[db] ${db}（只读）共 ${tables.length} 张表`];
      for (const t of tables.slice(0, 40)) {
        const cols = conn.prepare(`PRAGMA table_info(${JSON.stringify(t.name).replace(/"/g, "'")})`).all() as Array<{ name: string; type: string }>;
        const cnt = conn.prepare(`SELECT COUNT(*) AS c FROM "${t.name.replace(/"/g, '""')}"`).get() as { c: number };
        out.push(`- ${t.name}（${cnt.c} 行）：${cols.map((c) => `${c.name} ${c.type}`.trim()).join(", ")}`);
      }
      if (tables.length > 40) out.push(`… 还有 ${tables.length - 40} 张表`);
      return { ok: true, text: out.join("\n") };
    } finally {
      conn.close();
    }
  } catch (e) {
    const msg = (e as Error).message;
    const code = msg.split("：")[0];
    return { ok: false, code, message: msg, text: msg };
  }
}

export async function dbQuery(args: DbQueryArgs): Promise<DbResult> {
  try {
    if (!args.db) return { ok: false, code: "INVALID_ARGUMENT", message: "没有指定数据库，且当前项目没有默认库", text: "INVALID_ARGUMENT：没有指定数据库，且当前项目没有默认库" };
    const file = resolveDb(args.db);
    const clean = assertReadOnlySql(args.sql);
    const limit = args.limit ?? 20;
    const withLimit = /\blimit\s+\d+/i.test(clean) ? clean : `${clean} LIMIT ${limit + 1}`;

    const conn = await openDb(file);
    try {
      const stmt = conn.prepare(withLimit);
      let rows = stmt.all() as Array<Record<string, unknown>>;
      let truncated = false;
      if (rows.length > limit) {
        rows = rows.slice(0, limit);
        truncated = true;
      }
      const head = `[db] ${args.db} · ${rows.length} 行${truncated ? `（truncated，已截到 ${limit}）` : ""}`;
      return { ok: true, rows: rows.length, truncated, text: `${head}\n${fmtTable(rows)}` };
    } finally {
      conn.close();
    }
  } catch (e) {
    const msg = (e as Error).message;
    const code = msg.split("：")[0];
    return { ok: false, code, message: msg, text: msg };
  }
}

export function createDbSchemaTool(defaultDb?: string): AgentTool {
  return {
    name: dbSchemaDefinition.modelName,
    label: "看数据库结构",
    description: dbSchemaDefinition.description,
    parameters: DbSchemaInput,
    async execute(_id, args) {
      const db = (args as { db?: string }).db || defaultDb || "";
      if (!db) return { content: [{ type: "text", text: "INVALID_ARGUMENT：没有指定数据库，且当前项目没有默认库" }], details: { ok: false } };
      const r = await dbSchema(db);
      return { content: [{ type: "text", text: r.text }], details: r };
    },
  };
}

export function createDbQueryTool(defaultDb?: string): AgentTool {
  return {
    name: dbQueryDefinition.modelName,
    label: "查数据",
    description: dbQueryDefinition.description,
    parameters: DbQueryInput,
    async execute(_id, args) {
      const a = args as DbQueryArgs;
      const db = a.db || defaultDb || "";
      if (!db) return { content: [{ type: "text", text: "INVALID_ARGUMENT：没有指定数据库，且当前项目没有默认库" }], details: { ok: false } };
      const r = await dbQuery({ ...a, db });
      return { content: [{ type: "text", text: r.text }], details: r };
    },
  };
}
