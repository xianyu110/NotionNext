import fs from 'fs'
import path from 'path'

const CACHE_TTL_MS = 120 * 1000

function readDatabaseIdFromWrangler() {
  try {
    const tomlPath = path.join(process.cwd(), 'wrangler.toml')
    if (!fs.existsSync(tomlPath)) return ''
    const toml = fs.readFileSync(tomlPath, 'utf8')
    const m = toml.match(/database_id\s*=\s*"([^"]+)"/)
    return m ? m[1] : ''
  } catch {
    return ''
  }
}

export function getD1Config() {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID || ''
  const apiToken = process.env.CLOUDFLARE_API_TOKEN || ''
  const databaseId =
    process.env.D1_DATABASE_ID || readDatabaseIdFromWrangler() || ''
  const localDataPath = process.env.D1_LOCAL_DATA_PATH || ''
  return { accountId, apiToken, databaseId, localDataPath }
}

async function d1QueryHttp(sql, params = []) {
  const { accountId, apiToken, databaseId } = getD1Config()
  if (!accountId || !apiToken || !databaseId) {
    throw new Error(
      'Missing D1 credentials: set CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN, and D1_DATABASE_ID (or D1_LOCAL_DATA_PATH for local fixture builds).'
    )
  }
  const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${databaseId}/query`
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ sql, params })
  })
  const json = await res.json()
  if (!res.ok || !json.success) {
    throw new Error(`D1 HTTP query failed (${res.status}): ${JSON.stringify(json.errors || json)}`)
  }
  return json.result?.[0]?.results || []
}

function loadFromLocalPath(localPath) {
  const resolved = path.resolve(process.cwd(), localPath)
  if (!fs.existsSync(resolved)) {
    throw new Error(`D1_LOCAL_DATA_PATH not found: ${resolved}`)
  }
  const stat = fs.statSync(resolved)
  if (stat.isDirectory()) {
    const postsPath = path.join(resolved, 'posts.json')
    const cfgPath = path.join(resolved, 'site_config.json')
    const posts = fs.existsSync(postsPath)
      ? JSON.parse(fs.readFileSync(postsPath, 'utf8'))
      : []
    const siteConfig = fs.existsSync(cfgPath)
      ? JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
      : {}
    return { posts, siteConfig }
  }
  const data = JSON.parse(fs.readFileSync(resolved, 'utf8'))
  if (Array.isArray(data)) {
    return { posts: data, siteConfig: {} }
  }
  return {
    posts: data.posts || [],
    siteConfig: data.siteConfig || data.site_config || {}
  }
}

function getBuildCachePath() {
  return path.join(process.cwd(), '.next', 'cache', 'd1-snapshot.json')
}

function readDiskSnapshot() {
  if (!process.env.BUILD_MODE && !process.env.EXPORT) return null
  try {
    const p = getBuildCachePath()
    if (!fs.existsSync(p)) return null
    const st = fs.statSync(p)
    if (Date.now() - st.mtimeMs > CACHE_TTL_MS) return null
    return JSON.parse(fs.readFileSync(p, 'utf8'))
  } catch {
    return null
  }
}

function writeDiskSnapshot(snapshot) {
  if (!process.env.BUILD_MODE && !process.env.EXPORT) return
  try {
    const p = getBuildCachePath()
    fs.mkdirSync(path.dirname(p), { recursive: true })
    const tmp = `${p}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(snapshot))
    fs.renameSync(tmp, p)
  } catch {
    // Non-fatal
  }
}

/**
 * Fetch all posts and site_config from D1 (or local JSON fixture), cached in memory
 * and across Next.js build workers via .next/cache/d1-snapshot.json.
 */
export async function fetchD1Snapshot() {
  if (
    globalThis.__D1_SNAPSHOT_CACHE__ &&
    Date.now() - globalThis.__D1_SNAPSHOT_CACHE__.ts < CACHE_TTL_MS
  ) {
    return globalThis.__D1_SNAPSHOT_CACHE__.data
  }

  const disk = readDiskSnapshot()
  if (disk) {
    globalThis.__D1_SNAPSHOT_CACHE__ = { ts: Date.now(), data: disk }
    return disk
  }

  const { localDataPath } = getD1Config()
  let data
  if (localDataPath) {
    data = loadFromLocalPath(localDataPath)
  } else {
    const [posts, cfgRows] = await Promise.all([
      d1QueryHttp(
        'SELECT id, slug, title, type, status, category, tags, summary, content_md, content_format, publish_date, publish_timestamp, last_edited_date, page_cover, page_cover_thumbnail, page_icon, password, full_width, ext, sort_order FROM posts ORDER BY publish_timestamp DESC'
      ),
      d1QueryHttp('SELECT key, value FROM site_config')
    ])
    const siteConfig = {}
    for (const row of cfgRows) {
      try {
        siteConfig[row.key] = JSON.parse(row.value)
      } catch {
        siteConfig[row.key] = row.value
      }
    }
    data = { posts, siteConfig }
  }

  globalThis.__D1_SNAPSHOT_CACHE__ = { ts: Date.now(), data }
  writeDiskSnapshot(data)
  return data
}
