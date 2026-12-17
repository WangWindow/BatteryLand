import { useEffect, useState } from "react"
import { defaultQuery, type FileQuery, type Library } from "../../contracts/http/data"
import { getPreference, setPreference } from "../ui/preferences"

interface View {
  sourceId: string
  page: "overview" | "files"
  query: FileQuery
}

function restore(key: string): View {
  const empty: View = { sourceId: "", page: "overview", query: defaultQuery }
  try {
    const saved: View | null = JSON.parse(getPreference(key) ?? "null")
    if (saved && (saved.page === "overview" || saved.page === "files") && typeof saved.query?.group === "string") {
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
  const page = hasSource ? view.page : "overview"
  const query =
    hasSource && (!view.query.group || source?.groups.some((group) => group.name === view.query.group))
      ? view.query
      : defaultQuery
  const id = source?.id ?? ""

  useEffect(() => {
    setPreference(key, JSON.stringify({ sourceId: id, page, query }))
  }, [key, id, page, query])

  function navigate(next: "overview" | "files", options: FileQuery = query, sourceId = id) {
    activate("")
    setView({ sourceId, page: next, query: options })
  }
  return { source, page, query, activeDocument, activate, navigate }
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
