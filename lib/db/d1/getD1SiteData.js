import BLOG from '@/blog.config'
import { siteConfig } from '@/lib/config'
import { getAllCategories } from '@/lib/db/notion/getAllCategories'
import { getAllTags } from '@/lib/db/notion/getAllTags'
import { formatDateFmt } from '@/lib/utils/formatDate'
const checkStartWithHttp = str => /^https?:\/\//i.test(String(str || ''))
import { fetchD1Snapshot } from './d1Client'

function safeJsonParse(val, fallback) {
  if (val === null || val === undefined) return fallback
  if (typeof val === 'object') return val
  try {
    return JSON.parse(val)
  } catch {
    return fallback
  }
}

function normalizeRowToPost(row, tagColorMap, includeContent = false) {
  const tags = Array.isArray(row.tags) ? row.tags : safeJsonParse(row.tags, [])
  const extObj = safeJsonParse(row.ext, {})
  const slug = String(row.slug || '').replace(/^\/+/, '')
  const publishDateTs = Number(row.publish_timestamp || 0) || (row.publish_date ? new Date(row.publish_date).getTime() : Date.now())
  const normalizeYmd = d => {
    const m = String(d || '').match(/^(\d{4})-(\d{1,2})-(\d{1,2})/)
    return m ? `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : ''
  }
  const publishDay = normalizeYmd(row.publish_date) || formatDateFmt(publishDateTs, 'yyyy-MM-dd')
  const lastEditedDate = row.last_edited_date || new Date(publishDateTs).toISOString()
  const lastEditedDay = formatDateFmt(lastEditedDate, 'yyyy-MM-dd')

  const tagItems = tags.map(name => ({
    name,
    color: tagColorMap[name] || 'gray'
  }))

  const href = checkStartWithHttp(slug) ? slug : '/' + slug

  const post = {
    id: row.id,
    title: row.title || '',
    type: row.type || 'Post',
    status: row.status || 'Published',
    category: row.category || '',
    tags,
    tagItems,
    summary: row.summary || '',
    slug,
    href,
    target: checkStartWithHttp(slug) ? '_blank' : '_self',
    date: extObj?.date
      ? {
          ...extObj.date,
          start_date: normalizeYmd(extObj.date.start_date) || publishDay,
          ...(extObj.date.end_date ? { end_date: normalizeYmd(extObj.date.end_date) || extObj.date.end_date } : {})
        }
      : { start_date: publishDay },
    publishDate: publishDateTs,
    publishDay,
    lastEditedDate,
    lastEditedDay,
    pageCover: row.page_cover || row.page_cover_thumbnail || '',
    pageCoverThumbnail: row.page_cover_thumbnail || row.page_cover || '',
    pageIcon: row.page_icon || '',
    password: row.password || '',
    fullWidth: Boolean(row.full_width),
    ext: extObj?.ext || extObj || {},
    comment: true
  }

  if (includeContent) {
    post.content_md = row.content_md || ''
    post.content_format = row.content_format || 'markdown'
  }

  return post
}

function getLatestPosts(allPages, latestPostCount = 6) {
  const allPosts = allPages.filter(
    page => page.type === 'Post' && page.status === 'Published'
  )
  return [...allPosts]
    .sort((a, b) => {
      const dateA = new Date(a?.lastEditedDate || a?.publishDate)
      const dateB = new Date(b?.lastEditedDate || b?.publishDate)
      return dateB - dateA
    })
    .slice(0, latestPostCount)
}

function getNavPages(allPages) {
  return allPages
    .filter(post => post && post?.slug && post?.type === 'Post' && post?.status === 'Published')
    .map(post => ({
      id: post.id,
      title: post.title || '',
      pageCoverThumbnail: post.pageCoverThumbnail || '',
      category: post.category || null,
      tags: post.tags || null,
      summary: post.summary || null,
      slug: post.slug,
      href: post.href,
      pageIcon: post.pageIcon || '',
      lastEditedDate: post.lastEditedDate,
      publishDate: post.publishDate,
      publishDay: post.publishDay,
      ext: post.ext || {}
    }))
}

export async function getD1SiteData({ from = 'd1', includeContent = false } = {}) {
  const { posts: rawPosts, siteConfig: cfg } = await fetchD1Snapshot()

  const NOTION_CONFIG = cfg?.NOTION_CONFIG || {}
  const categoryColorMap = cfg?.categoryColors || {}
  const tagColorMap = cfg?.tagColors || {}

  const allMapped = rawPosts.map(r => normalizeRowToPost(r, tagColorMap, includeContent))

  let postCount = 0
  const allPages = allMapped.filter(post => {
    if (post?.type === 'Post' && post?.status === 'Published') {
      postCount++
    }
    return post && post?.slug && (post?.status === 'Published' || post?.status === 'Invisible')
  })

  if (siteConfig('POSTS_SORT_BY', null, NOTION_CONFIG) === 'date') {
    allPages.sort((a, b) => (b?.publishDate || 0) - (a?.publishDate || 0))
  }

  // Category & tag options with colors preserved
  const categorySchemaOptions = Object.entries(categoryColorMap).map(([name, color]) => ({
    name,
    value: name,
    color
  }))
  const seenCats = new Set(categorySchemaOptions.map(c => c.name))
  for (const p of allPages) {
    if (p.category && !seenCats.has(p.category)) {
      categorySchemaOptions.push({ name: p.category, value: p.category, color: 'gray' })
      seenCats.add(p.category)
    }
  }
  const categoryOptions = getAllCategories({
    allPages,
    categoryOptions: categorySchemaOptions
  })

  const tagSchemaOptions = Object.entries(tagColorMap).map(([name, color]) => ({
    name,
    value: name,
    color
  }))
  const seenTags = new Set(tagSchemaOptions.map(t => t.name))
  for (const p of allPages) {
    for (const t of p.tags || []) {
      if (t && !seenTags.has(t)) {
        tagSchemaOptions.push({ name: t, value: t, color: 'gray' })
        seenTags.add(t)
      }
    }
  }
  const tagOptions =
    getAllTags({
      allPages,
      tagOptions: tagSchemaOptions,
      NOTION_CONFIG
    }) ?? []

  const latestPost = allPages.find(p => p.type === 'Post' && p.status === 'Published')
  const latestDateCompact = (latestPost?.publishDay || '').replace(/-/g, '')
  const savedSiteInfo = cfg?.siteInfo || {}
  const siteInfo = {
    title: savedSiteInfo.title || siteConfig('TITLE', BLOG.TITLE, NOTION_CONFIG),
    description: latestDateCompact
      ? `更新时间： ${latestDateCompact}`
      : savedSiteInfo.description || siteConfig('DESCRIPTION', BLOG.DESCRIPTION, NOTION_CONFIG),
    pageCover: savedSiteInfo.pageCover || BLOG.HOME_BANNER_IMAGE || '/bg_image.jpg',
    icon: savedSiteInfo.icon || BLOG.BLOG_FAVICON || '/favicon.ico',
    link: savedSiteInfo.link || siteConfig('LINK', BLOG.LINK, NOTION_CONFIG)
  }

  const customNav = Array.isArray(cfg?.customNav) ? cfg.customNav : []
  const customMenu = Array.isArray(cfg?.customMenu) ? cfg.customMenu : []
  const notice = cfg?.notice || null
  const latestPosts = getLatestPosts(allPages, 6)
  const allNavPages = getNavPages(allPages)

  return {
    NOTION_CONFIG,
    notice,
    siteInfo,
    allPages,
    allNavPages,
    collection: [],
    collectionQuery: {},
    collectionId: null,
    collectionView: {},
    viewIds: [],
    block: {},
    schema: {},
    tagOptions,
    categoryOptions,
    rawMetadata: {},
    customNav,
    customMenu,
    postCount,
    pageIds: allPages.map(p => p.id),
    latestPosts
  }
}

export async function getD1PostContentByIdOrSlug(idOrSlug) {
  const { posts } = await fetchD1Snapshot()
  const clean = String(idOrSlug || '').replace(/^\/+/, '')
  return (
    posts.find(p => p.id === idOrSlug || p.slug === clean) || null
  )
}
