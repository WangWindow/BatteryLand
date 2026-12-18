/** Ordered by the links in each parent page, with unlisted children following by folder name. */
export interface GuidePage {
  id: string
  file: string
  title: string
  revision: string
  text?: string
  error?: string
}

export const guideParent = (id: string) => id.slice(0, Math.max(0, id.lastIndexOf("/")))
export const guideLink = (id: string, heading = "") =>
  `#docs/${id.split("/").map(encodeURIComponent).join("/")}${heading ? `#${encodeURIComponent(heading)}` : ""}`
