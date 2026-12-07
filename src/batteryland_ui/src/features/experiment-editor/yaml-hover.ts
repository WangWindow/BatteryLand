import { hoverTooltip } from "@codemirror/view"
import type { Component } from "../../api/types"
import { parameterInfoAt } from "./completion-items"

/** Hover documentation for a component parameter the cursor is on. */
export function configHover(components: Component[]) {
  return hoverTooltip(
    (view, pos) => {
      const info = parameterInfoAt(view.state.doc.toString(), pos, components)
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
          title.textContent = info.label
          const body = document.createElement("div")
          body.className = "cm-config-hover-body"
          body.textContent = info.info
          dom.append(title, body)
          return { dom }
        },
      }
    },
    { hoverTime: 300 },
  )
}
