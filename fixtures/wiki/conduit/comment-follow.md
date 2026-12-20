---
scene: 评论与关注
domain: 社交
owner: backend-social
entry: POST /api/articles/{slug}/comments
depends:
  - app/api/routes/comments.py
  - app/api/routes/profiles.py
  - app/api/dependencies/comments.py
  - app/db/repositories/comments.py
  - app/db/repositories/profiles.py
aliases: [评论, comment, 关注, follow, feed, 动态, 权限, 删除评论]
repo: fixtures/repos/conduit
project: Conduit（FastAPI 博客社区）
commit: 6189915c0219
confidence: 0.88
updated: 2026-12-15
---

## 一句话
评论挂在文章 slug 下，发评论要登录、删评论要作者本人；关注是单向关系，`/articles/feed` 只看关注者的文章。

## 业务背景
评论和关注都是"带归属校验的写操作"：能看见不等于能改，接口都依赖鉴权依赖 + 归属判断。

## 入口 → 链路
1. `POST /api/articles/{slug}/comments` —— `app/api/routes/comments.py:46 create_comment_for_article()`
2. 依赖：`get_article_by_slug_from_path` 取文章、`get_current_user_authorizer()` 取用户
3. 写入：`comments_repo.create_comment_for_article(body, article, user)`（`app/db/repositories/comments.py`）
4. 删除：`DELETE /api/articles/{slug}/comments/{id}`（`comments.py:67`）→ 归属校验在 `app/api/dependencies/comments.py`
5. 关注：`POST /api/profiles/{username}/follow`（`app/api/routes/profiles.py:32 follow_for_user()`）→ `profiles_repo` 建关系
6. 取关：`DELETE /api/profiles/{username}/follow`（`profiles.py:57`）
7. feed：`GET /api/articles/feed`（`articles_common.py:27`）→ `articles_repo.get_articles_for_user_feed()`

## 规则与配置
- 评论列表接口是可选鉴权（不登录也能看），发评论必须登录
- 删除评论校验的是"评论作者 / 文章作者"，实现放在 `app/api/dependencies/comments.py`
- 关注关系是单向、按 username 建

## 依赖与波及面
- 依赖鉴权依赖 + profiles/comments 两个 repository
- feed 同时依赖 articles 与 profiles 两张表
- profiles 接口返回的 `following` 是对当前登录用户而言

## 已知坑
- 关注自己、重复关注需要看 repository 是否幂等（先查再插）
- 删评论只校验归属，不校验"文章已删除"之类状态
