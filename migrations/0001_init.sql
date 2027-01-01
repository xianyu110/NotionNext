-- D1 schema for maynor1024-blog-db (migrated from Notion)
CREATE TABLE IF NOT EXISTS posts (
  id TEXT PRIMARY KEY,
  slug TEXT UNIQUE NOT NULL,
  title TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'Post',
  status TEXT NOT NULL DEFAULT 'Published',
  category TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  summary TEXT NOT NULL DEFAULT '',
  content_md TEXT NOT NULL DEFAULT '',
  content_format TEXT NOT NULL DEFAULT 'markdown',
  publish_date TEXT NOT NULL DEFAULT '',
  publish_timestamp INTEGER NOT NULL DEFAULT 0,
  last_edited_date TEXT NOT NULL DEFAULT '',
  page_cover TEXT NOT NULL DEFAULT '',
  page_cover_thumbnail TEXT NOT NULL DEFAULT '',
  page_icon TEXT NOT NULL DEFAULT '',
  password TEXT NOT NULL DEFAULT '',
  full_width INTEGER NOT NULL DEFAULT 0,
  ext TEXT NOT NULL DEFAULT '{}',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_posts_type_status_ts
  ON posts(type, status, publish_timestamp DESC);

CREATE INDEX IF NOT EXISTS idx_posts_category
  ON posts(category);

CREATE TABLE IF NOT EXISTS site_config (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
