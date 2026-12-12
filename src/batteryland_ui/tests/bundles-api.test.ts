import { afterEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "../src/api/client"
import { bundlesApi } from "../src/api/client/bundles"

const catalog = {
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
      ],
    },
  ],
}

afterEach(() => vi.unstubAllGlobals())

describe("bundle UI catalog client", () => {
  it("requests the catalog with the browser cache disabled", async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ code: 0, message: "ok", data: catalog }))
    vi.stubGlobal("fetch", fetchMock)

    await expect(bundlesApi.uiCatalog()).resolves.toEqual(catalog)
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/bundles/ui",
      expect.objectContaining({ cache: "no-store" }),
    )
  })

  it("keeps the shared API error shape", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(Response.json({ message: "目录不可用" }, { status: 503 })),
    )

    const error: unknown = await bundlesApi.uiCatalog().catch((reason: unknown) => reason)
    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({ status: 503, message: "目录不可用" })
  })
})
