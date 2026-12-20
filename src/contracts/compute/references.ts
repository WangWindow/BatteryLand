import { isScalar, isSeq, parseDocument } from "yaml"

export interface ResourceReference {
  key: string
  label: string
  transferSource?: boolean
}

/** 只替换平台定义的引用位置，保留注释、模型参数、字符串内容与缩进。 */
export function translateReferences(text: string, names: ReadonlyMap<string, string>) {
  if (!names.size || text.length > 16384 || (!text.includes("dataset") && !text.includes("pretrain_path"))) return text
  const doc = parseDocument(text, { prettyErrors: false })
  if (doc.errors.length) return text
  const edits: { start: number; end: number; value: string }[] = []
  function replace(path: (string | number)[]) {
    const node = doc.getIn(path, true)
    if (!isScalar(node) || !node.range || typeof node.value !== "string" || node.anchor || node.tag) return
    const value = names.get(node.value)
    if (value && value !== node.value) {
      const [start, end] = node.range
      const newline = text.slice(start, end).endsWith("\n") ? "\n" : ""
      edits.push({ start, end, value: JSON.stringify(value) + newline })
    }
  }
  replace(["datafactory", "params", "dataset"])
  replace(["mate", "pretrain_path"])
  const clients = doc.getIn(["mate", "federation", "clients"])
  if (isSeq(clients))
    for (const index of clients.items.keys()) replace(["mate", "federation", "clients", index, "dataset"])
  let out = text
  for (const { start, end, value } of edits.sort((a, b) => b.start - a.start))
    out = out.slice(0, start) + value + out.slice(end)
  return out
}
