// Day 8 端到端演示：改代码的写操作 = 审批 → 隔离副本落盘 → 测试门禁 → 不出主仓
import { readFile } from "node:fs/promises";

import { claim, consume, createApproval, getApproval } from "./approval-store.js";
import { applyPatchHandler } from "./tools/apply-patch.js";
import { repoRevision } from "./tools/code-search.js";

const PATCH = `*** Begin Patch
*** Update File: src/auth/session-policy.ts
@@
 export function isSessionExpired(session: ExpiringSession, now: Date): boolean {
-  const expiresOn = session.expiresAt.slice(0, 10);
-  const currentDay = now.toISOString().slice(0, 10);
-  return expiresOn < currentDay;
+  return Date.parse(session.expiresAt) <= now.getTime();
 }
*** End Patch`;

const repo = "fixtures/demo-app";
const revBefore = await repoRevision(repo);
console.log(`主仓 revision（改之前）：${revBefore}`);

// ① 模型提出改代码 → 写操作被闸 1 拦下，建审批单（不是直接落盘）
const approval = createApproval({
  traceId: `day8-${Date.now()}`,
  toolName: "patch.apply",
  args: { patch: PATCH, summary: "把会话过期判断从按天比较改成按时间戳比较" },
  summary: "改代码 src/auth/session-policy.ts（-3 行 / +1 行）：会话过期判断从按天改成按时间戳",
  risk: "write",
  reason: "代码修改属于写操作，必须人工确认",
});
console.log(`\n① 已建审批单 ${approval.id}（status=${approval.status}）`);
console.log(`   指纹 ${approval.argsHash.slice(0, 16)}…  ← 绑住 patch 内容，改一个字就对不上`);

// ② 人批准 → claim 原子领取 → 在隔离副本里落盘 + 跑测试门禁
const claimed = claim(approval.id, "demo-sre");
if (!claimed.ok) {
  console.log(`✗ 领取失败：${claimed.code}`);
  process.exit(1);
}
const r = await applyPatchHandler(approval.args as { patch: string }, { workspaceId: approval.id });

if (!r.ok) {
  console.log(`\n✗ 未交付：${r.code} — ${r.message}`);
  if (r.gate) console.log(r.gate.output);
  process.exit(1);
}

consume(approval.id, {
  workspace: r.workspaceDir,
  baseline: r.baseline,
  diffHash: r.patch?.diffHash,
  files: r.patch?.files,
  gate: r.gate && { passed: r.gate.passed, failed: r.gate.failed, tests: r.gate.testFiles },
  mainRepoUntouched: r.mainRepoUntouched,
});

console.log(`\n② 已执行（${approval.id} → consumed）`);
console.log(`   隔离工作区：${r.workspaceDir}`);
console.log(`   基线 revision：${r.baseline}`);
for (const f of r.patch?.files ?? []) {
  console.log(`\n   ── ${f.path}  (−${f.removed.length} / +${f.added.length})`);
  for (const l of f.removed) console.log(`   - ${l}`);
  for (const l of f.added) console.log(`   + ${l}`);
}
console.log(`\n③ 测试门禁：passed=${r.gate?.passed} failed=${r.gate?.failed}（${r.gate?.testFiles.join(", ")}）`);

// ④ 主仓没被动过
const revAfter = await repoRevision(repo);
console.log(`\n④ 主仓 revision（改之后）：${revAfter}  ${revAfter === revBefore ? "✅ 没变" : "❌ 变了！"}`);

// ⑤ 隔离副本里的文件确实改了
const patched = await readFile(`${r.workspaceDir}/src/auth/session-policy.ts`, "utf-8");
console.log(`   副本里的实现：${patched.split("\n").filter((l) => l.includes("Date.parse"))[0]?.trim()}`);

// ⑥ 再点一次批准：同一张单不能执行第二次
const again = claim(approval.id, "demo-sre");
console.log(`\n⑤ 重复批准：${again.ok ? "居然成功了？" : again.code + " — " + again.message}`);
console.log(`   单据状态：${getApproval(approval.id)?.status}`);
