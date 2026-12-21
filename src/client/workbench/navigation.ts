import { Blocks, Box, ChartNoAxesCombined, ChartScatter, Files, FlaskConical, Layers3, Network } from "lucide-react"
import { createContext, useContext, useEffect, useState } from "react"
import { defaultQuery, type FileQuery, type Library } from "../../contracts/http/data"
import { getPreference, setPreference } from "../ui/preferences"
import { isPage, type Page } from "./pages"

export { isPage, type Page, pages } from "./pages"

/** Resource pickers inside a page are a fallback when the persistent navigator is hidden. */
export const ResourceSidebar = createContext(false)
export const useResourceSidebar = () => useContext(ResourceSidebar)

export const sections = {
  overview: { label: "概览", title: "数据概览", icon: ChartNoAxesCombined },
  files: { label: "目录", title: "电池目录", icon: Files },
  datasets: { label: "数据集", title: "数据集与划分", icon: Layers3 },
  studies: { label: "域分析", title: "域差异分析", icon: ChartScatter },
  experiments: { label: "实验", title: "实验", icon: FlaskConical },
  federation: { label: "联邦", title: "联邦学习", icon: Network },
  components: { label: "组件", title: "组件库", icon: Blocks },
  models: { label: "模型", title: "模型库", icon: Box },
}

interface View {
  sourceId: string
  page: Page
  versionId?: string
  query: FileQuery
}

function restore(key: string): View {
  const empty: View = { sourceId: "", page: "overview", query: defaultQuery }
  try {
    const saved: View | null = JSON.parse(getPreference(key) ?? "null")
    if (saved && String(saved.page) === "runs") saved.page = "experiments"
    if (saved && isPage(saved.page) && typeof saved.query?.group === "string") {
      return { ...saved, query: { ...defaultQuery, ...saved.query } }
    }
  } catch {
    // A damaged preference must not block access to the library.
  }
  return empty
}

/** Only persist navigation. Local file contents never enter browser storage. */
export function useNavigation(library: Library) {
  const key = `view.${library.instance}`
  const [view, setView] = useState(() => restore(key))
  const [activeDocument, activate] = useState("")
  const source = library.sources.find((source) => source.id === view.sourceId) ?? library.sources[0]
  const hasSource = source?.id === view.sourceId
  const page = view.page === "files" && !hasSource ? "overview" : view.page
  const query =
    hasSource && (!view.query.group || source?.groups.some((group) => group.name === view.query.group))
      ? view.query
      : defaultQuery
  const id = source?.id ?? ""

  useEffect(() => {
    setPreference(key, JSON.stringify({ sourceId: id, page, query, versionId: view.versionId }))
  }, [key, id, page, query, view.versionId])

  function navigate(next: View["page"], options: FileQuery = query, sourceId = id, versionId = view.versionId) {
    activate("")
    setView({ sourceId, page: next, query: options, versionId })
  }
  return { source, page, query, versionId: view.versionId, activeDocument, activate, navigate }
}

export function useNarrowWindow() {
  const [media] = useState(() => window.matchMedia("(max-width: 704px)"))
  const [narrow, setNarrow] = useState(media.matches)
  useEffect(() => {
    const update = () => setNarrow(media.matches)
    media.addEventListener("change", update)
    return () => media.removeEventListener("change", update)
  }, [media])
  return narrow
}

/** Keep saved object references separate for each library and browser origin. */
export function useSelection(
  instance: string,
  kind: "split" | "study" | "experiment" | "simulation" | "model" | "component",
) {
  const key = `focus.${instance}.${kind}`
  const [id, setId] = useState(() => {
    const value = getPreference(key)
    if (!value) return ""
    const identifier = /^[a-f0-9-]{36}$/
    if (kind === "component") return /^[^/\p{Cc}]{1,128}\/[^/\p{Cc}]{1,128}$/u.test(value) ? value : ""
    if (kind === "model") {
      if (value === "onnx" || value === "weights:") return value
      if (value.startsWith("weights:") && identifier.test(value.slice("weights:".length))) return value
    }
    return identifier.test(value) ? value : ""
  })
  useEffect(() => {
    setPreference(key, id)
  }, [key, id])
  return [id, setId] as const
}
