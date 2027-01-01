#!/usr/bin/env node
/**
 * Export all existing posts and site metadata from the live NotionNext site's
 * __NEXT_DATA__ / _next/data/<buildId>/*.json endpoints, converting Notion
 * blockMap trees into Markdown and producing seed JSON + SQL files.
 *
 * Usage:
 *   node scripts/d1/export-from-live.js [--site https://www.maynor1024.live] [--out data/d1-seed] [--concurrency 12]
 */

const fs = require('fs')
const path = require('path')

const args = process.argv.slice(2)
function getArg(name, def) {
  const idx = args.indexOf(name)
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : def
}

const SITE_URL = getArg('--site', 'https://www.maynor1024.live').replace(/\/$/, '')
const OUT_DIR = path.resolve(getArg('--out', path.join(__dirname, '../../data/d1-seed')))
const CONCURRENCY = parseInt(getArg('--concurrency', '12'), 10)
const LOCAL_ALLPAGES = getArg('--allpages', '')

function unwrapBlock(entry) {
  if (!entry) return null
  let v = entry.value || entry
  if (v && v.value && v.value.id) v = v.value
  return v
}

function richTextToMarkdown(richText) {
  if (!Array.isArray(richText)) return ''
  return richText
    .map(seg => {
      if (!Array.isArray(seg) || seg.length === 0) return ''
      const rawText = seg[0]
      const decorators = seg[1]
      if (typeof rawText !== 'string') return ''
      if (!Array.isArray(decorators) || decorators.length === 0) {
        return rawText
      }
      // Inline equation
      const eq = decorators.find(d => d[0] === 'e')
      if (eq && eq[1]) {
        return `$${eq[1]}$`
      }
      // Inline date
      const dt = decorators.find(d => d[0] === 'd')
      if (dt && dt[1] && dt[1].start_date) {
        return dt[1].start_date
      }

      // Preserve leading/trailing whitespace outside emphasis markers
      const leadMatch = rawText.match(/^(\s*)/)
      const trailMatch = rawText.match(/(\s*)$/)
      const lead = leadMatch ? leadMatch[1] : ''
      const trail = trailMatch ? trailMatch[1] : ''
      let inner = rawText.trim()
      if (!inner) return rawText

      let isCode = false
      let link = null
      let bold = false
      let italic = false
      let strike = false

      for (const dec of decorators) {
        const type = dec[0]
        if (type === 'c') isCode = true
        else if (type === 'b') bold = true
        else if (type === 'i') italic = true
        else if (type === 's') strike = true
        else if (type === 'a' && dec[1]) link = dec[1]
      }

      if (isCode) {
        const ticks = inner.includes('`') ? '``' : '`'
        inner = `${ticks}${inner}${ticks}`
      } else {
        if (bold && italic) inner = `***${inner}***`
        else if (bold) inner = `**${inner}**`
        else if (italic) inner = `*${inner}*`
        if (strike) inner = `~~${inner}~~`
      }

      if (link) {
        inner = `[${inner}](${link})`
      }
      return lead + inner + trail
    })
    .join('')
}

function getBlockSourceUrl(block) {
  const src =
    block?.properties?.source?.[0]?.[0] ||
    block?.format?.display_source ||
    block?.properties?.link?.[0]?.[0] ||
    ''
  return src
}

function convertBlockMapToMarkdown(postId, blockMap, unknownTypes) {
  const blocks = blockMap?.block || {}
  const signedUrls = blockMap?.signed_urls || {}

  // Find root page block
  let root = unwrapBlock(blocks[postId])
  if (!root) {
    for (const k of Object.keys(blocks)) {
      const b = unwrapBlock(blocks[k])
      if (b && b.type === 'page') {
        root = b
        break
      }
    }
  }
  if (!root || !Array.isArray(root.content)) {
    return ''
  }

  const visited = new Set()

  function renderChildren(childIds, indent = '', inList = false) {
    if (!Array.isArray(childIds) || childIds.length === 0) return ''
    const out = []
    let numberedIndex = 0

    for (let idx = 0; idx < childIds.length; idx++) {
      const cid = childIds[idx]
      if (visited.has(cid)) continue
      const block = unwrapBlock(blocks[cid])
      if (!block || !block.type) continue
      visited.add(cid)

      if (block.type === 'numbered_list') {
        numberedIndex += 1
      } else {
        numberedIndex = 0
      }

      const rendered = renderBlock(block, indent, numberedIndex)
      if (rendered !== null && rendered !== undefined) {
        out.push(rendered)
      }
    }

    return out.join(inList ? '\n' : '\n\n')
  }

  function renderBlock(block, indent = '', numberedIndex = 1) {
    const t = block.type
    const titleMd = richTextToMarkdown(block.properties?.title)
    const captionMd = richTextToMarkdown(block.properties?.caption)
    const children = block.content || []

    switch (t) {
      case 'text': {
        let s = indent + titleMd
        if (children.length) {
          const sub = renderChildren(children, indent + '  ', false)
          if (sub) s += '\n\n' + sub
        }
        return s
      }
      case 'header':
        return `# ${titleMd}`
      case 'sub_header':
        return `## ${titleMd}`
      case 'sub_sub_header':
        return `### ${titleMd}`
      case 'bulleted_list': {
        let s = `${indent}- ${titleMd}`
        if (children.length) {
          const sub = renderChildren(children, indent + '  ', true)
          if (sub) s += '\n' + sub
        }
        return s
      }
      case 'numbered_list': {
        let s = `${indent}${numberedIndex}. ${titleMd}`
        if (children.length) {
          const sub = renderChildren(children, indent + '   ', true)
          if (sub) s += '\n' + sub
        }
        return s
      }
      case 'to_do': {
        const checked = block.properties?.checked?.[0]?.[0] === 'Yes'
        let s = `${indent}- [${checked ? 'x' : ' '}] ${titleMd}`
        if (children.length) {
          const sub = renderChildren(children, indent + '  ', true)
          if (sub) s += '\n' + sub
        }
        return s
      }
      case 'quote': {
        const lines = titleMd.split('\n').map(l => `${indent}> ${l}`).join('\n')
        if (children.length) {
          const sub = renderChildren(children, indent + '> ', false)
          return sub ? `${lines}\n${indent}>\n${sub}` : lines
        }
        return lines
      }
      case 'callout': {
        const icon = block.format?.page_icon || ''
        const prefix = icon && !icon.startsWith('http') ? `${icon} ` : ''
        const lines = (prefix + titleMd).split('\n').map(l => `${indent}> ${l}`).join('\n')
        if (children.length) {
          const sub = renderChildren(children, indent + '> ', false)
          return sub ? `${lines}\n${indent}>\n${sub}` : lines
        }
        return lines
      }
      case 'code': {
        const rawCode = (block.properties?.title || []).map(s => s[0] || '').join('')
        const langRaw = (block.properties?.language?.[0]?.[0] || '').toLowerCase()
        const langMap = { 'plain text': '', 'c++': 'cpp', 'c#': 'csharp', 'shell': 'bash' }
        const lang = langMap[langRaw] !== undefined ? langMap[langRaw] : langRaw.replace(/\s+/g, '')
        const fence = rawCode.includes('```') ? '````' : '```'
        let s = `${fence}${lang}\n${rawCode}\n${fence}`
        if (captionMd) s += `\n*${captionMd}*`
        return s
      }
      case 'divider':
        return '---'
      case 'image': {
        const url = signedUrls[block.id] || getBlockSourceUrl(block)
        if (!url) return ''
        const alt = captionMd.replace(/[\[\]]/g, '')
        return `![${alt}](${url})`
      }
      case 'bookmark': {
        const url = block.properties?.link?.[0]?.[0] || getBlockSourceUrl(block)
        const label = titleMd || url
        return url ? `[${label}](${url})` : titleMd
      }
      case 'embed':
      case 'video':
      case 'audio':
      case 'file':
      case 'pdf': {
        const url = signedUrls[block.id] || getBlockSourceUrl(block)
        const label = captionMd || titleMd || url
        return url ? `[${label}](${url})` : ''
      }
      case 'equation': {
        const expr = (block.properties?.title || []).map(s => s[0] || '').join('')
        return `$$\n${expr}\n$$`
      }
      case 'toggle': {
        const sub = renderChildren(children, '', false)
        return `<details>\n<summary>${titleMd}</summary>\n\n${sub}\n\n</details>`
      }
      case 'table': {
        const colOrder = block.format?.table_block_column_order || []
        const rows = []
        for (const rowId of children) {
          const rowBlock = unwrapBlock(blocks[rowId])
          if (!rowBlock || rowBlock.type !== 'table_row') continue
          const props = rowBlock.properties || {}
          const cols = colOrder.length ? colOrder : Object.keys(props)
          const cells = cols.map(c =>
            richTextToMarkdown(props[c]).replace(/\|/g, '\\|').replace(/\n/g, '<br>')
          )
          rows.push(cells)
        }
        if (rows.length === 0) return ''
        const header = '| ' + rows[0].join(' | ') + ' |'
        const sep = '| ' + rows[0].map(() => '---').join(' | ') + ' |'
        const body = rows.slice(1).map(r => '| ' + r.join(' | ') + ' |')
        return [header, sep, ...body].join('\n')
      }
      case 'column_list':
      case 'column':
      case 'transclusion_container':
      case 'transclusion_reference': {
        return renderChildren(children, indent, false)
      }
      case 'table_of_contents':
        return ''
      case 'page':
      case 'link_to_page':
        return titleMd ? `**${titleMd}**` : ''
      default: {
        unknownTypes[t] = (unknownTypes[t] || 0) + 1
        if (titleMd) return titleMd
        if (children.length) return renderChildren(children, indent, false)
        return ''
      }
    }
  }

  return renderChildren(root.content, '', false).replace(/\n{3,}/g, '\n\n').trim()
}

async function fetchJson(url, retries = 3) {
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0 NotionNext-D1-Exporter' }
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return await res.json()
    } catch (e) {
      if (i === retries - 1) throw e
      await new Promise(r => setTimeout(r, 400 * (i + 1)))
    }
  }
}

async function fetchHtmlNextData(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 NotionNext-D1-Exporter' }
  })
  const html = await res.text()
  const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/)
  if (!m) throw new Error(`No __NEXT_DATA__ found at ${url}`)
  return JSON.parse(m[1])
}

function sqlEscape(val) {
  if (val === null || val === undefined) return 'NULL'
  if (typeof val === 'number') return String(val)
  return "'" + String(val).replace(/'/g, "''") + "'"
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  console.log(`[export] Fetching site metadata from ${SITE_URL}...`)

  // Fetch /page/1 (which contains allPages in NotionNext's 404/page props) and /
  const homeNext = await fetchHtmlNextData(`${SITE_URL}/`)
  const buildId = homeNext.buildId
  const homeProps = homeNext.props.pageProps
  console.log(`[export] buildId=${buildId}, postCount=${homeProps.postCount}`)

  let allPages
  if (LOCAL_ALLPAGES && fs.existsSync(LOCAL_ALLPAGES)) {
    allPages = JSON.parse(fs.readFileSync(LOCAL_ALLPAGES, 'utf8'))
    console.log(`[export] Loaded ${allPages.length} pages from ${LOCAL_ALLPAGES}`)
  } else {
    const p1Next = await fetchHtmlNextData(`${SITE_URL}/page/1`)
    allPages = p1Next.props.pageProps.allPages || homeProps.allNavPages || []
    console.log(`[export] Loaded ${allPages.length} pages from /page/1`)
  }

  // Build site_config payload
  const categoryColors = {}
  for (const c of homeProps.categoryOptions || []) {
    if (c.name) categoryColors[c.name] = c.color || 'gray'
  }
  const tagColors = {}
  for (const t of homeProps.tagOptions || []) {
    if (t.name) tagColors[t.name] = t.color || 'gray'
  }
  const siteConfigData = {
    siteInfo: homeProps.siteInfo || {},
    NOTION_CONFIG: homeProps.NOTION_CONFIG || {},
    categoryColors,
    tagColors,
    customNav: homeProps.customNav || [],
    customMenu: homeProps.customMenu || [],
    notice: homeProps.notice || null
  }

  const results = []
  const failures = []
  const unknownTypes = {}
  let completed = 0

  const queue = [...allPages]
  async function worker() {
    while (queue.length > 0) {
      const item = queue.shift()
      const slug = (item.slug || '').replace(/^\//, '')
      const encodedSlug = slug.split('/').map(encodeURIComponent).join('/')
      const dataUrl = `${SITE_URL}/_next/data/${buildId}/${encodedSlug}.json`
      try {
        let post = item
        let blockMap = null
        try {
          const json = await fetchJson(dataUrl, 2)
          post = json?.pageProps?.post || item
          blockMap = post.blockMap
        } catch (liveErr) {
          // Fallback to public Notion page chunk if live static route returned 404
          const notionRes = await fetch('https://www.notion.so/api/v3/loadPageChunk', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0' },
            body: JSON.stringify({
              pageId: item.id,
              limit: 100,
              cursor: { stack: [] },
              chunkNumber: 0,
              verticalColumns: false
            })
          })
          if (!notionRes.ok) throw liveErr
          const notionJson = await notionRes.json()
          blockMap = notionJson?.recordMap
          if (!blockMap?.block) throw liveErr
        }
        const md = convertBlockMapToMarkdown(post.id || item.id, blockMap, unknownTypes)

        results.push({
          id: post.id || item.id,
          slug,
          title: post.title || item.title || '',
          type: post.type || item.type || 'Post',
          status: post.status || item.status || 'Published',
          category: post.category || item.category || '',
          tags: Array.isArray(post.tags) ? post.tags : Array.isArray(item.tags) ? item.tags : [],
          summary: post.summary || item.summary || '',
          content_md: md,
          content_format: 'markdown',
          publish_date: post.publishDay || item.publishDay || post.date?.start_date || '',
          publish_timestamp: Number(post.publishDate || item.publishDate || 0),
          last_edited_date: post.lastEditedDate || item.lastEditedDate || '',
          page_cover: post.pageCover || item.pageCover || '',
          page_cover_thumbnail: post.pageCoverThumbnail || item.pageCoverThumbnail || '',
          page_icon: post.pageIcon || item.pageIcon || '',
          password: post.password || item.password || '',
          full_width: post.fullWidth ? 1 : 0,
          ext: {
            date: post.date || item.date || null,
            ext: post.ext || item.ext || {}
          }
        })
      } catch (err) {
        failures.push({ id: item.id, slug, title: item.title, error: String(err.message || err) })
      }
      completed++
      if (completed % 100 === 0 || completed === allPages.length) {
        console.log(`[export] Progress: ${completed}/${allPages.length} (failures: ${failures.length})`)
      }
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()))

  // Sort results by publish_timestamp DESC
  results.sort((a, b) => (b.publish_timestamp || 0) - (a.publish_timestamp || 0))

  const emptyBody = results.filter(r => !r.content_md || r.content_md.trim().length < 20)
  const report = {
    exportedAt: new Date().toISOString(),
    siteUrl: SITE_URL,
    buildId,
    totalInput: allPages.length,
    exportedCount: results.length,
    failureCount: failures.length,
    emptyOrShortBodyCount: emptyBody.length,
    unknownBlockTypes: unknownTypes,
    failures,
    emptyOrShortBodies: emptyBody.map(r => ({ slug: r.slug, title: r.title, len: r.content_md.length }))
  }

  fs.writeFileSync(path.join(OUT_DIR, 'posts.json'), JSON.stringify(results, null, 2))
  fs.writeFileSync(path.join(OUT_DIR, 'site_config.json'), JSON.stringify(siteConfigData, null, 2))
  fs.writeFileSync(path.join(OUT_DIR, 'export-report.json'), JSON.stringify(report, null, 2))

  // Also emit SQL seed file for wrangler d1 execute
  const sqlLines = []
  for (const [k, v] of Object.entries(siteConfigData)) {
    sqlLines.push(
      `INSERT OR REPLACE INTO site_config (key, value, updated_at) VALUES (${sqlEscape(k)}, ${sqlEscape(JSON.stringify(v))}, datetime('now'));`
    )
  }
  for (const p of results) {
    sqlLines.push(
      `INSERT OR REPLACE INTO posts (id, slug, title, type, status, category, tags, summary, content_md, content_format, publish_date, publish_timestamp, last_edited_date, page_cover, page_cover_thumbnail, page_icon, password, full_width, ext, updated_at) VALUES (${sqlEscape(p.id)}, ${sqlEscape(p.slug)}, ${sqlEscape(p.title)}, ${sqlEscape(p.type)}, ${sqlEscape(p.status)}, ${sqlEscape(p.category)}, ${sqlEscape(JSON.stringify(p.tags))}, ${sqlEscape(p.summary)}, ${sqlEscape(p.content_md)}, ${sqlEscape(p.content_format)}, ${sqlEscape(p.publish_date)}, ${sqlEscape(p.publish_timestamp)}, ${sqlEscape(p.last_edited_date)}, ${sqlEscape(p.page_cover)}, ${sqlEscape(p.page_cover_thumbnail)}, ${sqlEscape(p.page_icon)}, ${sqlEscape(p.password)}, ${sqlEscape(p.full_width)}, ${sqlEscape(JSON.stringify(p.ext))}, datetime('now'));`
    )
  }
  fs.writeFileSync(path.join(OUT_DIR, 'seed-existing.sql'), sqlLines.join('\n') + '\n')

  console.log('[export] Done!', JSON.stringify({
    exportedCount: results.length,
    failureCount: failures.length,
    emptyOrShortBodyCount: emptyBody.length,
    unknownBlockTypes: unknownTypes
  }))
}

main().catch(err => {
  console.error(err)
  process.exit(1)
})
