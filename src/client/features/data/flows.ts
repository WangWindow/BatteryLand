import type { Catalog } from "../../../contracts/http/catalog"
import type { FileQuery } from "../../../contracts/http/data"
import { capacityLabels, protocolLabel, reviewLabels, temperatureLabels } from "./catalog"

export const dimensions = {
  labels: ["数据源", "数据分组", "寿命标签"],
  material: ["正极材料", "标称容量", "信号质量"],
  conditions: ["封装", "正极材料", "实测最高温度"],
  protocol: ["正极材料", "充电倍率", "放电倍率"],
} as const
export type Dimension = keyof typeof dimensions
type Filter = Partial<FileQuery>
export interface Category {
  text: string
  query: Filter
  color?: "success" | "danger" | "warning" | "muted"
}
export interface Distribution {
  path: [Category, Category, Category]
  files: number
}

export function distribution(catalog: Catalog, mode: Dimension): Distribution[] {
  const rows: Distribution[] = []
  if (mode === "labels") {
    for (const group of catalog.groups) {
      const root = { text: "全部文件", query: {} }
      const middle = { text: group.name, query: { group: group.name } }
      const missing = group.files - group.matched - group.invalid
      if (group.matched)
        rows.push({
          path: [root, middle, { text: "有效标签", query: { filter: "matched" }, color: "success" }],
          files: group.matched,
        })
      if (missing)
        rows.push({
          path: [root, middle, { text: "未匹配", query: { filter: "unmatched" }, color: "warning" }],
          files: missing,
        })
      if (group.invalid)
        rows.push({
          path: [root, middle, { text: "值无效", query: { filter: "invalid" }, color: "danger" }],
          files: group.invalid,
        })
    }
  } else if (mode === "material") {
    for (const { material, capacity, review, files } of catalog.flows)
      rows.push({
        path: [
          { text: material, query: { material } },
          { text: capacityLabels[capacity], query: { capacity } },
          { text: reviewLabels[review], query: { review }, color: review === "issues" ? "warning" : "success" },
        ],
        files,
      })
  } else if (mode === "conditions") {
    for (const { form, material, peak, files } of catalog.conditions) {
      rows.push({
        path: [
          { text: form, query: { form } },
          { text: material, query: { material } },
          { text: temperatureLabels[peak], query: { peak }, color: peak === "unknown" ? "muted" : "success" },
        ],
        files,
      })
    }
  } else {
    for (const { material, chargeProtocol, dischargeProtocol, files } of catalog.protocols) {
      rows.push({
        path: [
          { text: material, query: { material } },
          {
            text: protocolLabel(chargeProtocol),
            query: { chargeProtocol },
            color: chargeProtocol === "[]" ? "muted" : undefined,
          },
          {
            text: protocolLabel(dischargeProtocol),
            query: { dischargeProtocol },
            color: dischargeProtocol === "[]" ? "muted" : "success",
          },
        ],
        files,
      })
    }
  }
  return rows
}

export function maxCategories(rows: Distribution[]) {
  return Math.max(...[0, 1, 2].map((i) => new Set(rows.map((row) => row.path[i]?.text)).size))
}
