import { fireEvent, screen } from "@testing-library/react"
import { createMemoryRouter, RouterProvider } from "react-router-dom"
import { afterEach, describe, expect, it, vi } from "vitest"
import ExperimentDetailPage from "../src/pages/experiment-detail"
import { renderWithProviders } from "./render"

type LogChunk = {
  text: string
  next_cursor: string
  eof: boolean
  state: string
}

type LogRoute = (url: URL) => LogChunk | Promise<LogChunk>

const timestamp = "2026-12-01T10:00:00Z"

function experiment(id: string, state: string) {
  return {
    id,
    name: `实验 ${id}`,
    kind: "train",
    state,
    revision: 1,
    created_at: timestamp,
    requested_device: "auto",
    effective_device: "cpu",
    actual_device: "cpu",
    actual_gpu_uuid: null,
    execution: null,
    collection: { status: "ready", error: null },
    version: 1,
    experiment_id: id,
    config_text: "mate:\n  device: auto\n",
    split_text: "{}",
    split_id: null,
    split_version: null,
    config_sha256: "config-hash",
    split_sha256: "split-hash",
    config: {},
    split: {},
    split_counts: { train: 0, val: 0, test: 0 },
    receipt: { execution_supported: true },
    provider_commit: "provider-commit",
    checkpoint_id: null,
    federated_split_id: null,
  }
}

function apiResponse(data: unknown, status = 200) {
  return new Response(JSON.stringify({ code: 0, message: "ok", data }), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

function installApiRoutes(logRoute: LogRoute, stateFor: (id: string) => string = () => "succeeded") {
  const requests: URL[] = []
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://localhost")
    requests.push(url)
    const path = url.pathname.replace("/api/v1", "")
    const segments = path.split("/").filter(Boolean)

    if (segments[0] === "validated-experiments" && segments[1]) {
      const id = segments[1]
      const state = stateFor(id)
      if (segments[2] === "status") {
        return apiResponse({
          id,
          state,
          revision: 2,
          resolved_device: "cpu",
          actual_device: "cpu",
          actual_gpu_uuid: null,
        })
      }
      return apiResponse(experiment(id, state))
    }
    if (segments[0] === "experiments" && segments[1] && segments[2] === "logs") {
      return apiResponse(await logRoute(url))
    }
    if (segments[0] === "experiments" && segments[1] && segments[2] === "artifacts") {
      return apiResponse([])
    }
    if (segments[0] === "experiments" && segments[1] && segments[2] === "results") {
      return apiResponse({
        available: false,
        version: null,
        reason: "暂无结果",
        metrics: [],
        predictions: [],
        warnings: [],
      })
    }
    return apiResponse({ detail: `Unmocked ${path}` }, 404)
  })
  vi.stubGlobal("fetch", fetchMock)
  return requests
}

function renderPage(id: string) {
  const router = createMemoryRouter([{ path: "/experiments/:id", element: <ExperimentDetailPage /> }], {
    initialEntries: [`/experiments/${id}`],
  })
  const rendered = renderWithProviders(<RouterProvider router={router} />, { router: false })
  return { router, client: rendered.client }
}

function logPanel() {
  return screen.getByText((_content, element) => element?.tagName === "PRE")
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("experiment run logs", () => {
  it("shows one console log view without duplicate stream controls", async () => {
    installApiRoutes((url) => ({
      text: url.searchParams.get("stream") === "console" ? "console output" : "unexpected train output",
      next_cursor: "next",
      eof: true,
      state: "succeeded",
    }))
    renderPage("console-run")

    expect(await screen.findByText("console output")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "控制台" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "训练输出" })).not.toBeInTheDocument()
  })

  it("falls back to train output from a fresh cursor when the console is empty", async () => {
    const requests = installApiRoutes(
      (url) => {
        if (url.searchParams.get("stream") === "train") {
          return { text: "legacy train output", next_cursor: "train-next", eof: true, state: "succeeded" }
        }
        return { text: "", next_cursor: "console-cursor", eof: false, state: "running" }
      },
      () => "running",
    )
    renderPage("legacy-run")

    expect(await screen.findByText("legacy train output")).toBeInTheDocument()
    const fallbackRequest = requests.find(
      (url) => url.pathname.endsWith("/legacy-run/logs") && url.searchParams.get("stream") === "train",
    )
    expect(fallbackRequest).toBeDefined()
    expect(fallbackRequest?.searchParams.has("cursor")).toBe(false)
    expect(logPanel()).toHaveTextContent("legacy train output")
  })

  it("keeps the reader's position while new chunks arrive, then resumes following", async () => {
    let finishNextChunk: ((chunk: LogChunk) => void) | undefined
    let cursorRequestCount = 0
    installApiRoutes(
      (url) => {
        if (!url.searchParams.has("cursor")) {
          return { text: "first line\n", next_cursor: "cursor-1", eof: false, state: "running" }
        }
        if (url.searchParams.get("cursor") === "cursor-1") {
          cursorRequestCount += 1
          if (cursorRequestCount === 1) {
            return { text: "", next_cursor: "cursor-1", eof: false, state: "running" }
          }
          return new Promise<LogChunk>((resolve) => {
            finishNextChunk = resolve
          })
        }
        return { text: "", next_cursor: "cursor-2", eof: false, state: "running" }
      },
      () => "running",
    )
    const { client } = renderPage("live-run")

    const pre = await screen.findByText((_content, element) => element?.tagName === "PRE")
    await vi.waitFor(() => expect(cursorRequestCount).toBe(1))
    Object.defineProperties(pre, {
      scrollHeight: { configurable: true, value: 1000 },
      clientHeight: { configurable: true, value: 200 },
    })
    pre.scrollTop = 300
    fireEvent.scroll(pre)
    expect(screen.getByRole("button", { name: "回到最新" })).toBeInTheDocument()

    const refetch = client.invalidateQueries({ queryKey: ["logs", "live-run", "console", "cursor-1"] })
    await vi.waitFor(() => expect(finishNextChunk).toBeDefined())
    finishNextChunk?.({
      text: "second line\n",
      next_cursor: "cursor-2",
      eof: false,
      state: "running",
    })
    await refetch
    await screen.findByText(
      (_content, element) =>
        element?.tagName === "PRE" && element.textContent?.includes("second line") === true,
    )

    expect(pre.scrollTop).toBe(300)
    fireEvent.click(screen.getByRole("button", { name: "回到最新" }))
    expect(pre.scrollTop).toBe(1000)
    expect(screen.queryByRole("button", { name: "回到最新" })).not.toBeInTheDocument()
  })

  it("starts each experiment's log request without the previous experiment cursor", async () => {
    const requests = installApiRoutes(
      (url) => ({
        text: `${url.pathname.includes("run-a") ? "run A" : "run B"} output`,
        next_cursor: "cursor-for-this-run",
        eof: false,
        state: "running",
      }),
      () => "running",
    )
    const { router } = renderPage("run-a")

    await screen.findByText(/run A output/)
    await screen.findByText((_content, element) => element?.tagName === "PRE")
    await vi.waitFor(() =>
      expect(
        requests.some(
          (url) =>
            url.pathname.endsWith("/run-a/logs") && url.searchParams.get("cursor") === "cursor-for-this-run",
        ),
      ).toBe(true),
    )

    await router.navigate("/experiments/run-b")
    await screen.findByText(/run B output/)

    const runBRequest = requests.find((url) => url.pathname.endsWith("/run-b/logs"))
    expect(runBRequest?.searchParams.get("stream")).toBe("console")
    expect(runBRequest?.searchParams.has("cursor")).toBe(false)
  })
})
