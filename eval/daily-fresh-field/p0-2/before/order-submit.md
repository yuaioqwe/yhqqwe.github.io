---
scene: 下单与订单落库
project: daily-fresh（生鲜购物网站 · Django）
domain: 交易
owner: 交易组
entry: /order/ · /order/push/
depends:
  - apps/df_order/views.py
  - apps/df_order/models.py
  - apps/df_cart/views.py
aliases: [下单, 订单, 提交订单, order_handle, 事务, OrderInfo, OrderDetailInfo, 运费, 支付]
repo: fixtures/repos/daily-fresh
commit: a6ca2fa0dece
confidence: 0.88
updated: 2026-12-15
---

## 一句话
`order` 只做展示（算总价 + 运费），真正的落库在 `order_handle`：生成大订单号 → 写 `OrderInfo` + 多条 `OrderDetailInfo` → 删购物车行 → 全部包在一个事务里。

## 业务背景
生鲜下单是一次“多表写入”：主单 + 明细 + 清购物车。任何一步失败都必须整体回滚，否则会出现“有单没明细”或“扣了车没建单”。

## 入口 → 链路
1. `/order/` → `apps/df_order/views.py:15 order()`：读购物车算 `total_price`（`:24`），加运费得 `total_trans_price`（`:28`），只渲染页面
2. `/order/push/` → `views.py:54 order_handle()`：
   - 生成订单号 `oid`（依赖时间戳 + 用户），写 `OrderInfo`（`models.py:6`）
   - 遍历购物车行，写 `OrderDetailInfo`（`models.py:25`）
   - 删除该用户的购物车行
3. 支付：`views.py:94 pay()`（占位实现，真实支付未接）

## 规则与配置
- `order_handle` 上有 `@transaction.atomic()`（`views.py:53`），内部又手写 `savepoint` / `savepoint_commit`（`:55`、`:85`）
- 总价 `ototal` 直接取前端 POST 的 `total`（`:65`）—— **这是价格篡改风险点**

## 依赖与波及面
- 依赖 `df_cart`（读、删）、`df_goods.GoodsInfo`（单价）、`df_user.UserInfo`（下单人）
- 订单状态只有 `oIsPay`（布尔），没有“已发货/已取消”

## 已知坑
- `@transaction.atomic` 与手写 `savepoint_commit` 混用：外层事务里手动提交保存点，一旦后续抛错，已 commit 的保存点也不会回滚
- 订单总价取自前端，应该在服务端用明细重新求和
- `oid` 用时间戳生成，高并发下可能撞号
