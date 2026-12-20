---
scene: 购物车与结算流程
project: EBookStore（Django 书店电商）
domain: 交易
owner: 交易组
entry: /basket/ · /checkout/deliverychoices/ · /checkout/payment_selection/
depends:
  - basket/views.py
  - basket/basket.py
  - checkout/views.py
  - checkout/models.py
  - account/models.py
aliases: [购物车, 结算, 结账, checkout, basket, 配送方式, 地址, delivery, payment, 书店]
repo: fixtures/repos/ebookstore
commit: d313560d9b3b
confidence: 0.88
updated: 2026-12-15
---

## 一句话
购物车放 session（`Basket` 类）；结算分三步：选配送方式 → 选地址 → 选支付方式，中间状态存 `request.session['purchase']`，最后一步才生成订单。

## 业务背景
客人从加购到付款要走完三屏，且**能否进下一步取决于 session 里有没有上一步的结果**（没选配送就不让填地址）。

## 入口 → 链路
1. `basket/views.py:6 basket_summary()` / `:10 basket_add()` / `:22 basket_delete()` / `:33 basket_update()`
2. `checkout/views.py:15 deliverychoices()`：列 `DeliveryOptions.objects.filter(is_active=True)`
3. `checkout/views.py:20 basket_update_delivery()`：写 `session["purchase"]["delivery_id"]`，返回 JSON 总价
4. `checkout/views.py:40 delivery_address()`：没选配送方式就 `HttpResponseRedirect` 回上一页（`messages.success(... "Please select delivery option")`）
5. `checkout/views.py:58 payment_selection()` → `:76 payment_complete()` 生成订单并清空购物车
6. 全部带 `@login_required`，归属只认 `request.user`

## 规则与配置
- 配送费存在 `DeliveryOptions.delivery_price`；总价 = 商品合计 + 配送费
- 地址来自 `account.Address`，按 `-default` 排序取默认地址
- 支付方式来自 `checkout.PaymentSelections`（PayPal / 其他）

## 依赖与波及面
- 依赖 `orders.Order` / `OrderItem`（`:76 payment_complete` 里创建）
- 依赖 `account.Address`（送货地址只能选自己名下的）

## 已知坑
- 步骤状态放 session：用户清 cookie 或换设备，结算进度就没了
- `delivery_address()` 直接假设 `addresses[0]` 存在，用户没有地址时会 IndexError
