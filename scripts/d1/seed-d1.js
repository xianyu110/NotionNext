#!/usr/bin/env node
/**
 * Upload exported seed JSON (posts.json + site_config.json) into Cloudflare D1 via HTTP API.
 *
 * Usage:
 *   CLOUDFLARE_ACCOUNT_ID=... CLOUDFLARE_API_TOKEN=... D1_DATABASE_ID=... \
 *     node scripts/d1/seed-d1.js --dir /workspace/blogsync/d1-seed [--concurrency 8]
 */

const fs = require('fs')
const path = require('path')

const args = process.argv.slice(2)
function getArg(name, def) {
  const idx = args.indexOf(name)
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : def
}

const SEED_DIR = path.resolve(getArg('--dir', path.join(__dirname, '../../data/d1-seed')))
const CONCURRENCY = parseInt(getArg('--concurrency', '8'), 10)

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

async function d1Query(sql, params = [], retries = 3) {
  const url = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/d1/database/${DATABASE_ID}/query`
  for (let i = 0; i < retries; i++) {
    try {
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
        throw new Error(`D1 HTTP ${res.status}: ${JSON.stringify(json.errors || json)}`)
      }
      return json.result
    } catch (err) {
      if (i === retries - 1) throw err
      await new Promise(r => setTimeout(r, 500 * (i + 1)))
    }
  }
}

async function main() {
  if (!ACCOUNT_ID || !API_TOKEN || !DATABASE_ID) {
    throw new Error('Missing CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN, or D1_DATABASE_ID')
  }

  const siteConfigPath = path.join(SEED_DIR, 'site_config.json')
  if (fs.existsSync(siteConfigPath)) {
    const cfg = JSON.parse(fs.readFileSync(siteConfigPath, 'utf8'))
    for (const [k, v] of Object.entries(cfg)) {
      await d1Query(
        "INSERT OR REPLACE INTO site_config (key, value, updated_at) VALUES (?, ?, datetime('now'))",
        [k, JSON.stringify(v)]
      )
    }
    console.log(`[seed-d1] Seeded ${Object.keys(cfg).length} site_config entries.`)
  }

  const postsPath = path.join(SEED_DIR, 'posts.json')
  const posts = JSON.parse(fs.readFileSync(postsPath, 'utf8'))
  console.log(`[seed-d1] Seeding ${posts.length} posts into D1 (${DATABASE_ID})...`)

  const sql = `INSERT INTO posts (
    id, slug, title, type, status, category, tags, summary, content_md, content_format,
    publish_date, publish_timestamp, last_edited_date, page_cover, page_cover_thumbnail,
    page_icon, password, full_width, ext, updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
  ON CONFLICT(id) DO UPDATE SET
    slug = excluded.slug,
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
    full_width = excluded.full_width,
    ext = excluded.ext,
    updated_at = datetime('now')`

  let done = 0
  const queue = [...posts]
  async function worker() {
    while (queue.length > 0) {
      const p = queue.shift()
      await d1Query(sql, [
        p.id,
        p.slug,
        p.title,
        p.type || 'Post',
        p.status || 'Published',
        p.category || '',
        JSON.stringify(p.tags || []),
        p.summary || '',
        p.content_md || '',
        p.content_format || 'markdown',
        p.publish_date || '',
        Number(p.publish_timestamp || 0),
        p.last_edited_date || '',
        p.page_cover || '',
        p.page_cover_thumbnail || '',
        p.page_icon || '',
        p.password || '',
        p.full_width ? 1 : 0,
        JSON.stringify(p.ext || {})
      ])
      done++
      if (done % 100 === 0 || done === posts.length) {
        console.log(`[seed-d1] Progress: ${done}/${posts.length}`)
      }
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()))
  console.log(`[seed-d1] Done! Seeded ${done} posts.`)
}

main().catch(err => {
  console.error(err)
  process.exit(1)
})
