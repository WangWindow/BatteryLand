import { afterEach, describe, expect, it, vi } from "vitest"
import { ApiError, api, download, retryQuery } from "../src/api/client"

afterEach(() => vi.unstubAllGlobals())

describe("API errors", () => {
  it("reports the provider error and does not retry conflicts", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        Response.json(
          {
            message: "Provider revision has changed",
            data: { fields: [{ path: "task.type", message: "is unavailable" }] },
          },
          { status: 409 },
        ),
      ),
    )

    const error: unknown = await api.components().catch((reason: unknown) => reason)
    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({
      status: 409,
      message: "Provider revision has changed：task.type is unavailable",
    })
    expect(retryQuery(0, error)).toBe(false)
  })

  it("allows one retry of a transient service or network failure", () => {
    const error = new ApiError(503, "Service unavailable")
    expect(retryQuery(0, error)).toBe(true)
    expect(retryQuery(1, error)).toBe(false)
    expect(retryQuery(0, new TypeError("Network failure"))).toBe(true)
    expect(retryQuery(0, new DOMException("Aborted", "AbortError"))).toBe(false)
  })

  it("uses a useful fallback when a download fails with a non-JSON response", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("upstream error", { status: 502 })))
    await expect(download("/export", "model.zip")).rejects.toMatchObject({
      status: 502,
      message: "下载失败（502）",
    })
  })
})
