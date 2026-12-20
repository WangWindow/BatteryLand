import type { Root } from "mdast"
import { toHast } from "mdast-util-to-hast"
import { toString as plainText } from "mdast-util-to-string"
import rehypeSlug from "rehype-slug"
import remarkGfm from "remark-gfm"
import remarkMdx from "remark-mdx"
import remarkParse from "remark-parse"
import { unified } from "unified"
import { SKIP, visit } from "unist-util-visit"
import { guideEnvironment, isPage } from "../client/workbench/pages"
import { guideLink, guideParent } from "../contracts/http/guide"
import type { Chapter } from "./chapters"

const markdown = unified().use(remarkParse).use(remarkGfm)
const mdx = markdown().use(remarkMdx)
const origin = "https://docs.local"

export function parseChapter(
  file: string,
  revision: string,
  contents: string,
  imageUrl: (file: string) => string,
): Chapter {
  const tree = (file.endsWith(".mdx") ? mdx : markdown).parse(contents)
  const id = file.slice(0, Math.max(0, file.lastIndexOf("/")))
  const heading = tree.children.find((n) => n.type === "heading" && n.depth === 1)
  const title = heading && plainText(heading).trim()
  if (!title) throw new Error("文档缺少一级标题")
  const order = new Set<string>()
  const links: Chapter["links"] = []
  const base = new URL(file.split("/").map(encodeURIComponent).join("/"), origin)
  const images = new Set<string>()
  const definitions = new Map<string, string>()
  visit(tree, "imageReference", (node) => {
    images.add(node.identifier)
  })

  // Convert only the supported declarative MDX control. Never compile expressions or import modules.
  visit(tree, (node, index, parent) => {
    if (node.type === "html")
      throw new Error(`请使用 Markdown 语法，不支持原始 HTML · 第 ${node.position?.start.line} 行`)
    if (!node.type.startsWith("mdx")) return
    const page =
      (node.type === "mdxJsxFlowElement" || node.type === "mdxJsxTextElement") &&
      node.name === "OpenPage" &&
      node.attributes.length === 1
        ? node.attributes[0]
        : undefined
    if (
      !parent ||
      index === undefined ||
      !page ||
      page.type !== "mdxJsxAttribute" ||
      page.name !== "page" ||
      typeof page.value !== "string" ||
      (page.value !== "runs" && !isPage(page.value) && !guideEnvironment(page.value)) ||
      !("children" in node) ||
      node.children.some((n) => n.type !== "text" && n.type !== "paragraph")
    )
      throw new Error(`动态 MDX 仅支持带固定 page 和文字的 OpenPage · 第 ${node.position?.start.line} 行`)
    const label = plainText(node).trim()
    if (!label) throw new Error("OpenPage 缺少按钮文字")
    const control = {
      type: "text" as const,
      value: label,
      data: {
        hName: "open-page",
        hProperties: { page: page.value === "runs" ? "experiments" : page.value },
        hChildren: [{ type: "text" as const, value: label }],
      },
    }
    parent.children[index] = node.type === "mdxJsxFlowElement" ? { type: "paragraph", children: [control] } : control
    return SKIP
  })
  visit(tree, ["link", "definition", "image"], (node) => {
    if (node.type !== "link" && node.type !== "definition" && node.type !== "image") return
    const image = node.type === "image" || (node.type === "definition" && images.has(node.identifier))
    if (!image && /^https:\/\//i.test(node.url)) return
    const target = new URL(node.url, base)
    if (target.origin !== origin || target.search) throw new Error(`不支持的文档地址 · ${node.url}`)
    const filename = decodeURIComponent(target.pathname).slice(1)
    if (image) {
      node.url = imageUrl(filename)
      return
    }
    const path = filename.replace(/(^|\/)index\.mdx?$/, "").replace(/\/$/, "")
    links.push({ id: path, file: /(^|\/)index\.mdx?$/.test(filename) ? filename : undefined, url: node.url })
    if (node.type === "definition") definitions.set(node.identifier, path)
    node.url = guideLink(path, decodeURIComponent(target.hash.slice(1)))
  })
  // Only the first link of a top-level list item orders a direct child.
  for (const node of tree.children) {
    if (node.type !== "list") continue
    for (const item of node.children) {
      const first = item.children[0]
      const link = first?.type === "paragraph" ? first.children[0] : undefined
      const path =
        link?.type === "link" && link.url.startsWith("#docs/")
          ? decodeURIComponent(link.url.slice(6).split("#", 1)[0] ?? "")
          : link?.type === "linkReference"
            ? definitions.get(link.identifier)
            : undefined
      if (path && guideParent(path) === id && path !== id) order.add(path)
    }
  }
  const parts: string[] = []
  visit(tree, (node) => {
    if (node.type === "text" || node.type === "code" || node.type === "inlineCode") parts.push(node.value)
    delete node.position
  })
  return { id, file, revision, title, text: parts.join("\n"), manual: tree, links, order }
}

/** The wire representation contains Markdown elements and escaped text, never executable MDX. */
export function article(source: Root) {
  const tree = toHast(source)
  if (tree.type !== "root") throw new Error("无效的页面结构")
  rehypeSlug()(tree)
  return tree
}
