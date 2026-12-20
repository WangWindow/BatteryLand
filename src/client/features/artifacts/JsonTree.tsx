import { Alert, Tree, type TreeDataNode } from "antd"
import { type Key, useMemo, useState } from "react"
import { count } from "../../ui/format"
import { useBox } from "../../ui/useBox"

function parse(text: string, lines: boolean) {
  let line = 0
  try {
    if (!lines) return { value: JSON.parse(text) as unknown }
    const value: unknown[] = []
    for (const entry of text.split("\n")) {
      line++
      if (entry.trim()) value.push(JSON.parse(entry))
    }
    return { value }
  } catch {
    return {
      error: lines ? `第 ${line} 行不是有效的 JSON，请切回源码检查。` : "JSON 格式不完整或有误，请切回源码查看。",
    }
  }
}

// Only materialize expanded descendants. Wide collections get expandable ranges as well.
function tree(value: unknown, expanded: Set<Key>): TreeDataNode[] {
  function node(key: string, label: string, item: unknown): TreeDataNode {
    if (item === null || typeof item !== "object") {
      const text = JSON.stringify(item)
      return {
        key,
        isLeaf: true,
        title: (
          <>
            <b>{label}</b> <span className={typeof item === "string" ? "json-string" : "json-literal"}>{text}</span>
          </>
        ),
      }
    }
    const array = Array.isArray(item)
    const keys = array ? undefined : Object.keys(item)
    const length = array ? item.length : (keys?.length ?? 0)
    const collection = array ? `数组 [${count(length)}]` : `对象 {${count(length)}}`
    const children = (parent: string, start: number, end: number): TreeDataNode[] => {
      if (!expanded.has(parent)) return []
      const result: TreeDataNode[] = []
      // Use larger ranges for very large arrays so every level stays small.
      let step = 1
      while (end - start > step * 100) step *= 100
      for (let i = start; i < end; i += step) {
        const id = `${parent}/${i}`
        if (step === 1) {
          const name = keys?.[i] ?? String(i)
          result.push(node(id, keys ? JSON.stringify(name) : `[${i}]`, (item as Record<string, unknown>)[name]))
        } else {
          const stop = Math.min(i + step, end)
          result.push({ key: id, title: `[${i} – ${stop - 1}]`, isLeaf: false, children: children(id, i, stop) })
        }
      }
      return result
    }
    return {
      key,
      isLeaf: !length,
      title: (
        <>
          <b>{label}</b> <span className="context">{collection}</span>
        </>
      ),
      children: children(key, 0, length),
    }
  }
  return [node("root", "根", value)]
}

export function JsonTree({ text, lines, hidden }: { text: string; lines: boolean; hidden: boolean }) {
  const [expanded, setExpanded] = useState<Key[]>(["root"])
  const { ref, height } = useBox()
  const parsed = useMemo(() => parse(text, lines), [text, lines])
  const nodes = useMemo(() => (parsed.error ? [] : tree(parsed.value, new Set(expanded))), [parsed, expanded])
  return (
    <div ref={ref} className="artifact-json" hidden={hidden}>
      {parsed.error ? (
        <Alert type="warning" showIcon title={parsed.error} />
      ) : (
        <Tree
          blockNode
          selectable={false}
          expandAction="click"
          expandedKeys={expanded}
          onExpand={setExpanded}
          height={height}
          treeData={nodes}
        />
      )}
    </div>
  )
}
