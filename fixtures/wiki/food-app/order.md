---
scene: 下单流程（maek_order）
project: Django-Food-App（外卖点餐系统 · Django）
domain: 订单
owner: 交易组
entry: /order/maek_order/
depends:
  - order/views.py
  - order/models.py
  - order/forms.py
  - cart/models.py
  - accounts/models.py
aliases: [下单, 订单, maek_order, 外卖, 结算, Order, Cart_item, 运费, 邮箱验证, 下单页]
repo: fixtures/repos/food-app
commit: 3afab8869b75
confidence: 0.9
updated: 2026-12-15
---

## 一句话
`order/views.py:17 maek_order()`（函数名拼错成 maek）汇总购物车里 `done=False` 的行算小计，加固定运费 10，写 `Order` 并把对应 `Cart_item` 标记 `done=True`。

## 业务背景
外卖下单：先校验用户邮箱已验证，再要求购物车非空。下单成功后每一条购物车行会挂到订单上（`Cart_item.order`）并置 `done=True`，所以购物车历史行不会重复下单。

## 入口 → 链路
1. `order/urls.py:9` `path('maek_order/', maek_order, name='maek_order')`
2. `order/views.py:17 maek_order()`：
   - 取 `request.user.profile`；没有就现建一个（`Profile.objects.create(...)`）—— 兜底
   - `if not request.user.profile.is_verified: redirect('send_varificatoin_email')`
   - `all_items = Cart_item.objects.filter(user=request.user, done=False)`；为空 `redirect('home')`
   - 累加 `sub_total += i.sub_stotal()`（`cart/models.py:16`），`delivery_cost = 10`（写死），`total = sub_total + delivery_cost`
   - POST：`form = OrderForm(request.POST)` → `form.instance.delevary_cost/product_price/total/user` → `form.is_valid()` → `form.save()`
   - 遍历 `all_items`：`i.order = current_order; i.done = True; i.food.buyers.add(user)` → `save()`
3. 详情：`order/views.py:85 order_detials_form(request, pk)` → 读 `current_order.item.all()`

## 规则与配置
- 运费写死 `delivery_cost = 10`（`order/views.py` 内），没有配置项
- 只有 `is_verified=True` 的用户能下单；否则跳到邮箱验证
- 金额字段都是 `IntegerField`（`order/models.py:27-29`），没有小数

## 依赖与波及面
- 依赖 `cart.Cart_item`（`done=False` 的行）、`store.Food`（单价与折扣 `price_after_discout()`）
- 依赖 `accounts.Profile.is_verified`（邮箱验证开关）

## 已知坑
- 函数名 `maek_order`、路由拼错，按英文搜 order→make_order 搜不到
- `form.is_valid()` 为假时**仍然 `return render(request,'tnaku.html')`**（`order/views.py` 末尾），用户以为下单成功，实际没建单
- 模板名写成 `'place_order.thml'`（少了 e），GET 分支会 TemplateDoesNotExist
- `print('helo')` 调试语句留在生产路径里
- 下单没有事务包裹：`Order` 建了、购物车行 `done` 没更新完就报错，会留下"有单没清车"的脏数据
