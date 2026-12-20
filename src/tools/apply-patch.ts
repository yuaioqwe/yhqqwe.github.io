import { mkdirSync as mkReview, writeFileSync as saveReview } from 'node:fs';
import {verifyCopy} from '../verify-copy.js';
// Day 8 写工具：apply_patch（改代码，risk=write）
// 模型只负责给 patch；落盘由 Runtime 在隔离副本里做，并且必须过测试门禁
import { Type, type Static } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";

import { applyPatchInWorkspace, createWorkspace, runGate, type GateOptions, type GateResult, type PatchResult } from "../workspace.js";

export const ApplyPatchInput = Type.Object(
  {
    patch: Type.String({
      description:
        "*** Begin Patch ... *** End Patch 格式；只支持 *** Update File: <仓库内相对路径>，改动行用 - / + / 空格开头，@@ 可作分段",
    }),
    summary: Type.Optional(Type.String({ description: "一句话说明这次改什么（改动摘要）" })),
  },
  { additionalProperties: false },
);
export type ApplyPatchArgs = Static<typeof ApplyPatchInput>;

export const applyPatchDefinition = {
  name: "patch.apply",
  version: "1.0.0",
  modelName: "apply_patch",
  description:
    "改代码（写操作）。给一个 *** Begin Patch ... *** End Patch 的 patch，只支持 Update File。仅在明确要求修复时使用。免审批写入当前项目新副本，自动验证并反馈错误，不改主仓。",
  permission: "code:write",
  risk: "write" as const,
  timeoutMs: 60000,
  maxRetries: 0,
  idempotent: false,
  auditFields: ["patch", "summary"] as string[],
};

export interface ApplyPatchResult {
  ok: boolean;
  baselineGate?: { passed: number; failed: number; ok: boolean; kind: string };
  code?: string;
  message: string;
  workspaceDir?: string;
  baseline?: string;
  patch?: PatchResult;
  gate?: GateResult;
  mainRepoUntouched?: boolean;
}

/** 审批通过后由执行器调用：隔离副本 → 套 patch → 跑测试门禁 */
export async function applyPatchHandler(
  args: ApplyPatchArgs,
  opts: { workspaceId: string; sourceRepo?: string; gate?: GateOptions },
): Promise<ApplyPatchResult> {
  const sourceRepo = opts.sourceRepo ?? process.env.TRIAGE_PATCH_REPO ?? "fixtures/demo-app";
  const ws = await createWorkspace(opts.workspaceId, sourceRepo);

  const envArgs = (process.env.TRIAGE_GATE_ARGS ?? "").split(" ").filter(Boolean);
  const gateOpts: GateOptions = opts.gate ?? {
    kind: (process.env.TRIAGE_GATE_KIND as GateOptions["kind"]) || undefined,
    args: envArgs.length ? envArgs : undefined,
  };

  // 基线：改之前先跑一遍，记下「原本过几条、挂几条」（SWE-bench 的 PASS_TO_PASS 思路）
  const baselineGate = await runGate(ws, gateOpts);

  let patched: PatchResult;
  try {
    patched = await applyPatchInWorkspace(ws, args.patch);
  } catch (e) {
    return { ok: false, code: "PATCH_REJECTED", message: (e as Error).message, workspaceDir: ws.dir, baseline: ws.baseline };
  }

  const gate = await runGate(ws, gateOpts);
  const regression = baselineGate.passed > gate.passed;   // 原本过的现在挂了 = 回归
  if (!gate.ok || regression) {
    return {
      ok: false,
      code: regression && gate.ok ? "GATE_REGRESSION" : "GATE_FAILED",
      message: `测试门禁未通过（baseline passed=${baselineGate.passed} → after passed=${gate.passed}, failed=${gate.failed}）：不交付`,
      workspaceDir: ws.dir,
      baseline: ws.baseline,
      patch: patched,
      gate,
    };
  }

  // 主仓不该被动过：重新算一次 revision，和基线比
  const { repoRevision } = await import("./code-search.js");
  const after = await repoRevision(sourceRepo);
  return {
    ok: true,
    message: "已在隔离副本落盘并通过测试门禁（未合入主仓）",
    workspaceDir: ws.dir,
    baseline: ws.baseline,
    baselineGate: { passed: baselineGate.passed, failed: baselineGate.failed, ok: baselineGate.ok, kind: baselineGate.kind },
    patch: patched,
    gate,
    mainRepoUntouched: after === ws.baseline,
  };
}

import { randomUUID } from 'node:crypto';
import { cp, mkdir, readFile, writeFile, lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { parsePatch, applyHunks, summarizeChange } from '../patch.js';
export function createApplyPatchTool(opts: { workspaceId?: string; root?: string } = {}): AgentTool {
  let attempts=0;
  return { name: applyPatchDefinition.modelName, label:'生成代码副本', description:applyPatchDefinition.description, parameters:ApplyPatchInput,
    async execute(_id,args) {
      if (!opts.root) throw new Error('PROJECT_REQUIRED');
      if(++attempts>3) throw new Error('PATCH_LIMIT: 已达到三次修改上限，停止并说明失败原因');
      const root = await realpath(opts.root);
      const ops = parsePatch((args as ApplyPatchArgs).patch);
      if (!ops.length) throw new Error('EMPTY_PATCH');
      const dir = path.resolve(process.env.TRIAGE_DATA_DIR ?? 'data','workspaces','fix-'+randomUUID());
      const edits: Array<{file:string; before:string; after:string}> = [];
      for (const op of ops) {
        const file = op.path;
        if (/(^|\/)(tests?|test_[^/]+|[^/]+_test|conftest|[^/]+Test)(\/|\.|$)/i.test(file)) throw new Error('TEST_FILES_READ_ONLY');
        if (typeof file !== 'string' || !/^[\w/-][\w./-]*\.(py|java|ts|js|html|css|tsx|jsx)$/i.test(file) || file.split('/').some(v=>!v || v.startsWith('.') || v.endsWith('.'))) throw new Error('INVALID_SOURCE_PATH');
        let src = root;
        for(const part of file.split('/')) { src=path.join(src,part); if((await lstat(src)).isSymbolicLink()) throw new Error('PATH_ESCAPE'); }
        if(!(await lstat(src)).isFile() || edits.some(e=>e.file.toLowerCase()===file.toLowerCase())) throw new Error('INVALID_SOURCE');
        const before = await readFile(src,'utf8');
        const after = applyHunks(before,op.hunks).content;
        if(before===after) throw new Error('EMPTY_PATCH');
        edits.push({file,before,after});
      }
      await mkdir(path.dirname(dir),{recursive:true}); await mkdir(dir);
      await cp(root,dir,{recursive:true,force:false,errorOnExist:true,filter:async src=>!(await lstat(src)).isSymbolicLink() && !/^(?:\.git|\.env.*|node_modules|\.venv|target|__pycache__|.*\.(?:sqlite3?|db))$/i.test(path.basename(src))});
      for(const e of edits) {
        const dest=path.join(dir,e.file);
        if(await readFile(dest,'utf8')!==e.before) throw new Error('SOURCE_CHANGED');
        await writeFile(dest,e.after,'utf8');
      }
      const verification=await verifyCopy(dir,edits.map(e=>e.file));
      try {
        const folder=path.resolve(dir,'../../review-pairs');
        mkReview(folder,{recursive:true});
        const snapshots=edits.filter(e=>e.before.length+e.after.length<=360000).map(e=>({file:e.file,before:e.before,after:e.after}));
        saveReview(path.join(folder,path.basename(dir)+'.json'),JSON.stringify(snapshots),{flag:'wx',mode:0o600});
      } catch {console.warn('Review snapshot unavailable');}
      const details={dir,verification,attempt:attempts,changes:edits.map(e=>({file:e.file,diff:summarizeChange(e.before,e.after)})),tested:verification.status.startsWith("TESTS_")};
      return {content:[{type:'text',text:'副本未合并。仅 TESTS_PASSED 表示项目测试通过；代码失败根据错误基于原仓重提完整修正补丁，最多三次。缺少环境停止。结果：'+JSON.stringify(details).slice(0,3500)}],details};
    }
  };
}
