import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom"
import { describe, expect, it } from "vitest"
import {
  guideChapters,
  guidePageBySlug,
  guidePages,
  guideSlugForAnchor,
  guideSlugs,
} from "@/content/guide/manifest"
import { GuideIndex, GuideRoute } from "@/pages/guide"

// Eager raw import doubles as an existence check for every manifest file.
const sources = import.meta.glob<string>("../src/content/guide/*.md", {
  query: "?raw",
  import: "default",
  eager: true,
})

function LocationProbe() {
  const location = useLocation()
  return <span data-testid="location">{`${location.pathname}${location.hash}`}</span>
}

function renderGuide(initialPath: string) {
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <LocationProbe />
      <Routes>
        <Route path="/guide" element={<GuideIndex />} />
        <Route path="/guide/:slug" element={<GuideRoute />} />
      </Routes>
    </MemoryRouter>,
  )
}

describe("guide manifest", () => {
  it("has eleven pages with unique slugs in the spec order", () => {
    expect(guidePages).toHaveLength(11)
    expect(new Set(guideSlugs).size).toBe(11)
    expect(guideSlugs).toEqual([
      "start",
      "data",
      "datasets",
      "battery",
      "overview",
      "trends",
      "experiment-create",
      "experiment-run",
      "assets",
      "runtime",
      "analysis",
    ])
  })

  it("groups the pages into the five chapters", () => {
    expect(guideChapters).toEqual(["开始", "数据", "实验与资产", "运行时", "分析"])
    for (const page of guidePages) {
      expect(guideChapters).toContain(page.chapter)
    }
    expect(guidePages.filter((page) => page.chapter === "开始")).toHaveLength(1)
    expect(guidePages.filter((page) => page.chapter === "数据")).toHaveLength(5)
    expect(guidePages.filter((page) => page.chapter === "实验与资产")).toHaveLength(3)
    expect(guidePages.filter((page) => page.chapter === "运行时")).toHaveLength(1)
    expect(guidePages.filter((page) => page.chapter === "分析")).toHaveLength(1)
  })

  it("has non-empty markdown for every manifest entry", () => {
    for (const page of guidePages) {
      const source = sources[`../src/content/guide/${page.file}`]
      if (!source) throw new Error(`missing source for ${page.slug}`)
      expect(source.includes(`# ${page.title}`)).toBe(false) // titles come from the header, not the markdown
      expect(source.trim().length).toBeGreaterThan(100)
    }
  })
})

describe("guide pager", () => {
  it("shows the neighbouring page titles and the page counter", async () => {
    renderGuide("/guide/datasets")
    const pager = screen.getByRole("navigation", { name: "指南翻页" })
    const prev = await within(pager).findByRole("link", { name: "电池与数据集" })
    expect(prev).toHaveAttribute("href", "/guide/data")
    expect(prev).toHaveAttribute("rel", "prev")
    const next = within(pager).getByRole("link", { name: "电池详情" })
    expect(next).toHaveAttribute("href", "/guide/battery")
    expect(next).toHaveAttribute("rel", "next")
    expect(within(pager).getByText("第 3 / 11 页")).toBeInTheDocument()
  })

  it("renders no previous link on the first page and navigates forward", async () => {
    const user = userEvent.setup()
    renderGuide("/guide/start")
    const pager = await screen.findByRole("navigation", { name: "指南翻页" })
    await within(pager).findByRole("link", { name: "电池与数据集" })
    expect(within(pager).getByText("第 1 / 11 页")).toBeInTheDocument()
    await user.click(within(pager).getByRole("link", { name: "电池与数据集" }))
    const next = screen.getByRole("navigation", { name: "指南翻页" })
    expect(within(next).getByText("第 2 / 11 页")).toBeInTheDocument()
    expect(within(next).getByRole("link", { name: "快速开始" })).toHaveAttribute("href", "/guide/start")
  })

  it("marks the current page in the rail with aria-current", async () => {
    renderGuide("/guide/trends")
    const current = await screen.findByRole("link", { current: "page" })
    expect(current).toHaveAttribute("href", "/guide/trends")
    expect(screen.getByRole("navigation", { name: "指南页面" })).toBeInTheDocument()
    expect(screen.getByRole("navigation", { name: "指南翻页" })).toBeInTheDocument()
  })
})

describe("old anchor mapping", () => {
  it("maps the legacy dataset anchor to /guide/data", () => {
    expect(guideSlugForAnchor("电池与数据集")).toBe("data")
    expect(guideSlugForAnchor("不存在的锚点")).toBeUndefined()
  })

  it("redirects /guide#电池与数据集 to /guide/data", () => {
    renderGuide("/guide#电池与数据集")
    expect(screen.getByTestId("location")).toHaveTextContent("/guide/data")
  })

  it("redirects /guide to the first page", () => {
    renderGuide("/guide")
    expect(screen.getByTestId("location")).toHaveTextContent("/guide/start")
  })
})

describe("unknown slugs", () => {
  it("renders the 404 page for a slug outside the manifest", async () => {
    renderGuide("/guide/definitely-not-a-page")
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "页面不存在" })).toBeInTheDocument()
    })
    expect(guidePageBySlug("definitely-not-a-page")).toBeUndefined()
  })
})
