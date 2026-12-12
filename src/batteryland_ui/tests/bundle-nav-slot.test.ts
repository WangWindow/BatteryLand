import { describe, expect, it } from "vitest"
import type { BundleUiCatalog } from "../src/api/client/bundles"
import {
  actionDownloadName,
  bundleNavEntries,
  downloadActionsForSlot,
  fillDownloadPath,
  findBundlePage,
  mergeBundleNav,
} from "../src/features/bundles/runtime"

const PAGE_URL = "/api/v1/bundles/batteryland.sample-page/assets/ui/page.js?version=1.0.0"
const STYLE_URL = "/api/v1/bundles/batteryland.sample-page/assets/ui/page.css?version=1.0.0"

const sampleCatalog: BundleUiCatalog = {
  bundles: [
    {
      id: "batteryland.onnx-export",
      version: "1.0.0",
      mode: "declarative",
      activation: "reload",
      pages: [],
      nav: [],
      slots: [
        {
          slot: "experiment.detail.actions",
          action: "export-onnx-fp32",
          label: "导出 ONNX（FP32）",
          kind: "download",
          path: "/experiments/{experiment_id}/export?precision=fp32",
        },
        {
          slot: "experiment.detail.actions",
          action: "export-onnx-fp16",
          label: "导出 ONNX（FP16）",
          kind: "download",
          path: "/experiments/{experiment_id}/export?precision=fp16",
        },
        {
          slot: "experiment.detail.actions",
          action: "export-onnx-int8",
          label: "导出 ONNX（INT8）",
          kind: "download",
          path: "/experiments/{experiment_id}/export?precision=int8",
        },
      ],
    },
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

describe("bundle page lookup", () => {
  it("matches a catalog page by pathname and tolerates a trailing slash", () => {
    expect(findBundlePage(sampleCatalog, "/bundle-samples/hot")).toMatchObject({
      bundleId: "batteryland.sample-page",
      version: "1.0.0",
      page: { title: "热加载样例", url: PAGE_URL },
    })
    expect(findBundlePage(sampleCatalog, "/bundle-samples/hot/")).not.toBeNull()
    expect(findBundlePage(sampleCatalog, "/bundle-samples/cold")).toBeNull()
    expect(findBundlePage(undefined, "/bundle-samples/hot")).toBeNull()
  })

  it("treats a malformed catalog payload as empty rather than crashing", () => {
    expect(bundleNavEntries({} as BundleUiCatalog)).toEqual([])
    expect(findBundlePage({} as BundleUiCatalog, "/bundle-samples/hot")).toBeNull()
  })
})

describe("bundle navigation merge", () => {
  const core = [
    { label: "数据", pages: [{ to: "/data", name: "电池与数据集" }] },
    {
      label: "系统",
      pages: [
        { to: "/scheduler", name: "调度与资源" },
        { to: "/system/bundles", name: "捆绑包" },
      ],
    },
  ]

  it("resolves nav title and icon from the page it points at", () => {
    expect(bundleNavEntries(sampleCatalog)).toEqual([
      {
        key: "batteryland.sample-page:/bundle-samples/hot",
        bundleId: "batteryland.sample-page",
        version: "1.0.0",
        group: "系统",
        path: "/bundle-samples/hot",
        title: "热加载样例",
        icon: "Puzzle",
      },
    ])
  })

  it("appends bundle pages after the core pages of the matching group", () => {
    const entries = bundleNavEntries(sampleCatalog)
    const merged = mergeBundleNav(core, entries, (entry) => ({
      to: entry.path,
      name: entry.title,
      icon: entry.icon,
    }))

    expect(merged.map((group) => group.label)).toEqual(["数据", "系统"])
    expect(merged[1]?.pages.map((page) => page.to)).toEqual([
      "/scheduler",
      "/system/bundles",
      "/bundle-samples/hot",
    ])
    expect(merged[1]?.pages.at(-1)?.name).toBe("热加载样例")
    expect(core[1]?.pages).toHaveLength(2)
  })

  it("puts an unknown group after every core group", () => {
    const merged = mergeBundleNav(
      core,
      [
        {
          key: "batteryland.extra:/extra",
          bundleId: "batteryland.extra",
          version: "1.0.0",
          group: "扩展",
          path: "/extra",
          title: "扩展页",
          icon: null,
        },
      ],
      (entry) => ({ to: entry.path, name: entry.title, icon: entry.icon }),
    )

    expect(merged.map((group) => group.label)).toEqual(["数据", "系统", "扩展"])
    expect(merged[2]?.pages).toEqual([{ to: "/extra", name: "扩展页", icon: null }])
  })

  it("shows nothing when the catalog does not advertise the bundle", () => {
    expect(bundleNavEntries({ bundles: [] })).toEqual([])
    expect(mergeBundleNav(core, [], (entry) => ({ to: entry.path, name: entry.title }))).toEqual(core)
  })
})

describe("download slot actions", () => {
  it("keeps catalog order, filters non-matching slots, and fills the id template", () => {
    const actions = downloadActionsForSlot(sampleCatalog, "experiment.detail.actions", {
      experiment_id: "experiment/a b",
    })

    expect(actions.map((action) => action.label)).toEqual([
      "导出 ONNX（FP32）",
      "导出 ONNX（FP16）",
      "导出 ONNX（INT8）",
    ])
    expect(actions[0]?.path).toBe("/experiments/experiment%2Fa%20b/export?precision=fp32")
    expect(downloadActionsForSlot(sampleCatalog, "analysis.page")).toEqual([])
    expect(downloadActionsForSlot(undefined, "experiment.detail.actions")).toEqual([])
  })

  it("ignores slots the host cannot execute", () => {
    const catalog: BundleUiCatalog = {
      bundles: [
        {
          id: "batteryland.other",
          version: "1.0.0",
          mode: "module",
          activation: "hot",
          pages: [],
          nav: [],
          slots: [
            {
              slot: "experiment.detail.actions",
              action: "open-page",
              label: "打开页面",
              // Deliberately outside the stage-1 download vocabulary.
              kind: "navigate" as "download",
              path: "/somewhere",
            },
          ],
        },
      ],
    }

    expect(downloadActionsForSlot(catalog, "experiment.detail.actions")).toEqual([])
  })

  it("leaves unknown placeholders and keeps precision-based download names", () => {
    expect(fillDownloadPath("/experiments/{experiment_id}/{missing}", { experiment_id: "e1" })).toBe(
      "/experiments/e1/{missing}",
    )

    const action = downloadActionsForSlot(sampleCatalog, "experiment.detail.actions", {
      experiment_id: "e1",
    })[2]
    expect(action && actionDownloadName("模型 A", action)).toBe("模型 A-int8.zip")
    expect(
      action &&
        actionDownloadName(null, {
          ...action,
          action: "export-archive",
          path: "/experiments/e1/export",
        }),
    ).toBe("model-export-archive.zip")
  })
})
