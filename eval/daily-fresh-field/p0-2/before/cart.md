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
commit: a6ca2fa0dece
confidence: 0.9
updated: 2026-12-15
---

## 一句话
购物车按“用户 + 商品”一行，加购先查有没有这条，有就累加数量，没有就新建；改数量和删除都按购物车行 id 操作。

## 业务背景
生鲜网站下单前的暂存区。用户点「加入购物车」时，同一个商品不能出现两行——否则下单时会重复发货、总价也算两遍。

## 入口 → 链路
1. `df_cart/urls.py`：`^add(\d+)_(\d+)/$` → `views.add(request, gid, count)`
2. `apps/df_cart/views.py:26 add()` —— 查 `CartInfo` 是否已有该 user + 该 goods
3. 已有 → `count += count` 保存；没有 → `CartInfo.objects.create(...)`（`:26` 之后）
4. 改数量：`views.edit(request, cart_id, count)`（`:50`）；删除：`views.delete(request, cart_id)`（`:63`）
5. 列表页：`views.user_cart()`（`:9`）按当前登录用户取

## 规则与配置
- 购物车归属只能取 `request.session['user_id']` 里的用户，**不能信 URL 传进来的 uid**
- 数量必须是正整数，`count` 从 URL 正则取，非法值直接 404

## 依赖与波及面
- 依赖 `df_goods.GoodsInfo`（商品是否存在、价格）
- 下单（`df_order.order`）会读 `CartInfo` 算总价：`total_price += cart.count * cart.goods.gprice`（`apps/df_order/views.py:24`）

## 已知坑
- 加购要用 `get_or_create` 思路，别直接 `create` → 同商品会出现两行
- 数量改 0 应该删行而不是留个 0 行（否则下单明细会出现 0 件）
