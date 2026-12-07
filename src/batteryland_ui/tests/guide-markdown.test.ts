import { describe, expect, it } from "vitest"
import { renderGuidePage } from "../guide-markdown"

describe("guide markdown renderer", () => {
  it("assigns heading ids and collects the contents", () => {
    const { html, headings } = renderGuidePage("## 三步创建\n\n### 导入已有 JSON\n")
    expect(headings).toEqual([
      { id: "三步创建", text: "三步创建", level: 2 },
      { id: "导入已有-json", text: "导入已有 JSON", level: 3 },
    ])
    expect(html).toContain('<h2 id="三步创建">')
    expect(html).toContain('<h3 id="导入已有-json">')
  })

  it("deduplicates heading ids and skips h1", () => {
    const { html, headings } = renderGuidePage("# 顶层标题\n\n## 联邦划分\n\n## 联邦划分\n")
    expect(html).toContain("<h1>顶层标题</h1>")
    expect(headings).toEqual([
      { id: "联邦划分", text: "联邦划分", level: 2 },
      { id: "联邦划分-2", text: "联邦划分", level: 2 },
    ])
  })

  it("wraps GFM tables in an overflow container", () => {
    const { html } = renderGuidePage("| 分组 | 页面 |\n| --- | --- |\n| 数据 | 电池与数据集 |\n")
    expect(html).toContain('<div class="guide-table"><table>')
    expect(html).toContain("<th>分组</th>")
    expect(html).toContain("<td>电池与数据集</td>")
  })

  it("links images to the full-size asset with a Chinese label", () => {
    const { html } = renderGuidePage("![工作台概览](/guide/workbench-overview.webp)")
    expect(html).toContain('class="guide-figure" href="/guide/workbench-overview.webp"')
    expect(html).toContain('aria-label="打开原图：工作台概览"')
    expect(html).toContain('loading="lazy"')
  })

  it("keeps internal links plain and opens external links in a new tab", () => {
    const { html } = renderGuidePage("[运行时](/guide/runtime)\n[文档](https://example.com)")
    expect(html).toContain('<a href="/guide/runtime">运行时</a>')
    expect(html).toContain('<a href="https://example.com" target="_blank" rel="noopener noreferrer">文档</a>')
  })
})
