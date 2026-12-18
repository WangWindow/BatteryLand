import { guideLink } from "../../../contracts/http/guide"

import { useAddress } from "../../ui/address"

// Resume reading within this tab without persisting searches or changing the workbench preferences.
export const readingPosition = { id: "", top: 0 }

export function openGuide(id = readingPosition.id, heading = "") {
  const next = guideLink(id, heading)
  if (window.location.hash !== next) window.location.hash = next
}

export function useGuideLocation() {
  const address = useAddress()
  if (!address.startsWith("#docs/")) return
  const [id = "", heading = ""] = address.slice(6).split("#")
  try {
    return { id: decodeURIComponent(id), heading: decodeURIComponent(heading) }
  } catch {
    return { id: "", heading: "" }
  }
}
