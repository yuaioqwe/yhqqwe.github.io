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
commit: ebcf8a140c2c
confidence: 0.88
updated: 2026-12-17
---

## 一句话
订单应付金额 = Σ（明细单价 × 数量）+ 每单固定运费 10 元。展示、落库应同价；订单金额不是支付流水。

## 业务背景
确认页负责报价，提交时创建主单和明细、扣库存并清除对应购物车行。运费按订单计一次，不按商品或数量分摊。该口径来自当前实现和样本，不代表其他商城或历史版本。

## 入口 → 链路
1. `/order/` → `apps/df_order/views.py:15 order()`：按购物车行汇总，`trans_cost = 10`，展示 `total_trans_price`。
2. `/order/push/` → `apps/df_order/views.py:54 order_handle()`：当前 `:65` 直接采用提交的 `total` 写 `ototal`，没有独立重算。展示规则不是落库保证。
3. 同函数写主单、逐行写明细并处理库存与购物车。`:53–89` 有外层事务和保存点；库存不足及异常有回滚路径。
4. `apps/df_order/urls.py` 核对路由；`views.py:94 pay()` 仅占位。页面点击行为还要查模板和实际请求。

## 规则与配置
业务约束：同一批商品在同一价格口径下，确认页与主单金额应一致，含一次运费。历史对账按明细成交单价，不用商品现价；保留金额精度。
只读样本：随仓 SQLite 的 6 单、7 条明细，每单差额均为 10 元。如商品合计 26 元，应付 36 元。无明细要单列，不把缺失当零。

## 依赖与波及面
`apps/df_order/models.py`：`df_order_orderinfo.oid` 关联 `df_order_orderdetailinfo.order_id`，按订单聚合 `price × count` 后再与 `ototal` 对比。支付状态与实收凭证分开核对。
变更核验：单行、多行、多件均只计一次运费；核对展示与落库、明细合计、库存不足时的主单、明细、库存和购物车状态。

## 已知坑
保存点与外层事务同时存在不等于回滚失败。金额来源存在风险，也不能证明已少付；需按单号核对事发记录和流水。
