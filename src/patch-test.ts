// Day 8 验收：patch 解析/套用 + 隔离副本 + 测试门禁（不调模型，确定性）
import { readFile } from "node:fs/promises";
import path from "node:path";

import { applyHunks, parsePatch, PatchError, summarizeChange } from "./patch.js";
import { applyPatchInWorkspace, createWorkspace, resolveInside, runGate } from "./workspace.js";
import { applyPatchHandler } from "./tools/apply-patch.js";
import { repoRevision } from "./tools/code-search.js";
import { assertSandboxedCommand, scrubEnv } from "./sandbox.js";

let pass = 0, fail = 0;
function ok(name: string, cond: boolean, extra = "") {
  if (cond) { pass++; console.log(`✅ ${name}${extra ? " — " + extra : ""}`); }
  else { fail++; console.log(`❌ ${name}${extra ? " — " + extra : ""}`); }
}
function throwsCode(fn: () => unknown, code: string): boolean {
  try { fn(); return false; } catch (e) { return (e as PatchError).code === code; }
}

const GOOD = `*** Begin Patch
*** Update File: src/auth/session-policy.ts
@@
 export function isSessionExpired(session: ExpiringSession, now: Date): boolean {
-  const expiresOn = session.expiresAt.slice(0, 10);
-  const currentDay = now.toISOString().slice(0, 10);
-  return expiresOn < currentDay;
+  return Date.parse(session.expiresAt) <= now.getTime();
 }
*** End Patch`;

// ① 解析与格式校验
ok("合法 patch 解析出 1 个 Update File / 1 个 hunk", (() => {
  const ops = parsePatch(GOOD);
  return ops.length === 1 && ops[0].path === "src/auth/session-policy.ts" && ops[0].hunks.length === 1;
})());
ok("缺 Begin 标记 → INVALID_PATCH", throwsCode(() => parsePatch("*** Update File: a\n-x\n+y\n*** End Patch"), "INVALID_PATCH"));
ok("不支持的操作 → UNSUPPORTED_PATCH", throwsCode(() => parsePatch("*** Begin Patch\n*** Delete File: a\n*** End Patch"), "UNSUPPORTED_PATCH"));

// ② 套用规则：唯一命中才改
const src = await readFile("fixtures/demo-app/src/auth/session-policy.ts", "utf-8");
{
  const [op] = parsePatch(GOOD);
  const { content } = applyHunks(src, op.hunks);
  const d = summarizeChange(src, content);
  ok("命中并替换成功（-3 / +1）", d.removed.length === 3 && d.added.length === 1, `-${d.removed.length} +${d.added.length}`);
  ok("替换后的逻辑是时间戳比较", content.includes("Date.parse(session.expiresAt) <= now.getTime()"));
}
{
  const dup = { oldLines: ["}"], newLines: ["}"] };
  ok("同一段命中多处 → AMBIGUOUS_HUNK", throwsCode(() => applyHunks(src, [dup]), "AMBIGUOUS_HUNK"));
  ok("原文不存在 → HUNK_NOT_FOUND", throwsCode(() => applyHunks(src, [{ oldLines: ["不存在的行"], newLines: ["x"] }]), "HUNK_NOT_FOUND"));
}

// ③ 路径不能越界
ok("// 路径越界 → PATH_ESCAPE", (() => {
  try { resolveInside(path.resolve("fixtures/demo-app"), "../../etc/passwd"); return false; }
  catch (e) { return /PATH_ESCAPE/.test((e as Error).message); }
})());

// ④ 隔离副本 + 门禁
const wsId = `test-${Date.now()}`;
const ws = await createWorkspace(wsId, "fixtures/demo-app");
{
  const before = await runGate(ws);
  ok("基线（修之前）门禁是失败的", before.ok === false && before.failed > 0, `passed=${before.passed} failed=${before.failed}`);

  const patched = await applyPatchInWorkspace(ws, GOOD);
  ok("在副本里落盘成功，返回 diffHash", patched.ok && patched.diffHash.length === 16, patched.diffHash);

  const after = await runGate(ws);
  ok("修之后门禁通过", after.ok === true && after.failed === 0, `passed=${after.passed} failed=${after.failed}`);
}

// ⑤ 主仓没被动过
const revBefore = await repoRevision("fixtures/demo-app");
ok("主仓 revision 与基线一致（agent 只改副本）", revBefore === ws.baseline, `${revBefore} == ${ws.baseline}`);

// ⑥ 门禁挡住了"改错"的 patch
{
  const badId = `test-bad-${Date.now()}`;
  const badPatch = GOOD.replace("Date.parse(session.expiresAt) <= now.getTime()", "false");
  const r = await applyPatchHandler({ patch: badPatch }, { workspaceId: badId });
  ok("改错的 patch 被门禁拦住（GATE_FAILED，不交付）", r.ok === false && r.code === "GATE_FAILED", r.code ?? "");
}

// ⑦ 沙箱：命令白名单 + 凭据环境变量不进沙箱
{
  let denied = false;
  try { assertSandboxedCommand("cmd.exe", ["/c", "dir"]); } catch (e) { denied = /SANDBOX_DENIED/.test((e as Error).message); }
  ok("沙箱拒绝非白名单命令（cmd.exe）", denied);

  let denied2 = false;
  try { assertSandboxedCommand(process.execPath, ["-e", "x", "&&", "whoami"]); } catch (e) { denied2 = /SANDBOX_DENIED/.test((e as Error).message); }
  ok("沙箱拒绝带 shell 元字符的参数", denied2);

  const env = scrubEnv({ PATH: "x", DEEPSEEK_API_KEY: "sk-1", GATEWAY_API_KEY: "k", TRIAGE_TOKEN: "t", HOME: "h" });
  ok("凭据环境变量被清掉（KEY/TOKEN/SECRET）", !("DEEPSEEK_API_KEY" in env) && !("GATEWAY_API_KEY" in env) && !("TRIAGE_TOKEN" in env) && env.PATH === "x");
}

console.log(`\n结果：${pass}/${pass + fail} 通过`);
process.exit(fail === 0 ? 0 : 1);
