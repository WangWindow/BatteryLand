import { copyFileSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { type GuidePage, guideParent } from "../contracts/http/guide"
import { type Chapter, manualText, orderedPages } from "./chapters"
import { article, parseChapter } from "./parse"

const image = /\.(png|svg|webp|gif|jpe?g)$/i
const page = /(^|\/)index\.mdx?$/
const imageLink = (name: string, version: string) => `/api/guide/image?file=${encodeURIComponent(name)}&v=${version}`
type CachedChapter = Chapter & { assets: Map<string, string | undefined> }
interface Source {
  file: string
  version: string
}

function files(root: string) {
  const sources = new Map<string, Source>()
  const images = new Map<string, string>()
  function collect(dir: string) {
    for (const node of readdirSync(join(root, dir), { withFileTypes: true })) {
      if (node.isSymbolicLink() || node.name.startsWith(".") || node.name.includes("\\")) continue
      const file = dir ? `${dir}/${node.name}` : node.name
      if (node.isDirectory()) {
        collect(file)
        continue
      }
      if (!node.isFile() || (!image.test(file) && !page.test(file))) continue
      const { size, ctimeNs, ino } = statSync(join(root, file), { bigint: true })
      const version = [ino, ctimeNs, size].join("-")
      if (image.test(file)) {
        images.set(file, version)
        continue
      }
      if (sources.has(dir)) throw new Error(`同一目录只能有一个 index.md 或 index.mdx · ${file}`)
      if (size > 2_097_152n) throw new Error(`单页超过 2 MiB · ${file}`)
      sources.set(dir, { file, version })
    }
  }
  collect("")
  return { sources, images }
}

/** Loaded on the first request. Reparse changed chapters only, keeping a malformed page local to its entry. */
export class Guide {
  private root: string
  private pages = new Map<string, CachedChapter>()
  private images = new Map<string, string>()
  private articles = new WeakMap<Chapter, ReturnType<typeof article>>()
  constructor(directory: string) {
    this.root = resolve(directory)
  }

  private refresh() {
    const { sources, images } = files(this.root)
    const pages = new Map<string, CachedChapter>()
    for (const [id, { file, version }] of sources) {
      const old = this.pages.get(id)
      if (
        old?.revision === version &&
        old.file === file &&
        [...old.assets].every(([name, v]) => images.get(name) === v)
      ) {
        pages.set(id, old)
        continue
      }
      const path = join(this.root, file)
      if (realpathSync(path) !== path) throw new Error(`请勿在文档目录内使用符号链接 · ${file}`)
      const contents = readFileSync(path, "utf8")
      const assets = new Map<string, string | undefined>()
      try {
        const chapter = parseChapter(file, version, contents, (name) => {
          const asset = images.get(name)
          assets.set(name, asset)
          if (!asset) throw new Error(`找不到文档内图片 · ${name}`)
          return imageLink(name, asset)
        })
        pages.set(id, { ...chapter, assets })
      } catch (error) {
        pages.set(id, {
          id,
          file,
          assets,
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
      revision: [revision, ...(this.pages.get(id)?.assets.values() ?? [])].join(":"),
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

  private chapters() {
    this.refresh()
    for (const chapter of this.pages.values()) {
      if (chapter.error) throw new Error(chapter.error)
      if (chapter.id && !this.pages.has(guideParent(chapter.id)))
        throw new Error(`文档缺少父目录首页 · ${chapter.file}`)
    }
    return orderedPages(this.pages)
  }

  manual() {
    return manualText(this.chapters())
  }

  /** Use the same relative paths for the release and the downloadable manual. */
  offline() {
    const pages = this.chapters()
    const links = new Map<string, string>()
    const images = new Map<string, string>()
    for (const { assets } of this.pages.values()) {
      for (const [file, version] of assets) {
        if (!version || images.has(file)) continue
        const source = this.image(file)
        if (!source) throw new Error(`找不到文档内图片 · ${file}`)
        images.set(file, source)
        links.set(imageLink(file, version), `docs/${file.split("/").map(encodeURIComponent).join("/")}`)
      }
    }
    return { text: manualText(pages, links), images }
  }

  publish(dest: string) {
    const { text, images } = this.offline()
    const copy = (file: string) => {
      const out = join(dest, "docs", file)
      mkdirSync(dirname(out), { recursive: true })
      copyFileSync(join(this.root, file), out)
    }
    for (const chapter of this.pages.values()) copy(chapter.file)
    for (const name of images.keys()) copy(name)
    writeFileSync(join(dest, "README.md"), text)
  }
}
