import { isAbsolute, relative } from "node:path"

/** Compare canonical directory paths without confusing siblings that share a prefix. */
export function overlaps(first: string, second: string) {
  const inside = (a: string, b: string) => {
    const path = relative(a, b)
    return path !== ".." && !path.startsWith("../") && !isAbsolute(path)
  }
  return inside(first, second) || inside(second, first)
}
