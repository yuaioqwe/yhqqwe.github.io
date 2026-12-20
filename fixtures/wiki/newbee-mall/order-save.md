---
scene: 下单与库存扣减（saveOrder）
project: newbee-mall（新蜂商城 · Spring Boot + Thymeleaf）
domain: 订单
owner: 交易组
entry: GET /mall/saveOrder
depends:
  - src/main/java/ltd/newbee/mall/controller/mall/OrderController.java
  - src/main/java/ltd/newbee/mall/service/impl/NewBeeMallOrderServiceImpl.java
  - src/main/java/ltd/newbee/mall/dao/NewBeeMallGoodsMapper.java
  - src/main/java/ltd/newbee/mall/dao/NewBeeMallShoppingCartItemMapper.java
aliases: [下单, 订单, saveOrder, 库存, stock, 购物车, 下架, OrderController, 订单号]
repo: fixtures/repos/newbee-mall
commit: 871f030f0cb4
confidence: 0.9
updated: 2026-12-15
---

## 一句话
`OrderController@/saveOrder` 调 `NewBeeMallOrderServiceImpl.saveOrder(user, myShoppingCartItems)`：先校验商品没下架、数量不超库存，再删购物车行 + 扣库存 + 生成订单号 + 写订单 + 写订单项快照，整段 `@Transactional`。

## 业务背景
新蜂商城是"购物车 → 下单 → 支付"的经典链路。下单要同时动三张表（购物车、库存、订单/订单项），任何一步失败必须整体回滚，否则会出现超卖或"扣了库存没订单"。

## 入口 → 链路
1. `controller/mall/OrderController.java:67` `@GetMapping("/saveOrder") saveOrder(HttpSession)` → 取当前用户 + 购物车项
2. `service/impl/NewBeeMallOrderServiceImpl.java:187 saveOrder(user, items)`（`@Transactional`，`:186`）
3. 校验：`goodsSellStatus != SELL_STATUS_UP` → `NewBeeMallException.fail("xxx已下架，无法生成订单")`（`:194-199`）
4. 校验库存：`shoppingCartItemVO.getGoodsCount() > goods.getStockNum()` → `SHOPPING_ITEM_COUNT_ERROR`（`:206-210`）
5. 落库顺序：`shoppingCartItemMapper.deleteBatch(itemIdList)` → `goodsMapper.updateStockNum(stockNumDTOS)`（`:216-222`）→ `NumberUtil.genOrderNo()`（`:220`）→ `newBeeMallOrderMapper.insertSelective`（`:241`）→ `newBeeMallOrderItemMapper.insertBatch`（`:255`）→ 返回 `orderNo`
6. 金额：`priceTotal += count * sellingPrice`，`priceTotal < 1` → `ORDER_PRICE_ERROR`

## 规则与配置
- 库存扣减是 **`updateStockNum`（按 id 批量减）**，不是 `UPDATE ... WHERE stock >= n`——判断和扣减是两条语句（在同一个事务里，但没有行锁条件）
- 订单 item 是"快照"：把购物车项 copy 成 `NewBeeMallOrderItem`（`:245-251`），之后改商品价格不影响老订单
- `extraInfo` 目前固定空字符串（未接第三方支付，`:232`）

## 依赖与波及面
- 依赖 `NewBeeMallGoodsMapper`（`selectByPrimaryKeys`、`updateStockNum`）与 `NewBeeMallShoppingCartItemMapper.deleteBatch`
- 下单成功后 Controller 重定向到 `/orders/{orderNo}` 详情页；支付走 `/selectPayType` → `/payPage` → `/paySuccess`

## 已知坑
- 库存校验用内存里的 `stockNum`、扣减用 `updateStockNum` 无 `stock_num >= ?` 条件，并发下会超卖（同事务但不加锁）
- 下单时把购物车行直接删掉（`deleteBatch`）而不是标记，关掉页面后无法恢复购物车
- `priceTotal` 用 `int` 累加，单价 × 数量没有溢出保护
