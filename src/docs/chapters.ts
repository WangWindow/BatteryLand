import Slugger from "github-slugger"
import type { Root } from "mdast"
import { gfmToMarkdown } from "mdast-util-gfm"
import { toMarkdown } from "mdast-util-to-markdown"
import { toString as plainText } from "mdast-util-to-string"
import { visit } from "unist-util-visit"
import { type GuidePage, guideLink, guideParent } from "../contracts/http/guide"

export interface Chapter extends GuidePage {
  text: string
  links: { id: string; file?: string; url: string }[]
  order: Set<string>
  manual: Root
}

/** A directory owns the order of its immediate children, regardless of module discovery order. */
export function orderedPages(pages: Map<string, Chapter>, strict = true) {
  const start = pages.get("")
  if (!start) throw new Error("缺少 docs/index.md 或 docs/index.mdx")
  const children = new Map<string, Chapter[]>()
  for (const page of pages.values()) {
    if (strict)
      for (const target of page.links) {
        const linked = pages.get(target.id)
        if (!linked || (target.file && linked.file !== target.file))
          throw new Error(`文档链接不存在 · ${page.file} → ${target.url}`)
      }
    if (!page.id) continue
    const parent = guideParent(page.id)
    if (strict && !pages.has(parent)) throw new Error(`文档缺少父目录首页 · ${page.file}`)
    const siblings = children.get(parent) ?? []
    siblings.push(page)
    children.set(parent, siblings)
  }
  const sorted: Chapter[] = []
  function add(page: Chapter) {
    sorted.push(page)
    const rank = new Map([...page.order].map((id, i) => [id, i]))
    const siblings = children.get(page.id) ?? []
    siblings.sort(
      (a, b) =>
        (rank.get(a.id) ?? rank.size) - (rank.get(b.id) ?? rank.size) ||
        a.id.localeCompare(b.id, "en", { numeric: true }),
    )
    for (const child of siblings) add(child)
  }
  add(start)
  return sorted
}

/** A page and its headings have local URLs, but a single downloaded file has one global slug namespace. */
export function manualText(pages: Chapter[], imagePaths?: ReadonlyMap<string, string>) {
  const ordered = structuredClone(pages)
  const global = new Slugger()
  const anchors = new Map<string, string>()
  for (const page of ordered) {
    const local = new Slugger()
    const level = page.id ? page.id.split("/").length : 0
    visit(page.manual, "heading", (node) => {
      const text = plainText(node, { includeImageAlt: false })
      const target = `#${global.slug(text)}`
      const chapter = guideLink(page.id)
      if (node.depth === 1 && !anchors.has(chapter)) anchors.set(chapter, target)
      anchors.set(guideLink(page.id, local.slug(text)), target)
      node.depth = Math.min(6, node.depth + level) as typeof node.depth
    })
  }
  const chapters = ordered.map((page) => {
    visit(page.manual, ["link", "definition", "image"], (node) => {
      if (node.type !== "link" && node.type !== "definition" && node.type !== "image") return
      const path = imagePaths?.get(node.url)
      if (path) {
        node.url = path
        return
      }
      if (!node.url.startsWith("#docs/")) return
      const target = anchors.get(node.url)
      if (!target) throw new Error(`文档标题不存在 · ${page.file} → ${decodeURIComponent(node.url)}`)
      node.url = target
    })
    return toMarkdown(page.manual, { extensions: [gfmToMarkdown()] }).trim()
  })
  return `${chapters.join("\n\n")}\n`
}
