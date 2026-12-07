import { readFile } from "node:fs/promises"
import { Marked, type Tokens } from "marked"
import type { Plugin } from "vite"

export type GuideHeading = { id: string; text: string; level: 2 | 3 }
export type GuidePageModule = { html: string; headings: GuideHeading[] }

/** Same slug rules the guide page used at runtime; anchors stay stable. */
function slugify(text: string): string {
  return text
    .trim()
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .replace(/\s+/g, "-")
}

class Slugger {
  private seen = new Set<string>()

  slug(text: string): string {
    const base = slugify(text)
    let id = base
    let counter = 2
    while (this.seen.has(id)) {
      id = `${base}-${counter}`
      counter += 1
    }
    this.seen.add(id)
    return id
  }
}

function escapeAttr(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;")
}

/**
 * Render one guide page to HTML at build time: headings carry ids for the
 * contents column and in-page anchors, tables get an overflow wrapper, images
 * link to the full-size asset. Authors keep writing plain markdown.
 */
export function renderGuidePage(markdown: string): GuidePageModule {
  const slugger = new Slugger()
  const headings: GuideHeading[] = []
  const marked = new Marked({ gfm: true })
  marked.use({
    renderer: {
      heading({ tokens, depth, text }: Tokens.Heading) {
        const content = this.parser.parseInline(tokens)
        if (depth !== 2 && depth !== 3) return `<h${depth}>${content}</h${depth}>`
        const id = slugger.slug(text)
        headings.push({ id, text, level: depth })
        return `<h${depth} id="${escapeAttr(id)}">${content}</h${depth}>`
      },
      image({ href, title, text }: Tokens.Image) {
        const label = text ? `打开原图：${text}` : "打开原图"
        const titleAttr = ` title="${escapeAttr(title ?? "打开原图")}"`
        return `<a class="guide-figure" href="${escapeAttr(href)}" target="_blank" rel="noreferrer"${titleAttr} aria-label="${escapeAttr(label)}"><img src="${escapeAttr(href)}" alt="${escapeAttr(text ?? "")}" loading="lazy"></a>`
      },
      link({ href, title, tokens }: Tokens.Link) {
        const content = this.parser.parseInline(tokens)
        const titleAttr = title ? ` title="${escapeAttr(title)}"` : ""
        if (/^https?:/i.test(href)) {
          return `<a href="${escapeAttr(href)}" target="_blank" rel="noopener noreferrer"${titleAttr}>${content}</a>`
        }
        return `<a href="${escapeAttr(href)}"${titleAttr}>${content}</a>`
      },
      table(token: Tokens.Table) {
        const renderCell = (cellToken: Tokens.TableCell, tag: "th" | "td") => {
          const content = this.parser.parseInline(cellToken.tokens)
          const align = cellToken.align ? ` style="text-align:${cellToken.align}"` : ""
          return `<${tag}${align}>${content}</${tag}>`
        }
        const head = `<thead><tr>${token.header.map((cell) => renderCell(cell, "th")).join("")}</tr></thead>`
        const body = `<tbody>${token.rows
          .map((row) => `<tr>${row.map((cell) => renderCell(cell, "td")).join("")}</tr>`)
          .join("")}</tbody>`
        return `<div class="guide-table"><table>${head}${body}</table></div>`
      },
    },
  })
  const html = marked.parse(markdown, { async: false })
  return { html, headings }
}

const GUIDE_FILE = /src[\\/]content[\\/]guide[\\/][\w-]+\.md$/

/** Vite plugin: `*.md?guide` becomes a { html, headings } module. */
export function guideMarkdownPlugin(): Plugin {
  return {
    name: "guide-markdown",
    enforce: "pre",
    async transform(_code, id) {
      const [file, query] = id.split("?")
      if (query !== "guide" || !GUIDE_FILE.test(file)) return null
      const markdown = await readFile(file, "utf8")
      return `export default ${JSON.stringify(renderGuidePage(markdown))}`
    },
  }
}
