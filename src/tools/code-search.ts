// code.search / code.read —— 代码检索（只读，带版本绑定）
// 依据：3-1 p.21（read_file 沿调用链、路径边界）、3-7 p.13（模型看到的与 Runtime 校验的是同一版本）
import { createHash } from "node:crypto";
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { Type, type Static } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";

const TEXT_EXT = new Set([".ts", ".tsx", ".js", ".mjs", ".py", ".java", ".xml", ".properties", ".md", ".json", ".yaml", ".yml", ".sql"]);
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".cache", "artifacts"]);

// 借鉴 codex read_file：单行超长截断；返回总量按字符预算控制
const MAX_LINE_CHARS = 500;
const DEFAULT_CHAR_BUDGET = 8000;

function clip(line: string): string {
  return line.length > MAX_LINE_CHARS ? line.slice(0, MAX_LINE_CHARS) + " …[本行已截断]" : line;
}

// ---------------- 参数 ----------------
export const CodeSearchInput = Type.Object(
  {
    pattern: Type.Optional(Type.String({ description: "要找的内容：错误信息、字段名等，普通字符串" })),
    symbol: Type.Optional(
      Type.String({ description: "按完整函数名/类名精确找（推荐）：能区分定义、调用、测试" }),
    ),
    kind: Type.Optional(
      Type.String({
        description: "配合 symbol 用：def=只看定义，call=只看调用，test=只看测试，all=全部（默认 all）",
      }),
    ),
    glob: Type.Optional(Type.String({ description: "项目相对目录或文件；*.html 匹配各层文件名，templates/**/*.html 限定目录" })),
    max_results: Type.Optional(Type.Integer({ minimum: 1, maximum: 50, description: "最多几条，默认 20" })),
    offset: Type.Optional(Type.Integer({ minimum: 0, description: "从第几条开始，默认 0（翻页用）" })),
    context: Type.Optional(Type.Integer({ minimum: 0, maximum: 3, description: "每条上下各带几行，默认 0" })),
  },
  { additionalProperties: false },
);
export type CodeSearchArgs = Static<typeof CodeSearchInput>;

export const CodeReadInput = Type.Object(
  {
    path: Type.String({ description: "相对仓库根的文件路径，如 src/auth/session-policy.ts" }),
    from: Type.Optional(Type.Integer({ minimum: 1, description: "起始行，默认 1" })),
    lines: Type.Optional(Type.Integer({ minimum: 1, maximum: 400, description: "auto 局部回退或 slice/block 的行数，默认 80；精确读取用 slice" })),
    mode: Type.Optional(
      Type.String({ description: "auto 默认：小文件预算内全文，否则按范围；精确行数或续读指定 slice；block 按缩进取块" }),
    ),
    budget_chars: Type.Optional(
      Type.Integer({ minimum: 500, maximum: 60000, description: "本次返回的字符预算，默认 8000；超了就截断并给接着读的位置" }),
    ),
  },
  { additionalProperties: false },
);
export type CodeReadArgs = Static<typeof CodeReadInput>;

// ---------------- 治理元数据（给 Runtime 看） ----------------
export const codeSearchDefinition = {
  name: "code.search",
  version: "1.0.0",
  modelName: "code_search",
  description: "在代码仓库里找位置，只读。按完整函数名（symbol）+ kind=def 先看定义，kind=call 看谁在调用，kind=test 看测试。返回 文件:行 + 分类 + 版本。",
  permission: "code:read",
  risk: "read" as const,
  timeoutMs: 2000,
  maxRetries: 1,
  idempotent: true,
  auditFields: ["pattern", "glob"] as string[],
};

export const codeReadDefinition = {
  name: "code.read",
  version: "1.0.0",
  modelName: "code_read",
  description: "只读源码。默认小文件全文，大文件按行。检查覆盖范围，局部片段不能代表完整行为。分页续读请用 slice。",
  permission: "code:read",
  risk: "read" as const,
  timeoutMs: 2000,
  maxRetries: 1,
  idempotent: true,
  auditFields: ["path"] as string[],
};

// ---------------- 工具函数 ----------------
export function sha(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 12);
}

/** 路径必须落在仓库根里：挡掉 ../ 和绝对路径 */
function resolveWithin(root: string, p: string): string {
  const full = path.resolve(root, p);
  const rel = path.relative(root, full);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`PATH_ESCAPE: 不允许访问仓库外的路径 ${p}`);
  }
  return full;
}

// Keep the existing OKF revision domain stable; search additionally covers page sources.
const PAGE_EXT=new Set(['.html','.htm','.vue','.jsx','.jsp','.jinja','.jinja2']);
function inScope(rel:string,g:string){
  if(!g)return true;
  if(rel===g||rel.startsWith(g+'/'))return true;
  return path.posix.matchesGlob(g.includes('/')?rel:path.posix.basename(rel),g);
}
async function walk(root: string, dir = root, pages=false): Promise<string[]> {
  const out: string[] = [];
  const entries = await readdir(dir, { withFileTypes: true });
  for (const e of entries) {
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue;
      out.push(...(await walk(root, path.join(dir, e.name),pages)));
    } else if (e.isFile() && (TEXT_EXT.has(path.extname(e.name)) || (pages && PAGE_EXT.has(path.extname(e.name).toLowerCase())))) {
      out.push(path.join(dir, e.name));
    }
  }
  return out;
}

/** 仓库版本：所有文件内容哈希的汇总（没有 git 时用它当 revision） */
export async function repoRevision(root: string): Promise<string> {
  const files = await walk(root);
  const parts = [];
  for (const f of files.sort()) {
    parts.push(`${path.relative(root, f)}:${sha(await readFile(f, "utf-8"))}`);
  }
  return sha(parts.join("\n"));
}

export type HitKind = "def" | "call" | "test" | "match";
export type CodeHit = { file: string; line: number; text: string; revision: string; kind: HitKind };

const DECL_PATTERNS: RegExp[] = [
  /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+(\w+)/,
  /^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+(\w+)/,
  /^\s*(?:export\s+)?(?:const|let|var)\s+(\w+)\s*[:=]/,
  /^\s*(?:export\s+)?interface\s+(\w+)/,
  /^\s*(?:export\s+)?type\s+(\w+)\s*=/,
  /^\s*def\s+(\w+)/,
];

const isTestFile = (rel: string) => /(^|\/)(tests?|__tests__)\//.test(rel) || /\.(test|spec)\./.test(rel);

type SymbolIndex = { root: string; defs: Map<string, Set<string>> };
let INDEX: SymbolIndex | null = null;

/** 轻量符号索引：扫一遍文件，记下每个「声明」的位置（file:line）。
 *  说明：正则识别，不是 AST——够区分定义/调用，复杂语法（导出重命名等）可能漏。 */
export async function buildSymbolIndex(root: string): Promise<SymbolIndex> {
  if (INDEX && INDEX.root === root) return INDEX;
  const defs = new Map<string, Set<string>>();
  for (const f of await walk(root,root,true)) {
    const rel = path.relative(root, f).replace(/\\/g, "/");
    const content = await readFile(f, "utf-8");
    content.split("\n").forEach((line, i) => {
      for (const re of DECL_PATTERNS) {
        const m = re.exec(line);
        if (m && m[1]) {
          const set = defs.get(m[1]) ?? new Set<string>();
          set.add(`${rel}:${i + 1}`);
          defs.set(m[1], set);
          break;
        }
      }
    });
  }
  INDEX = { root, defs };
  return INDEX;
}

export type CodeSearchResult = {
  ok: boolean;
  code?: string;
  message?: string;
  mode?: "symbol" | "pattern";
  total: number;
  returned: number;
  offset?: number;
  next_offset?: number | null;
  by_kind?: Record<string, number>;
  repo_revision?: string;
  hits: CodeHit[];
  summary?: string;
};

const KIND_ORDER: Record<HitKind, number> = { def: 0, call: 1, test: 2, match: 3 };

export async function codeSearch(
  args: CodeSearchArgs,
  root?: string,
): Promise<CodeSearchResult> {
  const repoRoot = root ?? process.env.TRIAGE_CODE_ROOT ?? path.resolve(process.cwd(), "fixtures/demo-app");
  if (!args.pattern && !args.symbol) {
    return { ok: false, code: "INVALID_ARGUMENT", message: "pattern 和 symbol 至少给一个", total: 0, returned: 0, hits: [] };
  }

  const max = args.max_results ?? 20;
  const offset = args.offset ?? 0;
  const ctx = args.context ?? 0;
  const mode: "symbol" | "pattern" = args.symbol ? "symbol" : "pattern";

  let files: string[];
  try {
    files = await walk(repoRoot,repoRoot,true);
  } catch {
    return { ok: false, code: "DATA_NOT_FOUND", message: `仓库路径不存在：${repoRoot}`, total: 0, returned: 0, hits: [] };
  }
  const available=files.length;
  const scope=(args.glob??'').replace(/\\/g,'/').replace(/^\.\//,'').replace(/\/$/,'');
  if(scope)files=files.filter(f=>inScope(path.relative(repoRoot,f).split(path.sep).join('/'),scope));
  const index = mode === "symbol" ? await buildSymbolIndex(repoRoot) : null;
  const symRe = args.symbol ? new RegExp(`\\b${args.symbol.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`) : null;
  const needle = args.pattern?.toLowerCase();

  const all: CodeHit[] = [];
  for (const f of files) {
    const rel = path.relative(repoRoot, f).replace(/\\/g, "/");
    const content = await readFile(f, "utf-8");
    if (mode === "pattern" && !content.toLowerCase().includes(needle as string)) continue;
    if (mode === "symbol" && !content.includes(args.symbol as string)) continue;
    const lines = content.split("\n");
    const rev = sha(content);

    for (let i = 0; i < lines.length; i += 1) {
      const lineNo = i + 1;
      const hit = mode === "symbol" ? symRe!.test(lines[i]) : lines[i].toLowerCase().includes(needle as string);
      if (!hit) continue;

      let kind: HitKind = "match";
      if (mode === "symbol") {
        const key = `${rel}:${lineNo}`;
        if (isTestFile(rel)) kind = "test";
        else if (index?.defs.get(args.symbol as string)?.has(key)) kind = "def";
        else kind = "call";
      }

      const from = Math.max(0, i - ctx);
      const to = Math.min(lines.length, i + ctx + 1);
      const snippet = lines
        .slice(from, to)
        .map((l, k) => `${from + k + 1}: ${clip(l.trim())}`)
        .join(" ⏎ ");
      all.push({ file: rel, line: lineNo, text: snippet, revision: rev, kind });
    }
  }

  // 排序：定义 → 调用 → 测试；同类按文件行号
  all.sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.file.localeCompare(b.file) || a.line - b.line);

  const filtered = args.kind && args.kind !== "all" ? all.filter((h) => h.kind === args.kind) : all;
  const byKind: Record<string, number> = {};
  for (const h of filtered) byKind[h.kind] = (byKind[h.kind] ?? 0) + 1;

  const total = filtered.length;
  const page = filtered.slice(offset, offset + max);
  const nextOffset = offset + max < total ? offset + max : null;

  const summary = [
    `${mode === "symbol" ? `符号 ${args.symbol}` : `关键词 ${args.pattern}`}：命中 ${total} 处${
      nextOffset !== null ? `（显示 ${offset + 1}-${offset + page.length}，还有 ${total - offset - page.length} 条，offset=${nextOffset} 继续）` : ""
    }`,
    `范围：${scope||'项目支持的源码及模板'}，扫描 ${files.length}/${available} 个可检索文件；${!files.length?'范围未覆盖任何文件，请调整 glob':!total?'仅在此范围内未命中，不代表项目不存在':`本页 ${page.length} 条`}`,
    `分类：${Object.entries(byKind).map(([k, v]) => `${k}=${v}`).join("，") || "无"}`,
    ...page.map((h) => `[${h.kind}] ${h.file}:${h.line} ${h.text}`),
  ].join("\n");

  return {
    ok: true,
    mode,
    total,
    returned: page.length,
    offset,
    next_offset: nextOffset,
    by_kind: byKind,
    hits: page,
    summary,
  };
}

export type CodeReadResult = {
  ok: boolean;
  code?: string;
  message?: string;
  path?: string;
  mode?: "auto" | "slice" | "block";
  total_lines?: number;
  complete?: boolean;
  clipped_lines?: number[];
  prev_from?: number | null;
  from?: number;
  to?: number;
  revision?: string;
  content?: string;
  returned_lines?: number;
  chars?: number;
  truncated?: "lines" | "chars" | null;
  next_from?: number | null;
};

function indentOf(line: string): number {
  const m = /^(\s*)/.exec(line);
  return m ? m[1].replace(/\t/g, "    ").length : 0;
}

/** 按缩进取"块"：从锚点向上/向下扩，遇到缩进更浅或空行就停 */
function blockRange(lines: string[], anchorIdx: number, maxLines: number): [number, number] {
  const anchorIndent = indentOf(lines[anchorIdx]);
  let start = anchorIdx;
  let end = anchorIdx;
  while (start > 0 && anchorIdx - start < maxLines) {
    const prev = lines[start - 1];
    if (prev.trim() === "") break;
    if (indentOf(prev) < anchorIndent) {
      // 走到上一层：如果这行是块的开头（函数/类/if/for... 或 { 结尾），把它也带上再停
      if (/\{\s*$/.test(prev) || /^\s*(export\s+)?(async\s+)?(function|class|if|for|while|switch|try)\b/.test(prev)) {
        start -= 1;
      }
      break;
    }
    start -= 1;
  }
  while (end + 1 < lines.length && end - anchorIdx < maxLines) {
    const next = lines[end + 1];
    if (next.trim() === "") break;
    if (indentOf(next) < anchorIndent) {
      // 收尾那一行（} 或 }); 这类）缩进更浅也要带上，否则块缺右括号
      if (/^\s*[})\]]+[;,]?\s*$/.test(next)) end += 1;
      break;
    }
    end += 1;
  }
  return [start, end];
}

export async function codeRead(args: CodeReadArgs, root?: string): Promise<CodeReadResult> {
  const repoRoot = root ?? process.env.TRIAGE_CODE_ROOT ?? path.resolve(process.cwd(), "fixtures/demo-app");
  let full: string;
  try {
    full = resolveWithin(repoRoot, args.path);
  } catch (e) {
    return { ok: false, code: "PATH_ESCAPE", message: e instanceof Error ? e.message : String(e) };
  }
  try {
    const st = await stat(full);
    if (!st.isFile()) return { ok: false, code: "INVALID_ARGUMENT", message: `不是文件：${args.path}` };
  } catch {
    return { ok: false, code: "FILE_NOT_FOUND", message: `文件不存在：${args.path}` };
  }

  const text = await readFile(full, "utf-8");
  const lines = text.split("\n");
  const mode=args.mode??'auto';
  const from=args.from??1, maxLines=args.lines??80, budget=args.budget_chars??DEFAULT_CHAR_BUDGET;
  if(!['auto','slice','block'].includes(mode)||!Number.isInteger(from)||from<1||!Number.isInteger(maxLines)||maxLines<1||maxLines>400||!Number.isInteger(budget)||budget<500||budget>60000)
    return {ok:false,code:'INVALID_ARGUMENT',message:'检查 mode、from、lines 和 budget_chars'};
  const total=lines.length;
  if(from>total)return {ok:false,code:'OUT_OF_RANGE',total_lines:total,message:`起始行 ${from} 超出文件范围 1–${total}，请调整 from`};
  const anchor=from-1;
  const fullRead=mode==='auto'&&total<=400&&text.length<=budget&&lines.every(l=>l.length<=MAX_LINE_CHARS)&&
    lines.reduce((n,l,i)=>n+l.length+String(i+1).length+3,0)-1<=budget;
  let [start,end]=fullRead?[0,total-1]:mode==='block'?blockRange(lines,anchor,maxLines):[anchor,Math.min(total-1,anchor+maxLines-1)];
  // Reserve the anchor before adding preceding block lines.
  const render=(i:number)=>`${i+1}: ${clip(lines[i])}`;
  if(mode==='block'){
    let cost=render(anchor).length,lo=anchor;
    while(lo>start&&anchor-lo+1<maxLines&&cost+1+render(lo-1).length<=budget)cost+=1+render(--lo).length;
    start=lo;end=Math.min(end,start+maxLines-1);
  }
  const out:string[]=[],clipped:number[]=[];let chars=0,stopped=false;
  for(let i=start;i<=end;i++){
    let row=render(i);
    if(out.length&&chars+1+row.length>budget){stopped=true;break;}
    if(lines[i].length>MAX_LINE_CHARS||row.length>budget)clipped.push(i+1);
    if(row.length>budget)row=row.slice(0,budget-1)+'…';
    chars+=row.length+(out.length?1:0);out.push(row);
  }
  const to=start+out.length;
  const complete=start===0&&to===total&&!clipped.length;
  return {ok:true,path:args.path,mode:fullRead?'auto':mode==='block'?'block':'slice',from:start+1,to,total_lines:total,
    complete,clipped_lines:clipped,revision:sha(text),content:out.join('\n'),returned_lines:out.length,chars,
    truncated:stopped||clipped.length?'chars':complete?null:'lines',next_from:to<total?to+1:null,
    prev_from:start?Math.max(1,start-maxLines+1):null};
}

function describeRead(r:CodeReadResult){
  if(!r.ok)return `读取失败：${r.code} ${r.message}`;
  const notes=[r.complete?'全文':'局部，续读用 mode=slice'];
  if(r.prev_from)notes.push(`前方未读 1–${r.from!-1}，from=${r.prev_from}`);
  if(r.next_from)notes.push(`后方未读 ${r.next_from}–${r.total_lines}，from=${r.next_from}`);
  if(r.clipped_lines?.length)notes.push(`行内截断：${r.clipped_lines.slice(0,10).join(',')}`);
  return `${r.path}（第 ${r.from}-${r.to} 行，共 ${r.total_lines} 行，版本 ${r.revision}）${notes.join('；')}\n${r.content}`;
}

// ---------------- 包成 pi 的 AgentTool ----------------
export function createCodeSearchTool(root?: string): AgentTool {
  return {
    name: codeSearchDefinition.modelName,
    label: "代码检索",
    description: codeSearchDefinition.description,
    parameters: CodeSearchInput,
    async execute(_id, args) {
      const r = await codeSearch(args as CodeSearchArgs, root);
      return {
        content: [{ type: "text", text: r.ok ? (r.summary ?? "") : `检索失败：${r.code} ${r.message}` }],
        details: r,
      };
    },
  };
}

export function createCodeReadTool(root?: string): AgentTool {
  return {
    name: codeReadDefinition.modelName,
    label: "读代码",
    description: codeReadDefinition.description,
    parameters: CodeReadInput,
    async execute(_id, args) {
      const r = await codeRead(args as CodeReadArgs, root); 
      return {content:[{type:'text',text:describeRead(r)}],details:r};
    },
  };
}
