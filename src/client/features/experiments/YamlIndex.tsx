import { Input } from "antd"
import { Search } from "lucide-react"
import { useMemo, useState } from "react"
import type { Registry } from "../../../contracts/http/components"
import type { EditorTarget } from "../../editor/completions"
import { describeField } from "../../editor/fields"
import type { Token } from "../../editor/yamlFields"

interface Props {
  entries: Map<string, Token>
  sections: string[]
  registry?: Registry
  current: string
  locate: (target: EditorTarget) => void
}

export function YamlIndex({ entries, sections, current, registry, locate }: Props) {
  const [search, setSearch] = useState("")
  const types = useMemo(() => {
    const sections = new Map<string, string[]>()
    for (const { path, value } of entries.values()) {
      const scope = /^([^.]+)(?:\.\d+)?\.type$/.exec(path)?.[1]
      if (!scope || !value) continue
      const items = sections.get(scope) ?? []
      items.push(value)
      sections.set(scope, items)
    }
    return sections
  }, [entries])
  const query = search.trim().toLowerCase()
  const line = /^:?[1-9]\d*$/.test(query) ? Number(query.replace(/^:/, "")) : 0
  const matching =
    query && !line
      ? Array.from(entries.values())
          .filter(
            ({ path, value }) =>
              path.toLowerCase().includes(query) ||
              value.toLowerCase().includes(query) ||
              describeField(path, entries, registry).description.toLowerCase().includes(query),
          )
          .map((t) => t.path)
      : sections
  const jump = (field?: string) => {
    if (line) locate({ line, column: 1 })
    else if (field) locate({ field })
  }
  return (
    <div className="yaml-navigator">
      <Input
        size="small"
        prefix={<Search size={13} />}
        allowClear
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        onPressEnter={() => jump(matching[0])}
        placeholder="搜索配置项或跳转行号"
        aria-label="搜索配置项或跳转行号"
      />
      <div className="yaml-index">
        {line ? (
          <button type="button" className="link" onClick={() => jump()}>
            跳转到第 {line} 行
          </button>
        ) : matching.length ? (
          matching.map((field) => {
            const choices = types.get(field) ?? []
            const detail = query
              ? `L${entries.get(field)?.line}`
              : choices.length > 1
                ? `${choices.length} 项`
                : choices[0]
            const hint = [field, choices.join("、"), describeField(field, entries, registry).description]
              .filter(Boolean)
              .join(" · ")
            return (
              <button
                type="button"
                aria-current={(query ? current : current.split(".")[0]) === field}
                key={field}
                title={hint}
                onClick={() => jump(field)}
              >
                <code>{field}</code>
                {detail && <small>{detail}</small>}
              </button>
            )
          })
        ) : (
          <p className="context">没有匹配的配置项</p>
        )}
      </div>
    </div>
  )
}
