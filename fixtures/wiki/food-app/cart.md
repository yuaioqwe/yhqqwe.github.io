---
scene: 购物车加减与删除
project: Django-Food-App（外卖点餐系统 · Django）
domain: 交易
owner: 交易组
entry: /cart/add_to_card/<pk>/ · /cart/decrease_item/<pk>/ · /cart/delete_item/<pk>/
depends:
  - cart/views.py
  - cart/models.py
  - store/models.py
aliases: [购物车, 加购, 减少, 删除, cart, Cart_item, 数量, 减一]
repo: fixtures/repos/food-app
commit: 3afab8869b75
confidence: 0.88
updated: 2026-12-15
---

## 一句话
加购按 `food` 查有没有本用户的未完成行，有就 `quantity += 1`，没有就新建；减少到 0 删除；`show_my_cart` 只展示 `done=False` 的行。

## 业务背景
`Cart_item` 里有 `done` 字段：下单后旧车行仍留在表里（`done=True`），所以**任何查询都要带 `done=False`**，否则下单后购物车还会显示已经买过的菜。

## 入口 → 链路
1. `cart/urls.py:7 add_to_card/<int:pk>` → `cart/views.py:10 add_to_card(request, pk)`
2. `cart/views.py:30 delete_item` 删行
3. `cart/views.py:48 decrease_item` 数量减一（到 0 应该删行）
4. `cart/views.py:69 show_my_cart` 列表页
5. 小计：`Cart_item.sub_stotal()`（`cart/models.py:16`）—— 有折扣时用 `food.price_after_discout()`，否则 `quantity * price`

## 规则与配置
- 归属只认 `request.user`，不能信 URL 的 pk 当用户
- `sub_stotal` 的名字也拼错了（subtotal），方法名少个 t

## 依赖与波及面
- 依赖 `store.Food`（`price` / `dis_count_availave` / `price_after_discout()`）
- 下单 `order.views.maek_order` 会读 `Cart_item(done=False)` 并把它置 `done=True`

## 已知坑
- 漏写 `done=False` 过滤 → 下单后购物车仍显示、且会被再次计入总价
- `decrease_item` 到 0 不删行 → 出现 0 件商品行，小计为 0 但还占着一行
- 方法名/字段名拼写不一致（`sub_stotal` / `dis_count_availave` / `delevary_cost`），按正确英文搜不到
