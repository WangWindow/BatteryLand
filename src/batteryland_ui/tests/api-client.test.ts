import { afterEach, describe, expect, it, vi } from "vitest"
import { ApiError, api, download, retryQuery } from "../src/api/client"

afterEach(() => vi.unstubAllGlobals())

function okFetch(data: unknown): ReturnType<typeof vi.fn> {
  return vi.fn().mockImplementation(() => Response.json({ code: 0, message: "ok", data }))
}

describe("cycle and trajectory budgets", () => {
  it("sends max_points on cycle requests and omits it when unset", async () => {
    const fetch = okFetch({
      battery_id: "b1",
      start: 0,
      end: 10,
      total: 10,
      number: [],
      discharge_ah: [],
      charge_ah: [],
    })
    vi.stubGlobal("fetch", fetch)

    await api.batteryCycles("b 1", 0, undefined, 4000)
    const [path] = fetch.mock.calls[0] as [string]
    expect(path).toBe("/api/v1/batteries/b%201/cycles?start=0&max_points=4000")

    await api.batteryCycles("b1", 5, 9)
    expect((fetch.mock.calls[1] as [string])[0]).toBe("/api/v1/batteries/b1/cycles?start=5&end=9")
  })

  it("sends max_points on trajectory requests", async () => {
    const fetch = okFetch({ items: [], next_cursor: null })
    vi.stubGlobal("fetch", fetch)

    await api.batteryTrajectories(["a", "b"], 2, undefined, 400)
    const [path, init] = fetch.mock.calls[0] as [string, { method: string; body: string }]
    expect(path).toBe("/api/v1/batteries/trajectories?limit=2&max_points=400")
    expect(init.method).toBe("POST")
    expect(JSON.parse(init.body)).toEqual({ ids: ["a", "b"] })

    await api.batteryTrajectories(["a"], 1)
    expect((fetch.mock.calls[1] as [string])[0]).toBe("/api/v1/batteries/trajectories?limit=1")
  })
})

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
