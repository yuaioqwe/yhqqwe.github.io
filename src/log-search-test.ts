// Day 2 验收：直接调 handler（不过模型），对着数据核数字
import { logSearch, type LogSearchArgs } from "./tools/log-search.js";

// 手动单条查询，两种写法都行：
//   node --import tsx src/log-search-test.ts code=PAY_DUPLICATE
//   node --import tsx src/log-search-test.ts from=14:00,to=14:30,code=SESSION_EXPIRED
//   node --import tsx src/log-search-test.ts "{\"code\":\"PAY_DUPLICATE\"}"
const rawArgs = process.argv[2];
if (rawArgs && rawArgs.trim()) {
  let args: LogSearchArgs;
  if (rawArgs.trim().startsWith("{")) {
    args = JSON.parse(rawArgs) as LogSearchArgs;
  } else {
    const obj: Record<string, unknown> = {};
    for (const part of rawArgs.split(",")) {
      const eq = part.indexOf("=");
      if (eq < 0) continue;
      const key = part.slice(0, eq).trim();
      const val = part.slice(eq + 1).trim();
      obj[key] = /^\d+$/.test(val) ? Number(val) : val;
    }
    args = obj as LogSearchArgs;
  }
  const r = await logSearch(args);
  console.log(r.ok ? r.summary : `❌ ${r.code}: ${r.message}`);
  process.exit(r.ok ? 0 : 1);
}


type Case = {
  name: string;
  args: LogSearchArgs;
  check: (r: Awaited<ReturnType<typeof logSearch>>) => string | null; // null = 通过
};

const cases: Case[] = [
  {
    name: "① 时间窗 14:00–14:30 + code=SESSION_EXPIRED",
    args: { from: "14:00", to: "14:30", code: "SESSION_EXPIRED" },
    check: (r) => (r.ok && r.total === 37 ? null : `期望 37，实际 ${r.ok ? r.total : r.code}`),
  },
  {
    name: "② trace_id 拉全链路",
    args: { trace_id: "tr-8f2a51c09d31" },
    check: (r) => {
      if (!r.ok) return `失败 ${r.code}`;
      if (r.total !== 5) return `期望 5 条，实际 ${r.total}`;
      const codes = r.hits.map((h) => h.code).join(" → ");
      return codes === "LOGIN_OK → SESSION_ISSUED → SESSION_REFRESH_OK → SESSION_EXPIRED → FORCE_LOGOUT"
        ? null
        : `顺序不对：${codes}`;
    },
  },
  {
    name: "③ 关键词 session（只给 service，不收窄 code）",
    args: { service: "auth-api", keyword: "session" },
    check: (r) => (r.ok && r.total > 37 ? null : `期望多于 37（含正常续期），实际 ${r.ok ? r.total : r.code}`),
  },
  {
    name: "④ 不给任何收窄条件 → 必须拒绝",
    args: { keyword: "session" },
    check: (r) => (r.ok === false && r.code === "INVALID_ARGUMENT" ? null : "应该拒绝，却执行了"),
  },
  {
    name: "⑤ 时间窗超过 60 分钟 → 必须拒绝",
    args: { from: "13:30", to: "15:10", code: "SESSION_EXPIRED" },
    check: (r) => (r.ok === false && r.code === "INVALID_ARGUMENT" ? null : "应该拒绝，却执行了"),
  },
  {
    name: "⑥ 手机号必须打码",
    args: { code: "TICKET_CONTACT" },
    check: (r) => {
      if (!r.ok) return `失败 ${r.code}`;
      if (r.total !== 5) return `期望 5 条，实际 ${r.total}`;
      const leaked = r.hits.filter((h) => /1[3-9]\d{9}/.test(h.message));
      if (leaked.length) return `有 ${leaked.length} 条手机号没打码：${leaked[0].message}`;
      return /phone=\d{3}\*{4}\d{4}/.test(r.hits[0].message) ? null : `打码格式不对：${r.hits[0].message}`;
    },
  },
  {
    name: "⑦ limit 截断（37 条只回 5）",
    args: { code: "SESSION_EXPIRED", limit: 5 },
    check: (r) =>
      r.ok && r.total === 37 && r.returned === 5 && r.truncated ? null : `实际 total=${r.ok ? r.total : r.code}`,
  },
];

let pass = 0;
for (const c of cases) {
  const r = await logSearch(c.args);
  let fail: string | null;
  try {
    fail = c.check(r);
  } catch (e) {
    fail = e instanceof Error ? e.message : String(e);
  }
  if (fail) {
    console.log(`❌ ${c.name}\n   ${fail}`);
  } else {
    pass += 1;
    console.log(`✅ ${c.name}`);
  }
}

console.log(`\n结果：${pass}/${cases.length} 通过\n`);

// 打印第一条的真实输出，方便肉眼核对
const demo = await logSearch({ from: "14:00", to: "14:30", code: "SESSION_EXPIRED", limit: 5 });
console.log("=== 示例输出（前 5 条） ===");
if (demo.ok) {
  console.log(`total=${demo.total} returned=${demo.returned} truncated=${demo.truncated}`);
  console.log(`time_range=${JSON.stringify(demo.time_range)}`);
  console.log(`by_code=${JSON.stringify(demo.by_code)}`);
  console.log(demo.summary);
} else {
  console.log(demo);
}

process.exit(pass === cases.length ? 0 : 1);
