// Day 8 · 真实 GitHub 仓库上的"改代码"演示：
//   仓库 = psf/requests（eval/repos/requests-buggy，注入了 3 个 bug）
//   测试 = 仓库自带的 pytest（不是我写的测试）
//   流程 = 审批 → 隔离副本 → apply_patch → pytest 门禁 → 主仓不动
import { readFile } from "node:fs/promises";

import { claim, consume, createApproval } from "./approval-store.js";
import { applyPatchHandler } from "./tools/apply-patch.js";
import { repoRevision } from "./tools/code-search.js";

const REPO = "eval/repos/requests-buggy";
const PATCH = `*** Begin Patch
*** Update File: src/requests/utils.py
@@
-            if c not in UNRESERVED_SET:
+            if c in UNRESERVED_SET:
@@
-        link: dict[str, str] = {"url": url}
+        link: dict[str, str] = {"url": url.strip("<> '\\"")}
*** Update File: src/requests/auth.py
@@
     authstr = "Basic " + to_native_string(
-        b":".join((username, password))
+        b64encode(b":".join((username, password))).strip()
     )
*** End Patch`;

const python = process.env.TRIAGE_PYTHON ?? "D:\\001-conda\\envs\\assist_gen\\python.exe";
const revBefore = await repoRevision(REPO);
console.log(`仓库：psf/requests（注入 3 个 bug）  revision=${revBefore}`);
console.log(`门禁：pytest -k "unquote_unreserved or parse_header_links or basic_auth_str"（仓库自带测试）\n`);

// ① 模型给 patch → 写操作被闸拦下 → 建审批单
const approval = createApproval({
  traceId: `day8-gh-${Date.now()}`,
  toolName: "patch.apply",
  args: { patch: PATCH, summary: "修复注入的 3 个 bug：unquote_unreserved 取反 / parse_header_links 未去尖括号 / _basic_auth_str 少了 b64encode" },
  summary: "改代码：src/requests/utils.py + src/requests/auth.py（修复 3 处注入 bug）",
  risk: "write",
  reason: "代码修改属于写操作，必须人工确认",
});
console.log(`① 审批单 ${approval.id}  status=${approval.status}  指纹 ${approval.argsHash.slice(0, 16)}…`);

// ② 批准 → 领取 → 隔离副本 + 沙箱里跑 pytest
const claimed = claim(approval.id, "demo-sre");
if (!claimed.ok) { console.log(`✗ 领取失败 ${claimed.code} ${claimed.message}`); process.exit(1); }

const r = await applyPatchHandler(
  approval.args as { patch: string },
  {
    workspaceId: approval.id,
    sourceRepo: REPO,
    gate: { kind: "pytest", python, args: ["-k", "unquote_unreserved or parse_header_links or basic_auth_str"] },
  },
);

if (!r.ok) {
  console.log(`\n✗ 未交付：${r.code} — ${r.message}`);
  console.log(r.gate?.output);
  process.exit(1);
}
consume(approval.id, { workspace: r.workspaceDir, diffHash: r.patch?.diffHash, gate: r.gate, baseline: r.baseline });

console.log(`② 已执行 → consumed`);
console.log(`   隔离副本：${r.workspaceDir}`);
for (const f of r.patch?.files ?? []) console.log(`   ${f.path}  (−${f.removed.length} / +${f.added.length})`);
console.log(`   沙箱：${r.gate?.sandbox?.command}  cwd=${r.gate?.sandbox?.cwd}`);
console.log(`\n③ 门禁结果：passed=${r.gate?.passed} failed=${r.gate?.failed}`);
console.log(r.gate?.output.split("\n").slice(-3).join("\n"));

// ④ 主仓没动 + 副本里的确实改了
const revAfter = await repoRevision(REPO);
console.log(`\n④ 主仓 revision：${revAfter} ${revAfter === revBefore ? "✅ 没变" : "❌ 变了"}`);
const fixed = await readFile(`${r.workspaceDir}/src/requests/utils.py`, "utf-8");
console.log(`   副本里 utils.py 已修：${fixed.includes("if c in UNRESERVED_SET:")}`);
