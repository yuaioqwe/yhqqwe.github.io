---
scene: 支付完成与订单确认
project: EBookStore（Django 书店电商）
domain: 订单
owner: 交易组
entry: /orders/add/ · /checkout/payment_complete/ · /orders/user_orders/
depends:
  - orders/views.py
  - orders/models.py
  - checkout/views.py
aliases: [订单, 支付, 回调, payment, paypal, order, Order, OrderItem, 订单确认]
repo: fixtures/repos/ebookstore
commit: d313560d9b3b
confidence: 0.87
updated: 2026-12-15
---

## 一句话
订单由 `orders/views.py:7 add()` 创建，支付完成回调走 `payment_confirmation(data)`，用户订单列表在 `user_orders()`。

## 业务背景
支付是外部回调：前端拿到支付结果后请求服务端，服务端核对后把订单标为已支付。回调可能重复到达，所以这一步必须是幂等的。

## 入口 → 链路
1. `checkout/views.py:76 payment_complete()`：拼支付参数（`payment_option="paypal"`，`:99`）
2. `checkout/views.py:110 payment_successful()`：渲染成功页
3. `orders/views.py:7 add()`：建 `Order` + `OrderItem`
4. `orders/views.py:29 payment_confirmation(data)`：核对支付数据后确认订单
5. `orders/views.py:32 user_orders()`：当前用户的订单列表

## 规则与配置
- 订单明细 `orders.OrderItem`（`orders/models.py:31`）挂商品与数量
- 订单列表只返回 `request.user` 的订单

## 依赖与波及面
- 依赖 `checkout.views.payment_complete`（下单入口）
- 依赖 `basket`：下单成功后清空购物车

## 已知坑
- 支付回调重复到达要幂等（同一 `order_id` 已支付就不要再写一次）
- 金额应以服务端订单为准，不采信回调里带的金额
