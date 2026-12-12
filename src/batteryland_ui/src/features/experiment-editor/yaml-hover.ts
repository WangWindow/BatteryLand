import { hoverTooltip } from "@codemirror/view"
import { type HoverCatalog, hoverAt } from "./hover"

/** Hover documentation for the field or value under the pointer. */
export function configHover(catalog: HoverCatalog) {
  return hoverTooltip(
    (view, pos) => {
      const info = hoverAt(view.state.doc.toString(), pos, catalog)
      if (!info) return null
      return {
        pos: info.from,
        end: info.to,
        above: true,
        create: () => {
          const dom = document.createElement("div")
          dom.className = "cm-config-hover"
          const title = document.createElement("div")
          title.className = "cm-config-hover-title"
          title.textContent = info.title
          const body = document.createElement("div")
          body.className = "cm-config-hover-body"
          body.textContent = info.body
          dom.append(title, body)
          return { dom }
        },
      }
    },
    { hoverTime: 300 },
  )
}
