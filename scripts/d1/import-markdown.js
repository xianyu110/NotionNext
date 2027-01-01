#!/usr/bin/env node
/**
 * Import a directory of Markdown files with YAML front matter into Cloudflare D1
 * (or generate a SQL file with --sql-out).
 *
 * Required env vars for direct D1 upload:
 *   CLOUDFLARE_ACCOUNT_ID
 *   CLOUDFLARE_API_TOKEN
 *   D1_DATABASE_ID (falls back to wrangler.toml database_id)
 *
 * Usage:
 *   node scripts/d1/import-markdown.js --dir /path/to/md-folder [--dry-run] [--sql-out out.sql] [--batch-size 10]
 */

const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const matter = require('gray-matter')

const args = process.argv.slice(2)
function getArg(name, def) {
  const idx = args.indexOf(name)
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : def
}
const hasFlag = name => args.includes(name)

const MD_DIR = path.resolve(getArg('--dir', path.join(__dirname, '../../posts')))
const SQL_OUT = getArg('--sql-out', '')
const DRY_RUN = hasFlag('--dry-run')
const BATCH_SIZE = parseInt(getArg('--batch-size', '10'), 10)

function readDatabaseIdFromWrangler() {
  try {
    const toml = fs.readFileSync(path.join(__dirname, '../../wrangler.toml'), 'utf8')
    const m = toml.match(/database_id\s*=\s*"([^"]+)"/)
    return m ? m[1] : ''
  } catch {
    return ''
  }
}

const ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID || ''
const API_TOKEN = process.env.CLOUDFLARE_API_TOKEN || ''
const DATABASE_ID = process.env.D1_DATABASE_ID || readDatabaseIdFromWrangler()

function normalizeSlug(rawSlug, filename) {
  let s = String(rawSlug || '').trim()
  if (!s) {
    s = path.basename(filename, path.extname(filename))
  }
  s = s.replace(/^\/+/, '').replace(/\/+$/, '')
  if (!s.includes('/')) {
    s = 'article/' + s
  }
  return s
}

function deterministicId(slug) {
  const h = crypto.createHash('sha256').update('maynor1024:' + slug).digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`
}

function parseDate(rawDate) {
  if (!rawDate) {
    const now = new Date()
    return {
      publishDate: now.toISOString().slice(0, 10),
      publishTimestamp: now.getTime(),
      lastEditedDate: now.toISOString()
    }
  }
  const d = rawDate instanceof Date ? rawDate : new Date(String(rawDate))
  if (Number.isNaN(d.getTime())) {
    const str = String(rawDate).slice(0, 10)
    const fallback = new Date(str + 'T00:00:00Z')
    return {
      publishDate: str,
      publishTimestamp: Number.isNaN(fallback.getTime()) ? Date.now() : fallback.getTime(),
      lastEditedDate: new Date().toISOString()
    }
  }
  return {
    publishDate: d.toISOString().slice(0, 10),
    publishTimestamp: d.getTime(),
    lastEditedDate: d.toISOString()
  }
}

function parseTags(raw) {
  if (Array.isArray(raw)) return raw.map(t => String(t).replace(/^#/, '').trim()).filter(Boolean)
  if (typeof raw === 'string') {
    return raw.split(/[,，]/).map(t => t.replace(/^#/, '').trim()).filter(Boolean)
  }
  return []
}

function extractSummary(fmSummary, body) {
  if (fmSummary && String(fmSummary).trim()) return String(fmSummary).trim()
  const plain = body
    .replace(/```[\s\S]*?```/g, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_`~-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return plain.slice(0, 180)
}

function collectMarkdownFiles(dir) {
  const out = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...collectMarkdownFiles(full))
    else if (entry.isFile() && /\.(md|markdown)$/i.test(entry.name)) out.push(full)
  }
  return out.sort()
}

function sqlEscape(val) {
  if (val === null || val === undefined) return 'NULL'
  if (typeof val === 'number') return String(val)
  return "'" + String(val).replace(/'/g, "''") + "'"
}

async function d1Query(sql, params = []) {
  const url = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/d1/database/${DATABASE_ID}/query`
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${API_TOKEN}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ sql, params })
  })
  const json = await res.json()
  if (!res.ok || !json.success) {
    throw new Error(`D1 query failed: ${JSON.stringify(json.errors || json)}`)
  }
  return json.result
}

async function main() {
  if (!fs.existsSync(MD_DIR)) {
    throw new Error(`Directory not found: ${MD_DIR}`)
  }
  const files = collectMarkdownFiles(MD_DIR)
  console.log(`[import-markdown] Found ${files.length} markdown files in ${MD_DIR}`)

  const records = []
  for (const file of files) {
    const raw = fs.readFileSync(file, 'utf8')
    const { data, content } = matter(raw)
    const slug = normalizeSlug(data.slug, file)
    const { publishDate, publishTimestamp, lastEditedDate } = parseDate(data.date)
    const tags = parseTags(data.tags)
    const title = String(data.title || path.basename(file, path.extname(file))).trim()
    const summary = extractSummary(data.summary, content)
    const ext = {}
    if (data.source_url) ext.source_url = data.source_url
    if (data.source_platform) ext.source_platform = data.source_platform
    if (data.author) ext.author = data.author

    records.push({
      id: data.id ? String(data.id) : deterministicId(slug),
      slug,
      title,
      type: String(data.type || 'Post'),
      status: String(data.status || 'Published'),
      category: String(data.category || ''),
      tags: JSON.stringify(tags),
      summary,
      content_md: content.trim(),
      content_format: 'markdown',
      publish_date: publishDate,
      publish_timestamp: publishTimestamp,
      last_edited_date: lastEditedDate,
      page_cover: String(data.cover || data.page_cover || ''),
      page_cover_thumbnail: String(data.cover_thumbnail || data.page_cover_thumbnail || data.cover || ''),
      page_icon: String(data.icon || data.page_icon || ''),
      password: String(data.password || ''),
      full_width: data.full_width ? 1 : 0,
      ext: JSON.stringify(ext)
    })
  }

  if (SQL_OUT) {
    const lines = records.map(
      r =>
        `INSERT INTO posts (id, slug, title, type, status, category, tags, summary, content_md, content_format, publish_date, publish_timestamp, last_edited_date, page_cover, page_cover_thumbnail, page_icon, password, full_width, ext, updated_at) VALUES (${sqlEscape(r.id)}, ${sqlEscape(r.slug)}, ${sqlEscape(r.title)}, ${sqlEscape(r.type)}, ${sqlEscape(r.status)}, ${sqlEscape(r.category)}, ${sqlEscape(r.tags)}, ${sqlEscape(r.summary)}, ${sqlEscape(r.content_md)}, ${sqlEscape(r.content_format)}, ${sqlEscape(r.publish_date)}, ${sqlEscape(r.publish_timestamp)}, ${sqlEscape(r.last_edited_date)}, ${sqlEscape(r.page_cover)}, ${sqlEscape(r.page_cover_thumbnail)}, ${sqlEscape(r.page_icon)}, ${sqlEscape(r.password)}, ${sqlEscape(r.full_width)}, ${sqlEscape(r.ext)}, datetime('now')) ON CONFLICT(slug) DO UPDATE SET title=excluded.title, type=excluded.type, status=excluded.status, category=excluded.category, tags=excluded.tags, summary=excluded.summary, content_md=excluded.content_md, publish_date=excluded.publish_date, publish_timestamp=excluded.publish_timestamp, last_edited_date=excluded.last_edited_date, page_cover=excluded.page_cover, page_cover_thumbnail=excluded.page_cover_thumbnail, page_icon=excluded.page_icon, password=excluded.password, ext=excluded.ext, updated_at=datetime('now');`
    )
    fs.writeFileSync(path.resolve(SQL_OUT), lines.join('\n') + '\n')
    console.log(`[import-markdown] Wrote ${lines.length} SQL statements to ${SQL_OUT}`)
  }

  if (DRY_RUN) {
    console.log('[import-markdown] Dry run complete. Sample:', records[0]?.slug, records[0]?.title)
    return
  }

  if (!ACCOUNT_ID || !API_TOKEN || !DATABASE_ID) {
    throw new Error('Missing CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN, or D1_DATABASE_ID')
  }

  const upsertSql = `INSERT INTO posts (
    id, slug, title, type, status, category, tags, summary, content_md, content_format,
    publish_date, publish_timestamp, last_edited_date, page_cover, page_cover_thumbnail,
    page_icon, password, full_width, ext, updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
  ON CONFLICT(slug) DO UPDATE SET
    title = excluded.title,
    type = excluded.type,
    status = excluded.status,
    category = excluded.category,
    tags = excluded.tags,
    summary = excluded.summary,
    content_md = excluded.content_md,
    publish_date = excluded.publish_date,
    publish_timestamp = excluded.publish_timestamp,
    last_edited_date = excluded.last_edited_date,
    page_cover = excluded.page_cover,
    page_cover_thumbnail = excluded.page_cover_thumbnail,
    page_icon = excluded.page_icon,
    password = excluded.password,
    ext = excluded.ext,
    updated_at = datetime('now')`

  let ok = 0
  for (let i = 0; i < records.length; i += BATCH_SIZE) {
    const chunk = records.slice(i, i + BATCH_SIZE)
    await Promise.all(
      chunk.map(r =>
        d1Query(upsertSql, [
          r.id, r.slug, r.title, r.type, r.status, r.category, r.tags, r.summary,
          r.content_md, r.content_format, r.publish_date, r.publish_timestamp,
          r.last_edited_date, r.page_cover, r.page_cover_thumbnail, r.page_icon,
          r.password, r.full_width, r.ext
        ])
      )
    )
    ok += chunk.length
    if (ok % 30 === 0 || ok === records.length) {
      console.log(`[import-markdown] Imported ${ok}/${records.length}`)
    }
  }
  console.log(`[import-markdown] Done! Upserted ${ok} posts.`)
}

main().catch(err => {
  console.error(err)
  process.exit(1)
})
