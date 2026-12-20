---
scene: 购物车加购与改数量
project: daily-fresh（生鲜购物网站 · Django）
domain: 交易
owner: 交易组
entry: /cart/add<gid>_<count>/ · /cart/edit<cart_id>_<count>/ · /cart/delete<cart_id>/
depends:
  - apps/df_cart/views.py
  - apps/df_cart/models.py
  - apps/df_goods/models.py
aliases: [购物车, 加购, 数量, df_cart, cart, CartInfo, 生鲜, 删除商品]
repo: fixtures/repos/daily-fresh
commit: ebcf8a140c2c
confidence: 0.9
updated: 2026-12-17
---

## 一句话
同一用户再次加购同一商品，正常顺序请求会累加数量。购物车行数、商品件数和页面显示行数不是同一指标。

## 业务背景
购物车按用户暂存选购的商品。合并的业务键是用户与商品，编辑或删除定位的是具体购物车行。不同用户购买同一商品不应合并。

## 入口 → 链路
1. `apps/df_cart/urls.py` → `apps/df_cart/views.py:26 add()`；`:30–39` 按 `user_id + goods_id` 查找，命中后取第一行累加，未命中才创建。
2. `views.py` 的 `edit()`、`delete()` 按行操作；提交订单时 `apps/df_order/views.py:54 order_handle()` 消费所选购物车行。

## 规则与配置
顺序加购：原数量加本次增量；修改数量要与新增区分。`df_cart_cartinfo` 按 `user_id, goods_id` 分组，组内行数看重复，`count` 看件数。随仓库只读快照为 4 行、4 组，仅反映该快照。

## 依赖与波及面
`apps/df_cart/models.py` 定义购物车记录，`apps/df_goods/models.py` 提供商品信息。检查已有行与首次加购、不同用户隔离、改数量后的结算小计和下单后的剩余行。

## 已知坑
先查再保存不等于数据库保证唯一。已有多行时只更新第一行，不会自动合并旧行。并发是待验证假设；先区分界面重复与存储重复，再核对请求时间和对应记录。
