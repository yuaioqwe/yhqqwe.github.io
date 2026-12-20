// wiki.lookup 验收：路由（BM25）→ 分层取 → 过期核验（按场景自己的仓库）
import { bm25Route, loadWiki, wikiLookup } from "./tools/wiki-lookup.js";

let pass = 0, fail = 0;
function ok(name: string, cond: boolean, extra = "") {
  if (cond) { pass++; console.log(`✅ ${name}${extra ? " — " + extra : ""}`); }
  else { fail++; console.log(`❌ ${name}${extra ? " — " + extra : ""}`); }
}

const scenes = await loadWiki();
ok("知识库：5 个项目 11 个场景", scenes.length === 11, `${scenes.length} 个场景 / ${new Set(scenes.map((s) => s.project)).size} 个项目`);
ok("front-matter 字段齐全（含 repo）", scenes.every((s) => s.scene && s.domain && s.entry && s.commit && s.confidence > 0 && s.aliases.length > 0 && s.repo));

// ① 场景路由：用"业务现象/黑话"去问，不带场景名原文
const routes: Array<[string, string]> = [
  ["用户说登录后被踢下线了，是不是令牌过期", "登录与访问令牌"],
  ["购物车里同一个商品加购两次出现了两行", "购物车加购与改数量"],
  ["下单后只生成了订单没有明细，事务好像没回滚", "下单与订单落库"],
  ["结算选完配送方式，下一步填地址时报错", "购物车与结算流程"],
  ["外卖下单以后页面显示感谢，但订单没生成，运费也不对", "下单流程（maek_order）"],
  ["外卖购物车已经把菜下单了还在显示，数量减到 0 没删行", "购物车加减与删除"],
  ["新蜂商城下单库存扣了但订单没生成，库存超卖", "下单与库存扣减（saveOrder）"],
  ["新蜂商城 paySuccess 支付回调重复到达，取消订单没回补库存", "支付回调与取消订单"],
];
for (const [q, want] of routes) {
  const top = bm25Route(scenes, q, 1)[0];
  ok(`route: 「${q.slice(0, 14)}…」→ ${want}`, top?.scene.scene === want, `top1=${top?.scene.scene} score=${top?.score}`);
}

// ② 渐进披露：summary 比 scene 短；links 只给链路；deps 只给依赖
const sum = await wikiLookup({ level: "summary" });
const links = await wikiLookup({ scene: "购物车与结算流程", level: "links" });
const deps = await wikiLookup({ scene: "购物车与结算流程", level: "deps" });
const full = await wikiLookup({ scene: "购物车与结算流程", level: "scene" });
ok("summary 按项目分组", ["EBookStore", "daily-fresh", "Django-Food-App", "newbee-mall"].every((x) => sum.text.includes(x)));
ok("links 含入口链路、不含规则段", links.text.includes("checkout/views.py") && !links.text.includes("## 规则与配置"));
ok("deps 含依赖文件列表", deps.text.includes("basket/basket.py"));
ok("渐进披露：summary < links < scene", sum.text.length < links.text.length && links.text.length < full.text.length,
  `${sum.text.length} < ${links.text.length} < ${full.text.length}`);

// ③ 过期核验：按场景自己声明的 repo 算 revision
const v = await wikiLookup({ scene: "登录与访问令牌", level: "verify" });
ok("verify(conduit): commit 与仓库一致 → stale=false", v.ok && v.stale === false, `wiki=${v.wikiCommit} repo=${v.repoCommit}`);
const v2 = await wikiLookup({ scene: "购物车与结算流程", level: "verify" });
ok("verify(ebookstore): commit 与仓库一致 → stale=false", v2.ok && v2.stale === false, `wiki=${v2.wikiCommit} repo=${v2.repoCommit}`);
const v3 = await wikiLookup({ scene: "购物车与结算流程", level: "verify" }, undefined, "fixtures/repos/daily-fresh");
ok("verify: 指到别的仓库 → 立即判 stale", v3.ok && v3.stale === true, `repo=${v3.repoCommit}`);

// ④ 不存在场景 → 明确报错，不编
const nf = await wikiLookup({ scene: "支付退款" });
ok("不存在场景 → SCENE_NOT_FOUND", !nf.ok && nf.code === "SCENE_NOT_FOUND");

console.log(`\n结果：${pass}/${pass + fail} 通过`);
process.exit(fail === 0 ? 0 : 1);
