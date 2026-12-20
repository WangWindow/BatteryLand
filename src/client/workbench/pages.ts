import { purposes } from "../../contracts/http/environments"

/** Shared between the workbench navigator and the MDX compiler. */
export const pages = [
  "overview",
  "files",
  "datasets",
  "studies",
  "experiments",
  "federation",
  "runs",
  "models",
  "components",
] as const
export type Page = (typeof pages)[number]

export function isPage(value: string): value is Page {
  return pages.some((page) => page === value)
}

export const environmentPages = ["system", "tasks", "tools", "python", ...purposes] as const
export function guideEnvironment(value: string) {
  return environmentPages.find((page) => value === `environment/${page}`)
}
