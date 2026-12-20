---
scene: 支付回调与取消订单
project: newbee-mall（新蜂商城 · Spring Boot + Thymeleaf）
domain: 订单
owner: 交易组
entry: GET /mall/selectPayType · /mall/payPage · /mall/paySuccess · /mall/cancelOrder
depends:
  - src/main/java/ltd/newbee/mall/controller/mall/OrderController.java
  - src/main/java/ltd/newbee/mall/service/impl/NewBeeMallOrderServiceImpl.java
aliases: [支付, 支付回调, paySuccess, cancelOrder, 取消订单, 订单状态, payType, 超时取消]
repo: fixtures/repos/newbee-mall
commit: 871f030f0cb4
confidence: 0.86
updated: 2026-12-15
---

## 一句话
支付页选渠道后调 `paySuccess(orderNo, payType)` 把订单置为已支付；取消走 `cancelOrder(orderNo, userId)`（同为 `@Transactional`）。

## 业务背景
新蜂的支付是"模拟支付"：没有真实第三方回调，但 `paySuccess` 就是回调入口的形态；状态字段 `orderStatus`（0 待支付 / 1 已支付 / …）决定详情页与列表页显示。

## 入口 → 链路
1. `OrderController.java:109 @GetMapping("/selectPayType") selectPayType(orderNo)`
2. `OrderController.java:127 @GetMapping("/payPage") payOrder(orderNo, payType)`
3. `OrderController.java:147 @GetMapping("/paySuccess")` → 调 `newBeeMallOrderService.paySuccess(orderNo, payType)`
4. `NewBeeMallOrderServiceImpl.java:375 paySuccess(orderNo, payType)`：按 `orderNo` 查单，改状态与支付方式
5. 取消：`NewBeeMallOrderServiceImpl.java:326 cancelOrder(orderNo, userId)`（`@Transactional`，`:326`）—— 校验归属后回滚库存/状态
6. 确认收货：`:352 finishOrder`

## 规则与配置
- 订单状态 / 支付状态在 `NewBeeMallOrder`（`orderStatus` / `payStatus` / `payType`）
- 所有按 `orderNo` 查单的方法都用 `selectByOrderNo`（`ServiceImpl:291`）

## 依赖与波及面
- 依赖 `NewBeeMallOrderMapper`、库存回补（取消订单时 `updateStockNum`）
- 前端"我的订单"列表读 `/orders`（`OrderController:52`）

## 已知坑
- `paySuccess` 没做幂等（同一 orderNo 重复回调会重复改状态/重复加销量）
- 取消订单才回补库存，而"超时未支付自动取消"没有定时任务（需另配定时任务，仓库里没有）
- 订单归属校验（`userId`）在 `cancelOrder`/`paySuccess` 里要确认：只按 `orderNo` 取单时，越权用户也能操作
