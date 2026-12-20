// Day 8：最小改代码能力 —— patch 解析与套用（对标 codex 的 ApplyPatch 格式）
// 只支持 Update File；严格校验：必须有 Begin/End 标记，hunk 必须在文件里唯一命中
export interface Hunk {
  oldLines: string[];
  newLines: string[];
}

export interface PatchOp {
  path: string;
  hunks: Hunk[];
}

export class PatchError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export function parsePatch(text: string): PatchOp[] {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  while (lines.length && lines[lines.length - 1] === "") lines.pop();
  if (lines[0]?.trim() !== "*** Begin Patch") {
    throw new PatchError("INVALID_PATCH", "第一行必须是 *** Begin Patch");
  }
  if (lines[lines.length - 1]?.trim() !== "*** End Patch") {
    throw new PatchError("INVALID_PATCH", "最后一行必须是 *** End Patch");
  }

  const ops: PatchOp[] = [];
  let cur: PatchOp | null = null;
  let hunk: Hunk | null = null;

  const flushHunk = () => {
    if (hunk && cur) {
      if (hunk.oldLines.length === 0 && hunk.newLines.length === 0) {
        throw new PatchError("INVALID_PATCH", "空的 hunk");
      }
      cur.hunks.push(hunk);
    }
    hunk = null;
  };
  const flushOp = () => {
    flushHunk();
    if (cur) {
      if (cur.hunks.length === 0) throw new PatchError("INVALID_PATCH", `${cur.path} 没有任何改动`);
      ops.push(cur);
    }
    cur = null;
  };

  for (let i = 1; i < lines.length - 1; i++) {
    const line = lines[i];
    if (line.startsWith("*** Update File: ")) {
      flushOp();
      const p = line.slice("*** Update File: ".length).trim();
      if (!p) throw new PatchError("INVALID_PATCH", "Update File 缺少路径");
      cur = { path: p, hunks: [] };
      continue;
    }
    if (line.startsWith("*** ")) {
      throw new PatchError("UNSUPPORTED_PATCH", `暂不支持的操作：${line.slice(0, 40)}（只支持 Update File）`);
    }
    if (!cur) {
      if (line.trim() === "" || line.startsWith("@@")) continue;
      throw new PatchError("INVALID_PATCH", `改动出现在 Update File 之前：${line.slice(0, 40)}`);
    }
    if (line.startsWith("@@")) {
      flushHunk();
      hunk = { oldLines: [], newLines: [] };
      continue;
    }
    if (!hunk) hunk = { oldLines: [], newLines: [] };
    const c = line[0];
    const body = line.slice(1);
    if (c === " ") {
      hunk.oldLines.push(body);
      hunk.newLines.push(body);
    } else if (c === "-") {
      hunk.oldLines.push(body);
    } else if (c === "+") {
      hunk.newLines.push(body);
    } else if (line === "") {
      // 空行视为上下文空行
      hunk.oldLines.push("");
      hunk.newLines.push("");
    } else {
      throw new PatchError("INVALID_PATCH", `无法识别的行：${line.slice(0, 40)}`);
    }
  }
  flushOp();
  if (ops.length === 0) throw new PatchError("INVALID_PATCH", "patch 里没有 Update File");
  return ops;
}

/** 在内容里找唯一命中的位置；找不到或命中多处都算失败（不猜） */
export function applyHunks(content: string, hunks: Hunk[]): { content: string; changed: number } {
  const trailingNewline = content.endsWith("\n");
  let lines = content.replace(/\r\n/g, "\n").split("\n");
  if (trailingNewline) lines.pop();
  let changed = 0;

  for (const h of hunks) {
    if (h.oldLines.length === 0) throw new PatchError("EMPTY_HUNK", "纯新增 hunk 需要上下文行");
    let hit = -1;
    for (let i = 0; i + h.oldLines.length <= lines.length; i++) {
      let ok = true;
      for (let k = 0; k < h.oldLines.length; k++) {
        if (lines[i + k] !== h.oldLines[k]) { ok = false; break; }
      }
      if (ok) {
        if (hit >= 0) throw new PatchError("AMBIGUOUS_HUNK", "同一段内容在文件里命中多处，请加更多上下文行");
        hit = i;
      }
    }
    if (hit < 0) throw new PatchError("HUNK_NOT_FOUND", `找不到要替换的原文：${h.oldLines[0].trim().slice(0, 50)}`);
    lines = [...lines.slice(0, hit), ...h.newLines, ...lines.slice(hit + h.oldLines.length)];
    changed += h.oldLines.length;
  }
  const out = lines.join("\n") + (trailingNewline ? "\n" : "");
  return { content: out, changed };
}

/** 极简 diff 统计 + 变更行文本（给人看的审批摘要用） */
export function summarizeChange(before: string, after: string): { removed: string[]; added: string[] } {
  const a = before.replace(/\r\n/g, "\n").split("\n");
  const b = after.replace(/\r\n/g, "\n").split("\n");
  const aSet = new Map<string, number>();
  for (const l of a) aSet.set(l, (aSet.get(l) ?? 0) + 1);
  const bSet = new Map<string, number>();
  for (const l of b) bSet.set(l, (bSet.get(l) ?? 0) + 1);
  const removed: string[] = [];
  const added: string[] = [];
  for (const l of a) {
    const n = bSet.get(l) ?? 0;
    if (n === 0) removed.push(l);
    else bSet.set(l, n - 1);
  }
  for (const l of b) {
    const n = aSet.get(l) ?? 0;
    if (n === 0) added.push(l);
    else aSet.set(l, n - 1);
  }
  return { removed: removed.filter((l) => l.trim() !== ""), added: added.filter((l) => l.trim() !== "") };
}
