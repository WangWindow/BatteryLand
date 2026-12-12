import { fireEvent, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"
import { ExperimentArtifactTree } from "../src/components/experiment-artifact-tree"
import type { BundleDownloadAction } from "../src/features/bundles/runtime"
import type { ArtifactRunGroup } from "../src/lib/artifact-tree"

const run: ArtifactRunGroup = {
  key: "experiment-a_20261026_030000_123456_100",
  runId: "experiment-a_20261026_030000_123456_100",
  label: "2026年10月26日 03:00",
  startedAt: "2026-10-26T03:00:00.000Z",
  nodes: [],
  fileCount: 1,
  totalSize: 8_600_000,
  hasWeights: true,
}

const actions: BundleDownloadAction[] = [
  {
    bundleId: "batteryland.onnx-export",
    version: "1.0.0",
    action: "export-onnx-fp32",
    label: "导出 ONNX（FP32）",
    path: "/experiments/experiment-a/export?precision=fp32",
  },
  {
    bundleId: "batteryland.onnx-export",
    version: "1.0.0",
    action: "export-onnx-fp16",
    label: "导出 ONNX（FP16）",
    path: "/experiments/experiment-a/export?precision=fp16",
  },
  {
    bundleId: "batteryland.onnx-export",
    version: "1.0.0",
    action: "export-onnx-int8",
    label: "导出 ONNX（INT8）",
    path: "/experiments/experiment-a/export?precision=int8",
  },
]

function renderTree(overrides: Partial<Parameters<typeof ExperimentArtifactTree>[0]> = {}) {
  return render(
    <ExperimentArtifactTree
      runs={[run]}
      onPreview={() => undefined}
      onDownload={() => undefined}
      exportEnabled
      {...overrides}
    />,
  )
}

describe("experiment artifact tree export slot", () => {
  it("renders catalog download slots instead of the hard-coded precision menu", async () => {
    const onExportAction = vi.fn()
    renderTree({
      exportActions: actions,
      onExportAction,
      onExport: () => {
        throw new Error("hard-coded export must be suppressed")
      },
    })

    await userEvent.click(screen.getByRole("button", { name: `导出 ${run.label} 的模型` }))

    const menu = await screen.findByRole("menu")
    expect(menu).toHaveTextContent("导出 ONNX（FP32）")
    expect(menu).toHaveTextContent("导出 ONNX（FP16）")
    expect(menu).toHaveTextContent("导出 ONNX（INT8）")
    expect(menu).not.toHaveTextContent("ONNX · FP32")

    fireEvent.click(screen.getByRole("menuitem", { name: "导出 ONNX（INT8）" }))
    expect(onExportAction).toHaveBeenCalledWith(actions[2])
  })

  it("keeps the hard-coded precision menu when the catalog contributes nothing", async () => {
    const onExport = vi.fn()
    renderTree({ onExport, exportActions: [] })

    await userEvent.click(screen.getByRole("button", { name: `导出 ${run.label} 的模型` }))

    const menu = await screen.findByRole("menu")
    expect(menu).toHaveTextContent("ONNX · FP32")
    expect(menu).not.toHaveTextContent("导出 ONNX（FP32）")
    fireEvent.click(screen.getByRole("menuitem", { name: "ONNX · FP16" }))
    expect(onExport).toHaveBeenCalledWith("fp16")
  })
})
