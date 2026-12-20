// wiki.lookup —— 业务场景知识库（只读，按层取 + 核验是否过期）
// 模式：LLM Wiki（用模型维护 markdown 知识库）+ OKF 风格 front-matter + 场景为单位组织
// 关键点：① 按需供给（渐进披露 level）② 按业务场景组织（不按仓库/模块）
//         ③ 返回 commit + confidence，让 agent 回代码核验 ④ 入口场景路由用 BM25（相似度只用来找入口，不用来取链路）
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { Type, type Static } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";

import { repoRevision } from "./code-search.js";

export const WikiLookupInput = Type.Object(
  {
    query: Type.Optional(
      Type.String({ description: "用户原话或业务关键词（黑话也行，如“被踢下线”）；给了它就先做场景路由" }),
    ),
    scene: Type.Optional(Type.String({ description: "场景名（front-matter 的 scene 字段），已知时直接指定" })),
    level: Type.Optional(
      Type.String({
        description:
          "读到哪一层：route=只用 BM25 找场景（默认，当只给 query）；summary=所有场景一行摘要；scene=完整场景；links=只看入口→链路；deps=只看依赖与波及面；verify=核验 commit 是否过期",
      }),
    ),
  },
  { additionalProperties: false },
);
export type WikiLookupArgs = Static<typeof WikiLookupInput>;

export const wikiLookupDefinition = {
  name: "wiki.lookup",
  version: "1.0.0",
  modelName: "wiki_lookup",
  description:
    "查业务场景知识库，只读。先用 query 做场景路由（BM25，把用户黑话对到场景名），再按 level 逐层读：summary → scene → links → deps；返回里带 commit 和 confidence，读代码后要核对 commit 是否还是当前版本。",
  permission: "wiki:read",
  risk: "read" as const,
  timeoutMs: 2000,
  maxRetries: 1,
  idempotent: true,
  auditFields: ["query", "scene", "level"] as string[],
};

// ---------------- 解析 ----------------
export interface WikiScene {
  file: string;
  project: string;
  repo: string;
  scene: string;
  domain: string;
  owner: string;
  entry: string;
  depends: string[];
  aliases: string[];
  commit: string;
  confidence: number;
  updated: string;
  body: string;
  sections: Record<string, string>;
}

function parseFrontMatter(raw: string): { meta: Record<string, string | string[]>; body: string } {
  if (!raw.startsWith("---")) return { meta: {}, body: raw };
  const end = raw.indexOf("\n---", 3);
  if (end < 0) return { meta: {}, body: raw };
  const head = raw.slice(3, end).trim();
  const body = raw.slice(end + 4).replace(/^\s*\n/, "");
  const meta: Record<string, string | string[]> = {};
  let curKey = "";
  for (const line of head.split(/\r?\n/)) {
    if (/^\s*-\s+/.test(line) && curKey) {
      const arr = (meta[curKey] as string[]) ?? [];
      arr.push(line.replace(/^\s*-\s+/, "").trim());
      meta[curKey] = arr;
      continue;
    }
    const m = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    if (!m) continue;
    curKey = m[1];
    const v = m[2].trim();
    if (!v) meta[curKey] = [];
    else if (v.startsWith("[") && v.endsWith("]"))
      meta[curKey] = v.slice(1, -1).split(",").map((s) => s.trim()).filter(Boolean);
    else meta[curKey] = v;
  }
  return { meta, body };
}

function asStr(v: string | string[] | undefined): string {
  return Array.isArray(v) ? (v[0] ?? "") : (v ?? "");
}
function asList(v: string | string[] | undefined): string[] {
  if (Array.isArray(v)) return v;
  return v ? [v] : [];
}

function splitSections(body: string): Record<string, string> {
  const out: Record<string, string> = {};
  const parts = body.split(/\n##\s+/);
  for (let i = 0; i < parts.length; i++) {
    if (i === 0) continue;
    const idx = parts[i].indexOf("\n");
    const title = (idx < 0 ? parts[i] : parts[i].slice(0, idx)).trim();
    out[title] = (idx < 0 ? "" : parts[i].slice(idx + 1)).trim();
  }
  const first = body.split(/\n##\s+/)[0].trim();
  if (first) out["__intro__"] = first;
  return out;
}

async function walkWiki(dir: string, out: string[]): Promise<string[]> {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (e.isDirectory()) await walkWiki(path.join(dir, e.name), out);
    else if (e.isFile() && e.name.endsWith(".md")) out.push(path.join(dir, e.name));
  }
  return out;
}

export async function loadWiki(dir?: string): Promise<WikiScene[]> {
  const root = dir ?? process.env.TRIAGE_WIKI_DIR ?? path.resolve(process.cwd(), "fixtures/wiki");
  const files = await walkWiki(root, []);
  const out: WikiScene[] = [];
  for (const f of files) {
    const e = { name: path.relative(root, f).replace(/\\/g, "/") };
    const raw = await readFile(f, "utf-8");
    const { meta, body } = parseFrontMatter(raw);
    out.push({
      file: e.name,
      project: asStr(meta.project),
      repo: asStr(meta.repo),
      scene: asStr(meta.scene),
      domain: asStr(meta.domain),
      owner: asStr(meta.owner),
      entry: asStr(meta.entry),
      depends: asList(meta.depends),
      aliases: asList(meta.aliases),
      commit: asStr(meta.commit),
      confidence: Number(asStr(meta.confidence) || 0),
      updated: asStr(meta.updated),
      body,
      sections: splitSections(body),
    });
  }
  return out.sort((a, b) => a.scene.localeCompare(b.scene));
}

// ---------------- BM25（只用于场景路由） ----------------
function tokenize(s: string): string[] {
  const lower = s.toLowerCase();
  const out: string[] = [];
  const ascii = lower.match(/[a-z0-9_.\/-]+/g) ?? [];
  out.push(...ascii);
  const cjk = lower.replace(/[^\u4e00-\u9fff]/g, " ").split(/\s+/).filter(Boolean);
  for (const seg of cjk) {
    if (seg.length === 1) out.push(seg);
    for (let i = 0; i < seg.length - 1; i++) out.push(seg.slice(i, i + 2));
  }
  return out;
}

export function bm25Route(scenes: WikiScene[], query: string, topK = 3) {
  const docs = scenes.map((s) => {
    const text = [s.scene, s.scene, s.project, s.domain, s.aliases.join(" "), s.aliases.join(" "), s.entry].join(" ");
    return tokenize(text);
  });
  const N = docs.length;
  const avgdl = docs.reduce((a, d) => a + d.length, 0) / Math.max(1, N);
  const df = new Map<string, number>();
  for (const d of docs) for (const t of new Set(d)) df.set(t, (df.get(t) ?? 0) + 1);
  const qTokens = [...new Set(tokenize(query))];
  const k1 = 1.2, b = 0.75;
  const scored = docs.map((d, i) => {
    const tf = new Map<string, number>();
    for (const t of d) tf.set(t, (tf.get(t) ?? 0) + 1);
    let score = 0;
    for (const q of qTokens) {
      const f = tf.get(q) ?? 0;
      if (!f) continue;
      const n = df.get(q) ?? 0;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      score += (idf * f * (k1 + 1)) / (f + k1 * (1 - b + (b * d.length) / avgdl));
    }
    return { scene: scenes[i], score: Number(score.toFixed(2)) };
  });
  return scored.sort((a, b) => b.score - a.score).slice(0, topK);
}

// ---------------- 主入口 ----------------
export interface WikiResult {
  ok: boolean;
  code?: string;
  message?: string;
  text: string;
  level?: string;
  scene?: string;
  stale?: boolean;
  wikiCommit?: string;
  repoCommit?: string;
  confidence?: number;
}

export async function wikiLookup(args: WikiLookupArgs, dir?: string, repoDir?: string): Promise<WikiResult> {
  const scenes = await loadWiki(dir);
  if (scenes.length === 0) return { ok: false, code: "WIKI_EMPTY", message: "知识库目录里没有场景文", text: "知识库为空" };

  const level = args.level ?? (args.query && !args.scene ? "route" : args.scene ? "scene" : "summary");
  const defaultRepoRoot = repoDir ?? process.env.TRIAGE_WIKI_REPO ?? path.resolve(process.cwd(), "fixtures/repos/conduit");

  if (level === "route" || (!args.scene && args.query)) {
    if (!args.query) {
      return { ok: false, code: "INVALID_ARGUMENT", message: "route 需要 query", text: "route 需要 query" };
    }
    const hits = bm25Route(scenes, args.query, 3);
    const lines = hits.map((h, i) => {
      return `${i + 1}. ${h.scene.scene}  score=${h.score}  project=${h.scene.project || "-"}  commit=${h.scene.commit}  confidence=${h.scene.confidence}\n   入口：${h.scene.entry}\n   别名：${h.scene.aliases.slice(0, 6).join(" / ")}`;
    });
    return {
      ok: true,
      level: "route",
      text: `[wiki] 场景路由（BM25，query="${args.query}"）\n${lines.join("\n")}\n下一步：wiki_lookup(scene="<场景名>", level="links") 看做链路；level="deps" 看波及面。`,
    };
  }

  if (level === "summary") {
    const byProject = new Map<string, WikiScene[]>();
    for (const s of scenes) byProject.set(s.project || "(未标项目)", [...(byProject.get(s.project || "(未标项目)") ?? []), s]);
    const lines = [...byProject.entries()].map(([d, arr]) => `- ${d}：${arr.map((s) => s.scene).join("、")}`);
    return { ok: true, level: "summary", text: `[wiki] 项目 → 业务场景（共 ${scenes.length} 个场景，${byProject.size} 个项目）\n${lines.join("\n")}\n下一步：选一个场景名，wiki_lookup(scene="<场景名>", level="scene")。` };
  }

  const s = scenes.find((x) => x.scene === args.scene) ?? scenes.find((x) => x.scene.includes(args.scene ?? ""));
  if (!s) {
    const near = scenes.map((x) => x.scene).join(" / ");
    return { ok: false, code: "SCENE_NOT_FOUND", message: `知识库没有这个场景；现有：${near}`, text: `SCENE_NOT_FOUND：知识库没有「${args.scene}」。现有场景：${near}` };
  }

  // 过期核验：wiki 里的 commit vs 当前仓库 revision
  const repoRoot = repoDir ?? (s.repo ? path.resolve(process.cwd(), s.repo) : defaultRepoRoot);
  let repoCommit: string | undefined;
  try {
    repoCommit = await repoRevision(repoRoot);
  } catch {
    repoCommit = undefined;
  }
  const stale = Boolean(repoCommit && s.commit && repoCommit !== s.commit);
  const head = `[wiki] 场景：${s.scene}（domain=${s.domain}, owner=${s.owner}）\ncommit=${s.commit}${repoCommit ? `  当前仓库=${repoCommit}` : ""}  ${stale ? "STALE：知识可能过期，必须回代码核验" : "commit 一致"}  confidence=${s.confidence}`;

  if (level === "verify") {
    return { ok: true, level, scene: s.scene, stale, wikiCommit: s.commit, repoCommit, confidence: s.confidence, text: `${head}\n结论：${stale ? "过期，回到 code_read 核验" : "未过期"}` };
  }
  if (level === "links") {
    const linksKey = Object.keys(s.sections).find((k) => k.includes("链路")) ?? "入口 → 链路";
    return { ok: true, level, scene: s.scene, stale, wikiCommit: s.commit, repoCommit, confidence: s.confidence, text: `${head}\n## ${linksKey}\n${s.sections[linksKey] ?? "(无)"}` };
  }
  if (level === "deps") {
    const depsKey = Object.keys(s.sections).find((k) => k.includes("依赖")) ?? "依赖与波及面";
    const depList = s.depends.length ? s.depends.join(", ") : "(无)";
    return { ok: true, level, scene: s.scene, stale, wikiCommit: s.commit, repoCommit, confidence: s.confidence, text: `${head}\n依赖文件：${depList}\n## ${depsKey}\n${s.sections[depsKey] ?? "(无)"}` };
  }

  // level=scene：完整正文
  return {
    ok: true, level: "scene", scene: s.scene, stale,
    wikiCommit: s.commit, repoCommit, confidence: s.confidence,
    text: `${head}\n\n${s.body}`,
  };
}

export function createWikiLookupTool(dir?: string, repoDir?: string): AgentTool {
  return {
    name: wikiLookupDefinition.modelName,
    label: "查业务场景",
    description: wikiLookupDefinition.description,
    parameters: WikiLookupInput,
    async execute(_id, args) {
      const r = await wikiLookup(args as WikiLookupArgs, dir, repoDir);
      return { content: [{ type: "text", text: r.text }], details: r };
    },
  };
}
