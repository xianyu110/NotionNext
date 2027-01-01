# Cloudflare D1 迁移与部署指南 (maynor1024-blog)

本分支 (`d1-migration`) 将博客数据源从 Notion 迁移至 **Cloudflare D1**，静态导出 (`npm run export`) 直接从 D1 读取文章与站点配置，不再依赖 Notion API；同时保留原 Notion 代码路径，可通过 `DATA_SOURCE=notion` 一键回滚。

---

## 1. D1 数据库结构

数据库名称：`maynor1024-blog-db`
数据库 ID：`9e4de476-51e1-4844-8070-db5fc5f3e160`（配置于 `wrangler.toml`）

Migration 文件：`migrations/0001_init.sql`

- **`posts`**：存储全部文章与页面（`id`, `slug` UNIQUE, `title`, `type`, `status`, `category`, `tags` JSON 数组, `summary`, `content_md` Markdown 正文, `content_format`, `publish_date`, `publish_timestamp`, `last_edited_date`, `page_cover`, `page_cover_thumbnail`, `page_icon`, `password`, `full_width`, `ext` JSON, `sort_order`, `created_at`, `updated_at`）。
- **`site_config`**：存储站点全局配置（`siteInfo`, `NOTION_CONFIG`, `categoryColors`, `tagColors`, `customNav`, `customMenu`, `notice`）。

---

## 2. 所需环境变量

| 环境变量 | 说明 | 示例 / 默认值 |
| --- | --- | --- |
| `DATA_SOURCE` | 数据源开关：`d1`（默认）或 `notion`（回滚） | `d1` |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare 主账号 Account ID | `1d6a0776f498b7c9655139c212cdd69b` |
| `CLOUDFLARE_API_TOKEN` | 具备 D1 读写权限的 Cloudflare API Token | `(secret)` |
| `D1_DATABASE_ID` | D1 数据库 UUID（缺省时自动从 `wrangler.toml` 读取） | `9e4de476-51e1-4844-8070-db5fc5f3e160` |
| `D1_LOCAL_DATA_PATH` | 可选：本地 JSON 夹具目录/文件路径（离线构建测试用） | 留空则请求远程 D1 |

---

## 3. 从零初始化与迁移步骤

### 3.1 创建 D1 数据库（如尚未创建）

```bash
npx wrangler d1 create maynor1024-blog-db
```

将返回的 `database_id` 填入 `wrangler.toml`。

### 3.2 应用数据库迁移

```bash
npx wrangler d1 migrations apply maynor1024-blog-db --remote
```

### 3.3 从线上站点导出历史文章（546 篇）并写入 D1

```bash
node scripts/d1/export-from-live.js --site https://www.maynor1024.live --out data/d1-seed

CLOUDFLARE_ACCOUNT_ID=1d6a0776f498b7c9655139c212cdd69b \
CLOUDFLARE_API_TOKEN=<YOUR_TOKEN> \
D1_DATABASE_ID=9e4de476-51e1-4844-8070-db5fc5f3e160 \
  node scripts/d1/seed-d1.js --dir data/d1-seed
```

### 3.4 导入 Markdown 新文章

将带 YAML front matter（`title`, `slug`, `date`, `category`, `tags`, `type`, `status`, `summary`）的 `.md` 文件放入任意目录（如 `./new-posts-md`），执行：

```bash
CLOUDFLARE_ACCOUNT_ID=1d6a0776f498b7c9655139c212cdd69b \
CLOUDFLARE_API_TOKEN=<YOUR_TOKEN> \
D1_DATABASE_ID=9e4de476-51e1-4844-8070-db5fc5f3e160 \
  node scripts/d1/import-markdown.js --dir ./new-posts-md
```

（也支持 `--dry-run` 校验或 `--sql-out import.sql` 生成 SQL 文件后通过 `wrangler d1 execute` 执行。）

---

## 4. 本地静态构建

```bash
npm install --legacy-peer-deps

rm -rf public/rss out && \
DATA_SOURCE=d1 \
CLOUDFLARE_ACCOUNT_ID=1d6a0776f498b7c9655139c212cdd69b \
CLOUDFLARE_API_TOKEN=<YOUR_TOKEN> \
D1_DATABASE_ID=9e4de476-51e1-4844-8070-db5fc5f3e160 \
  npm run export
```

如需临时回滚回 Notion 构建：

```bash
DATA_SOURCE=notion NOTION_PAGE_ID=1f1d2d4d99364b0182a4936fef28f270 npm run export
```

---

## 5. 发布到 Cloudflare Pages（需确认后执行）

```bash
npx wrangler pages deploy out --project-name maynor1024-blog
```
