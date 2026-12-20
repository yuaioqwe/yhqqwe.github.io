## P0-2｜把业务规则和当前实现分开写

**问题**：旧知识写了展示页加运费，却没有明确每单计一次；购物车的顺序合并也容易被理解成任何情况下都不会重复。

**怎么改**：保留原场景和检索方式，补充计价口径、字段关系、异常证据和变更验证点。区分应付与实收、业务要求与实际写入、顺序逻辑与并发保证。按当前代码重新核对版本 `ebcf8a140c2c`，旧文档留在 `eval/daily-fresh-field/p0-2/before/`。

**验证**：只读核对 6 单与 4 行购物车，现有 Wiki 回归和两篇场景的版本、链路、正文读取通过。仅证明知识可取；对模型决策的影响留到 P0-3 对照。

```
✅ 知识库：5 个项目 11 个场景 — 11 个场景 / 5 个项目
✅ front-matter 字段齐全（含 repo）
✅ route: 「用户说登录后被踢下线了，是不…」→ 登录与访问令牌 — top1=登录与访问令牌 score=15.66
✅ route: 「购物车里同一个商品加购两次出…」→ 购物车加购与改数量 — top1=购物车加购与改数量 score=8.16
✅ route: 「下单后只生成了订单没有明细，…」→ 下单与订单落库 — top1=下单与订单落库 score=6.48
✅ route: 「结算选完配送方式，下一步填地…」→ 购物车与结算流程 — top1=购物车与结算流程 score=13.98
✅ route: 「外卖下单以后页面显示感谢，但…」→ 下单流程（maek_order） — top1=下单流程（maek_order） score=8.27
✅ route: 「外卖购物车已经把菜下单了还在…」→ 购物车加减与删除 — top1=购物车加减与删除 score=6.65
✅ route: 「新蜂商城下单库存扣了但订单没…」→ 下单与库存扣减（saveOrder） — top1=下单与库存扣减（saveOrder） score=14.68
✅ route: 「新蜂商城 paySucces…」→ 支付回调与取消订单 — top1=支付回调与取消订单 score=23.39
✅ summary 按项目分组
✅ links 含入口链路、不含规则段
✅ deps 含依赖文件列表
✅ 渐进披露：summary < links < scene — 365 < 695 < 1282
✅ verify(conduit): commit 与仓库一致 → stale=false — wiki=6189915c0219 repo=6189915c0219
✅ verify(ebookstore): commit 与仓库一致 → stale=false — wiki=d313560d9b3b repo=d313560d9b3b
✅ verify: 指到别的仓库 → 立即判 stale — repo=ebcf8a140c2c
✅ 不存在场景 → SCENE_NOT_FOUND

结果：18/18 通过
下单与订单落库 verify 113 [wiki] 场景：下单与订单落库（domain=交易, owner=交易组）
commit=ebcf8a140c2c  当前仓库=ebcf8a140c
下单与订单落库 links 471 [wiki] 场景：下单与订单落库（domain=交易, owner=交易组）
commit=ebcf8a140c2c  当前仓库=ebcf8a140c
下单与订单落库 scene 1061 [wiki] 场景：下单与订单落库（domain=交易, owner=交易组）
commit=ebcf8a140c2c  当前仓库=ebcf8a140c
购物车加购与改数量 verify 114 [wiki] 场景：购物车加购与改数量（domain=交易, owner=交易组）
commit=ebcf8a140c2c  当前仓库=ebcf8a14
购物车加购与改数量 links 333 [wiki] 场景：购物车加购与改数量（domain=交易, owner=交易组）
commit=ebcf8a140c2c  当前仓库=ebcf8a14
购物车加购与改数量 scene 797 [wiki] 场景：购物车加购与改数量（domain=交易, owner=交易组）
commit=ebcf8a140c2c  当前仓库=ebcf8a14

```
