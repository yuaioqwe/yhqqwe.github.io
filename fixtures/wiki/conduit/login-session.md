---
scene: 登录与访问令牌
domain: 身份与鉴权
owner: backend-auth
entry: POST /api/users/login
depends:
  - app/api/routes/authentication.py
  - app/services/jwt.py
  - app/api/dependencies/authentication.py
  - app/core/settings/app.py
aliases: [登录, 登陆, 令牌, token, jwt, 鉴权, 401, 403, 掉登录, 被踢下线, Authorization]
repo: fixtures/repos/conduit
project: Conduit（FastAPI 博客社区）
commit: 6189915c0219
confidence: 0.92
updated: 2026-12-15
---

## 一句话
用户用邮箱+密码换取一个 HS256 的 JWT，之后所有需要身份的接口都从 `Authorization: Token <jwt>` 这个头里取出用户名。

## 业务背景
社区（Conduit）的所有写操作（发文章、评论、关注）以及部分读操作（是否已收藏、是否已关注）都要先知道"当前是谁"。系统没有 session 表，身份完全由 token 承载，所以**"登录态"就是 token 本身**。

## 入口 → 链路
1. `POST /api/users/login` —— `app/api/routes/authentication.py:23 login()`
2. 查用户 `users_repo.get_user_by_email()` → 密码校验 `user.check_password()`；失败统一返回 400 `INCORRECT_LOGIN_INPUT`（不区分"用户不存在"和"密码错"）
3. 签发 token：`app/services/jwt.py:24 create_access_token_for_user()` → `create_jwt_token()`，payload = `{username, exp, sub:"access"}`
4. 后续请求：`app/api/dependencies/authentication.py:42 _get_authorization_header()` 读 `Authorization`，`split(" ")` 出 `token_prefix` 和 `token`
5. 前缀校验：`if token_prefix != settings.jwt_token_prefix` → 403 `WRONG_TOKEN_PREFIX`（`authentication.py:57`）
6. 解 token：`jwt.get_username_from_token()` → `_get_current_user()`（`authentication.py:78`）按 username 查库

## 规则与配置
- `jwt_token_prefix = "Token"`（`app/core/settings/app.py:29`）—— **不是 Bearer**，用 Bearer 会直接 403
- `ALGORITHM = "HS256"`、`JWT_SUBJECT = "access"`（`app/services/jwt.py:10-11`）
- `ACCESS_TOKEN_EXPIRE_MINUTES = 60 * 24 * 7`（`app/services/jwt.py:12`）—— **7 天过期，没有 refresh token**
- `secret_key` 来自 settings（`app/core/settings/app.py:25`），开发/测试/生产分环境配置
- 登录失败文案与错误码在 `app/resources/strings.py`

## 依赖与波及面
- 鉴权依赖被以下路由调用：articles（发/改/删/收藏）、comments（发/删）、profiles（关注/取关）
- 可选鉴权 `get_current_user_authorizer(required=False)` 用于列表/详情页——决定 `favorited` / `following` 字段是否带真实值
- head 解析失败（没有空格、前缀不对）一律 403，不是 401；缺头是 403 `AUTHENTICATION_REQUIRED`（`authentication.py:28`）

## 已知坑
- 前端如果按行业惯例传 `Authorization: Bearer xxx`，所有鉴权接口 403，症状像"登录成功但立刻掉登录"
- token 过期后没有刷新入口，只能重新登录；过期判断落在 `jwt.decode` 抛 `PyJWTError`，会被转成 401
- 改 `jwt_token_prefix` 等于让所有已发出去的 token 约定失效
