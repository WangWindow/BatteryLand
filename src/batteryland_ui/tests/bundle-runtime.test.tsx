import { fireEvent, screen, waitFor } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { BundleUiCatalog } from "../src/api/client/bundles"
import { BundlePageRoute } from "../src/features/bundles/runtime"
import { renderWithProviders } from "./render"

const PAGE_URL = "/api/v1/bundles/batteryland.sample-page/assets/ui/page.js?version=1.0.0"
const STYLE_URL = "/api/v1/bundles/batteryland.sample-page/assets/ui/page.css?version=1.0.0"

const catalog: BundleUiCatalog = {
  bundles: [
    {
      id: "batteryland.sample-page",
      version: "1.0.0",
      mode: "module",
      activation: "hot",
      pages: [
        {
          path: "/bundle-samples/hot",
          title: "热加载样例",
          icon: "Puzzle",
          url: PAGE_URL,
          styles: [STYLE_URL],
        },
      ],
      nav: [{ group: "系统", path: "/bundle-samples/hot" }],
      slots: [],
    },
  ],
}

function envelope(data: unknown, status = 200): Response {
  return Response.json({ code: 0, message: "ok", data }, { status })
}

function stubCatalogFetch(data: BundleUiCatalog | unknown = catalog) {
  const fetchMock = vi.fn().mockResolvedValue(envelope(data))
  vi.stubGlobal("fetch", fetchMock)
  return fetchMock
}

function mountModule() {
  const cleanup = vi.fn()
  const mount = vi.fn((root: HTMLElement) => {
    const section = document.createElement("section")
    section.dataset.sample = "mounted"
    const heading = document.createElement("h2")
    heading.textContent = "捆绑包界面样例"
    section.append(heading)
    root.replaceChildren(section)
    return cleanup
  })
  const loader = vi.fn(async () => ({ default: mount }))
  return { cleanup, mount, loader }
}

afterEach(() => vi.unstubAllGlobals())

describe("bundle page runtime", () => {
  it("fetches no-store, injects styles, imports the page and mounts/cleans up", async () => {
    const fetchMock = stubCatalogFetch()
    const { cleanup, loader } = mountModule()
    const view = renderWithProviders(<BundlePageRoute loadModule={loader} />, {
      entry: "/bundle-samples/hot",
    })

    expect(await screen.findByRole("heading", { name: "热加载样例" })).toBeInTheDocument()
    expect(await screen.findByText("捆绑包界面样例")).toBeInTheDocument()
    expect(screen.getByText("来自捆绑包 batteryland.sample-page · v1.0.0")).toBeInTheDocument()

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/bundles/ui",
      expect.objectContaining({ cache: "no-store" }),
    )
    expect(
      view.client
        .getQueryCache()
        .find({ queryKey: ["bundle-ui"] })
        ?.isStale(),
    ).toBe(true)
    expect(loader).toHaveBeenCalledWith(PAGE_URL)
    const style = document.head.querySelector(`link[rel="stylesheet"][href="${STYLE_URL}"]`)
    expect(style).not.toBeNull()
    expect(style).toHaveAttribute("data-bundle-page", "/bundle-samples/hot")

    view.unmount()

    expect(cleanup).toHaveBeenCalledTimes(1)
    expect(document.head.querySelector(`link[href="${STYLE_URL}"]`)).toBeNull()
    expect(screen.queryByText("捆绑包界面样例")).toBeNull()
  })

  it("shows a load state until the catalog resolves", async () => {
    let settle: ((response: Response) => void) | undefined
    vi.stubGlobal(
      "fetch",
      vi.fn().mockReturnValue(
        new Promise<Response>((resolve) => {
          settle = resolve
        }),
      ),
    )

    renderWithProviders(<BundlePageRoute />, { entry: "/bundle-samples/hot" })
    expect(screen.getByText("正在加载捆绑包页面")).toBeInTheDocument()

    settle?.(envelope({ bundles: [] }))
    expect(await screen.findByRole("heading", { name: "页面不存在" })).toBeInTheDocument()
  })

  it("surfaces a page module import failure with a retry path", async () => {
    stubCatalogFetch()
    const loader = vi.fn().mockRejectedValue(new Error("模块网络中断"))

    renderWithProviders(<BundlePageRoute loadModule={loader} />, { entry: "/bundle-samples/hot" })

    expect(await screen.findByText("无法加载捆绑包页面：模块网络中断")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "重试" })).toBeInTheDocument()
    expect(screen.queryByText("正在加载捆绑包页面")).toBeNull()
  })

  it("treats a module without a default mount as an error", async () => {
    stubCatalogFetch()
    const loader = vi.fn(async () => ({}))

    renderWithProviders(<BundlePageRoute loadModule={loader} />, { entry: "/bundle-samples/hot" })

    expect(await screen.findByText("无法加载捆绑包页面：模块缺少默认挂载入口。")).toBeInTheDocument()
  })

  it("retries a failed module load without leaving stale styles behind", async () => {
    stubCatalogFetch()
    const cleanup = vi.fn()
    const loader = vi
      .fn()
      .mockRejectedValueOnce(new Error("暂时失败"))
      .mockResolvedValueOnce({
        default: (root: HTMLElement) => {
          const node = document.createElement("p")
          node.textContent = "重试后挂载"
          root.append(node)
          return cleanup
        },
      })

    renderWithProviders(<BundlePageRoute loadModule={loader} />, { entry: "/bundle-samples/hot" })
    expect(await screen.findByText("无法加载捆绑包页面：暂时失败")).toBeInTheDocument()
    expect(document.head.querySelectorAll(`link[href="${STYLE_URL}"]`)).toHaveLength(1)

    fireEvent.click(screen.getByRole("button", { name: "重试" }))

    expect(await screen.findByText("重试后挂载")).toBeInTheDocument()
    expect(document.head.querySelectorAll(`link[href="${STYLE_URL}"]`)).toHaveLength(1)
    expect(loader).toHaveBeenCalledTimes(2)
  })

  it("falls back to the host 404 for unknown paths and catalog failures", async () => {
    stubCatalogFetch({ bundles: [] })
    const first = renderWithProviders(<BundlePageRoute />, { entry: "/definitely-not-a-page" })
    expect(await screen.findByRole("heading", { name: "页面不存在" })).toBeInTheDocument()
    first.unmount()

    const fetchMock = vi.fn().mockResolvedValue(new Response("upstream error", { status: 503 }))
    vi.stubGlobal("fetch", fetchMock)
    renderWithProviders(<BundlePageRoute />, { entry: "/definitely-not-a-page" })
    expect(await screen.findByRole("heading", { name: "页面不存在" })).toBeInTheDocument()
    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
  })
})
