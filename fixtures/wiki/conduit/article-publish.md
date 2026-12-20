---
scene: 文章发布与 slug
domain: 内容
owner: backend-content
entry: POST /api/articles
depends:
  - app/api/routes/articles/articles_resource.py
  - app/services/articles.py
  - app/api/routes/articles/articles_common.py
  - app/db/repositories/articles.py
aliases: [文章, 发布, slug, 标题, 收藏, favorite, 列表, 分页, tags]
repo: fixtures/repos/conduit
project: Conduit（FastAPI 博客社区）
commit: 6189915c0219
confidence: 0.9
updated: 2026-12-15
---

## 一句话
发文章时把标题 slugify 成 URL 里的 `{slug}`，slug 冲突要处理；收藏/取消收藏在 `articles_common.py`，按"是否已收藏"决定加不加计数。

## 业务背景
文章是社区的核心实体，URL 用可读 slug 而不是 id。slug 由标题推导，**标题可变 → slug 可变 → 旧链接会失效**，这是这条链路最容易踩的地方。

## 入口 → 链路
1. `POST /api/articles` —— `app/api/routes/articles/articles_resource.py:59 create_new_article()`
2. `slug = get_slug_for_article(title)` → `app/services/articles.py:18`（内部调 `slugify`）
3. `await check_article_exists(articles_repo, slug)` —— 已存在则走冲突分支（`articles_resource.py:64-65`）
4. 写入：`articles_repo.create_article(...)` → `app/db/repositories/articles.py`
5. 列表/详情：`GET /api/articles`（`articles_resource.py:30`，支持 `tag/author/favorited/limit/offset`）、`GET /api/articles/{slug}`（`:82`）
6. 收藏：`POST /api/articles/{slug}/favorite`（`articles_common.py:52`）—— `if not article.favorited` 才 `add_article_into_favorites`，返回 `favorites_count + 1`
7. 取关收藏：`DELETE /api/articles/{slug}/favorite`（`articles_common.py:82`）—— `if article.favorited` 才移除
8. 改标题：`PUT /api/articles/{slug}`（`:89`）→ `slug = get_slug_for_article(article_update.title) if article_update.title else None`（`:100`）

## 规则与配置
- slug 生成只有一个入口：`services/articles.py:18 get_slug_for_article`，别在各处自己 slugify
- 只有作者能改/删：`check_user_can_modify_article()`（`services/articles.py:22`）比较 `article.author.username`
- `favorited` 是"当前登录用户视角"的字段，来自可选鉴权依赖

## 依赖与波及面
- 依赖鉴权依赖（`get_current_user_authorizer`）：发文章必须登录，列表可不登录
- 收藏涉及 `articles_repo.add_article_into_favorites/remove_article_from_favorites`
- feed（`GET /api/articles/feed`，`articles_common.py:27`）依赖 profiles 的关注关系

## 已知坑
- 标题重复时 slug 冲突，需要确认冲突分支是否给 400 还是自动加后缀
- 改标题会重算 slug，旧 slug 链接立刻 404
- 收藏接口返回的 `favorites_count` 是 `article.favorites_count + 1` 手算的，并发下可能不准
