import { Tree, type TreeDataNode } from "antd"
import { BookOpen, FileText, Library } from "lucide-react"
import { useEffect, useState } from "react"
import { type GuidePage, guideParent } from "../../../contracts/http/guide"

export interface Entry {
  page: GuidePage
  count: number
  offset: number
}

function reveal(node: HTMLSpanElement | null) {
  node?.scrollIntoView({ block: "nearest", inline: "nearest" })
}

function branches(entries: Entry[], filter: boolean, selected?: string) {
  const nodes = new Map<string, TreeDataNode>()
  const roots: TreeDataNode[] = []
  for (const { page, count } of entries) {
    const node: TreeDataNode = {
      key: page.id || "/",
      title: (
        <span className="node-title" ref={page.id === selected ? reveal : undefined}>
          <span>{page.title}</span>
          {filter && <small>{count}</small>}
        </span>
      ),
      icon: page.id ? <FileText size={14} /> : <Library size={15} />,
    }
    nodes.set(page.id, node)
    const parent = !filter && page.id && nodes.get(guideParent(page.id))
    if (parent && parent.key !== "/") {
      parent.icon = <BookOpen size={15} />
      parent.children ??= []
      parent.children.push(node)
    } else roots.push(node)
  }
  return roots
}

function ancestors(id: string) {
  const keys: string[] = []
  let current = id
  while (current) {
    keys.push(current)
    current = guideParent(current)
  }
  return keys
}

export function GuideTree({
  entries,
  selected,
  filter,
  onPick,
}: {
  entries: Entry[]
  selected?: string
  filter: boolean
  onPick: (item: Entry) => void
}) {
  const [expanded, setExpanded] = useState<string[]>(() => ancestors(selected || entries[1]?.page.id || ""))
  useEffect(() => {
    if (selected && !filter) setExpanded((old) => [...new Set([...old, ...ancestors(selected)])])
  }, [selected, filter])
  return (
    <aside className="resources guide-tree" aria-label="文档目录">
      <header>
        <h2>{filter ? "搜索结果" : "文档目录"}</h2>
        <span className="context">{entries.length} 页</span>
      </header>
      <div className="tree-scroll">
        <Tree
          blockNode
          showIcon
          treeData={branches(entries, filter, selected)}
          selectedKeys={selected === undefined ? [] : [selected || "/"]}
          expandedKeys={expanded}
          onExpand={(keys) => setExpanded(keys.map(String))}
          onSelect={(_, info) => {
            const entry = entries.find((item) => (item.page.id || "/") === info.node.key)
            if (entry) onPick(entry)
          }}
        />
      </div>
    </aside>
  )
}
