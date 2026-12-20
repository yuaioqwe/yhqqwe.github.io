// Day 5：审批执行器——领取审批单 → 复核指纹/时效 → 执行 → 标记 consumed
import { claim, consume, deny, failDuringExecution } from "./approval-store.js";
import { ticketCreateHandler, type TicketCreateArgs } from "./tools/ticket-create.js";
import { applyPatchHandler, type ApplyPatchArgs } from "./tools/apply-patch.js";

const id = process.argv[2];
const flags = new Set(process.argv.slice(3));

if (!id || id.startsWith("--")) {
  console.log("用法：node --import tsx src/approve.ts <审批单号> [--deny] [--tamper]");
  process.exit(1);
}

if (flags.has("--tamper")) {
  // 演示用：模拟"审批之后参数被改"——只改 args，不动 argsHash
  const file = process.env.APPROVAL_STORE ?? "data/approvals.json";
  const { readFileSync, writeFileSync } = await import("node:fs");
  const parsed = JSON.parse(readFileSync(file, "utf-8"));
  const target = parsed.find((a: { id: string }) => a.id === id);
  if (target) {
    target.args.severity = "P0";
    writeFileSync(file, JSON.stringify(parsed, null, 2), "utf-8");
    console.log(`[演示] 已把 ${id} 的参数改成 severity=P0（指纹没跟着改），看能不能拦住\n`);
  }
}

if (flags.has("--deny")) {
  const result = deny(id);
  console.log(result.ok ? `已拒绝 ${id}（不会执行）` : `拒绝失败：${result.code} ${result.message}`);
  process.exit(result.ok ? 0 : 1);
}

// ① 原子领取：pending/approved → executing
const claimed = claim(id);
if (!claimed.ok) {
  console.log(`✗ 无法执行：${claimed.code} — ${claimed.message}`);
  process.exit(1);
}

const approval = claimed.approval;
console.log(`✓ 领取成功：${approval.id}`);
console.log(`  工具   : ${approval.toolName}`);
console.log(`  摘要   : ${approval.summary}`);
console.log(`  指纹   : ${approval.argsHash.slice(0, 16)}…`);
console.log(`  批准人 : ${approval.approvedBy}`);

// ② 执行（写操作只在这里发生一次）
try {
  let result: unknown;
  if (approval.toolName === "ticket.create") {
    result = await ticketCreateHandler(approval.args as TicketCreateArgs);
  } else if (approval.toolName === "patch.apply") {
    // 改代码：在隔离副本里落盘 + 跑测试门禁；主仓不动
    const r = await applyPatchHandler(approval.args as ApplyPatchArgs, { workspaceId: approval.id });
    if (!r.ok) {
      failDuringExecution(approval.id, `${r.code}: ${r.message}`);
      console.log(`\n✗ 执行未交付：${r.code} — ${r.message}`);
      if (r.gate) console.log(r.gate.output);
      console.log(`状态：denied（门禁失败，已知失败；主仓未改动）`);
      process.exit(1);
    }
    result = r;
  } else {
    throw new Error(`没有为 ${approval.toolName} 注册执行器`);
  }

  // ③ 标记已消费（状态机走到终点）
  consume(id, result);
  console.log("\n═════ 执行结果 ═════");
  console.log(JSON.stringify(result, null, 2));
  console.log("\n状态：consumed（同一张单不能执行第二次）");
} catch (error) {
  console.log(`\n执行失败：${(error as Error).message}`);
  console.log("状态保持 executing——需要人工核对，写操作不自动重放。");
  process.exit(1);
}
