import { copyFileSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { type GuidePage, guideParent } from "../contracts/http/guide"
import { type Chapter, manualText, orderedPages } from "./chapters"
import { article, parseChapter } from "./parse"

const image = /\.(png|svg|webp|gif|jpe?g)$/i
const page = /(^|\/)index\.mdx?$/
const imageLink = (name: string) => `/api/guide/image?file=${encodeURIComponent(name)}`
interface Source {
  file: string
  version: string
}

function files(root: string) {
  const sources = new Map<string, Source>()
  const images = new Set<string>()
  function collect(dir: string) {
    for (const node of readdirSync(join(root, dir), { withFileTypes: true })) {
      if (node.isSymbolicLink() || node.name.startsWith(".")) continue
      const file = dir ? `${dir}/${node.name}` : node.name
      if (node.isDirectory()) {
        collect(file)
        continue
      }
      if (!node.isFile()) continue
      if (image.test(file)) {
        images.add(file)
        continue
      }
      if (!page.test(file)) continue
      const { size, ctimeNs, ino } = statSync(join(root, file), { bigint: true })
      if (sources.has(dir)) throw new Error(`同一目录只能有一个 index.md 或 index.mdx · ${file}`)
      if (size > 2_097_152n) throw new Error(`单页超过 2 MiB · ${file}`)
      sources.set(dir, { file, version: [ino, ctimeNs, size].join("-") })
    }
  }
  collect("")
  return { sources, images }
}

/** Loaded on the first request. Reparse changed chapters only, keeping a malformed page local to its entry. */
export class Guide {
  private root: string
  private pages = new Map<string, Chapter>()
  private images = new Set<string>()
  private articles = new WeakMap<Chapter, ReturnType<typeof article>>()
  constructor(directory: string) {
    this.root = resolve(directory)
  }

  private refresh() {
    const { sources, images } = files(this.root)
    const pages = new Map<string, Chapter>()
    const assetsChanged = images.size !== this.images.size || [...images].some((i) => !this.images.has(i))
    for (const [id, { file, version }] of sources) {
      const old = this.pages.get(id)
      if (old?.revision === version && old.file === file && !assetsChanged) {
        pages.set(id, old)
        continue
      }
      const path = join(this.root, file)
      if (realpathSync(path) !== path) throw new Error(`请勿在文档目录内使用符号链接 · ${file}`)
      const contents = readFileSync(path, "utf8")
      try {
        pages.set(
          id,
          parseChapter(file, version, contents, (name) => {
            if (!images.has(name)) throw new Error(`找不到文档内图片 · ${name}`)
            return imageLink(name)
          }),
        )
      } catch (error) {
        pages.set(id, {
          id,
          file,
          title: id.split("/").at(-1) || file,
          revision: version,
          error: `${file} · ${(error as Error).message}`,
          text: "",
          links: [],
          order: new Set(),
          manual: { type: "root", children: [] },
        })
      }
    }
    this.pages = pages
    this.images = images
  }

  index(text = false): GuidePage[] {
    this.refresh()
    return orderedPages(this.pages, false).map(({ id, file, revision, title, error, text: body }) => ({
      id,
      file,
      revision,
      title,
      error,
      ...(text && { text: body }),
    }))
  }

  read(id: string) {
    this.refresh()
    const chapter = this.pages.get(id)
    if (!chapter) return
    if (chapter.error) throw new Error(chapter.error)
    const cached = this.articles.get(chapter)
    if (cached) return cached
    const tree = article(chapter.manual)
    this.articles.set(chapter, tree)
    return tree
  }

  image(file: string) {
    if (!this.images.has(file)) this.refresh()
    if (!this.images.has(file)) return
    const path = join(this.root, file)
    if (realpathSync(path) !== path || !statSync(path).isFile()) return
    return path
  }

  manual() {
    this.refresh()
    for (const chapter of this.pages.values()) {
      if (chapter.error) throw new Error(chapter.error)
      if (chapter.id && !this.pages.has(guideParent(chapter.id)))
        throw new Error(`文档缺少父目录首页 · ${chapter.file}`)
    }
    return manualText(orderedPages(this.pages))
  }

  publish(dest: string) {
    let text = this.manual()
    const copy = (file: string) => {
      const out = join(dest, "docs", file)
      mkdirSync(dirname(out), { recursive: true })
      copyFileSync(join(this.root, file), out)
    }
    for (const chapter of this.pages.values()) copy(chapter.file)
    for (const name of this.images) {
      copy(name)
      text = text.replaceAll(imageLink(name), `docs/${name.split("/").map(encodeURIComponent).join("/")}`)
    }
    writeFileSync(join(dest, "README.md"), text)
  }
}
