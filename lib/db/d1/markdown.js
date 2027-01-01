import { Marked } from 'marked'

function stripHtmlTags(str) {
  return String(str || '').replace(/<[^>]+>/g, '').trim()
}

function escapeAttr(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/**
 * Render Markdown to HTML and extract NotionNext/Heo-compatible TOC and plain text.
 */
export function renderMarkdownPost(markdown) {
  const md = String(markdown || '')
  if (!md.trim()) {
    return { html: '', toc: [], plainText: '' }
  }

  const toc = []
  let headingCounter = 0

  const marked = new Marked({
    gfm: true,
    breaks: false
  })

  marked.use({
    renderer: {
      heading({ tokens, depth }) {
        const innerHtml = this.parser.parseInline(tokens)
        const plain = stripHtmlTags(innerHtml)
        const id = `mdh${headingCounter++}`
        if (depth >= 1 && depth <= 3) {
          const typeMap = {
            1: 'header',
            2: 'sub_header',
            3: 'sub_sub_header'
          }
          toc.push({
            id,
            type: typeMap[depth],
            text: plain,
            indentLevel: depth - 1
          })
        }
        return `<h${depth} id="${id}" data-id="${id}" class="notion-h notion-h${depth}">${innerHtml}</h${depth}>\n`
      },
      image({ href, title, text }) {
        const safeHref = escapeAttr(href || '')
        const safeAlt = escapeAttr(text || '')
        const titleAttr = title ? ` title="${escapeAttr(title)}"` : ''
        return `<figure class="notion-asset-wrapper notion-asset-wrapper-image"><img src="${safeHref}" alt="${safeAlt}"${titleAttr} loading="lazy" class="medium-zoom-image" />` +
          (text ? `<figcaption class="notion-asset-caption">${safeAlt}</figcaption>` : '') +
          `</figure>`
      },
      link({ href, title, tokens }) {
        const innerHtml = this.parser.parseInline(tokens)
        const safeHref = escapeAttr(href || '')
        const titleAttr = title ? ` title="${escapeAttr(title)}"` : ''
        const isExternal = /^https?:\/\//i.test(href || '')
        const extra = isExternal ? ' target="_blank" rel="noopener noreferrer"' : ''
        return `<a href="${safeHref}"${titleAttr}${extra} class="notion-link">${innerHtml}</a>`
      },
      code({ text, lang }) {
        const language = (lang || 'plaintext').trim().split(/\s+/)[0]
        const escaped = String(text || '')
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
        return `<div class="notion-code"><pre class="language-${escapeAttr(language)}"><code class="language-${escapeAttr(language)}">${escaped}</code></pre></div>\n`
      }
    }
  })

  const html = marked.parse(md)
  const plainText = markdownToPlainText(md)
  return { html, toc, plainText }
}

export function markdownToPlainText(md) {
  return String(md || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[#>*_`~|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}
