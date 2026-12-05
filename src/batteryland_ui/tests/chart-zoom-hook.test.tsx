import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { useMemo } from "react"
import { beforeEach, describe, expect, it, vi } from "vitest"

const echarts = vi.hoisted(() => {
  const listeners = new Map<string, (payload?: unknown) => void>()
  const zrListeners = new Map<string, () => void>()
  const state = { start: 0, end: 100 }
  const chart = {
    on: vi.fn((event: string, handler: (payload?: unknown) => void) => {
      listeners.set(event, handler)
    }),
    off: vi.fn((event: string) => {
      listeners.delete(event)
    }),
    setOption: vi.fn(),
    getOption: vi.fn(() => ({ dataZoom: [{ start: state.start, end: state.end }] })),
    dispatchAction: vi.fn((action: { type: string; start?: number; end?: number }) => {
      if (action.type !== "dataZoom") return
      state.start = action.start ?? 0
      state.end = action.end ?? 100
      listeners.get("dataZoom")?.()
    }),
    getZr: vi.fn(() => ({
      on: (event: string, handler: () => void) => zrListeners.set(event, handler),
      off: vi.fn((event: string) => zrListeners.delete(event)),
    })),
    resize: vi.fn(),
    dispose: vi.fn(),
  }
  return {
    chart,
    state,
    listeners,
    zrListeners,
    init: vi.fn(() => chart),
    setState: (start: number, end: number) => {
      state.start = start
      state.end = end
    },
    reset: () => {
      state.start = 0
      state.end = 100
      listeners.clear()
      zrListeners.clear()
      chart.on.mockClear()
      chart.off.mockClear()
      chart.setOption.mockClear()
      chart.getOption.mockClear()
      chart.dispatchAction.mockClear()
      chart.getZr.mockClear()
    },
  }
})

vi.mock("echarts/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("echarts/core")>()
  return { ...actual, init: echarts.init }
})

import { useZoomableEChart } from "../src/components/battery-detail/echarts"

function Harness({ resetKey = "first" }: { resetKey?: string }) {
  const option = useMemo(() => ({ series: [{ type: "line", data: [[0, 1]] }] }), [])
  const controller = useZoomableEChart(option, { resetKey })
  return (
    <div>
      <div ref={controller.host} data-testid="chart" />
      <span data-testid="state">{controller.zoomed ? "zoomed" : "full"}</span>
      <button type="button" onClick={controller.reset}>
        reset
      </button>
      <button type="button" onClick={() => controller.zoomIn()}>
        zoom in
      </button>
    </div>
  )
}

beforeEach(() => {
  echarts.reset()
})

describe("zoomable chart", () => {
  it("installs horizontal inside zoom and restores a zoomed window after option rebuild", async () => {
    const view = render(<Harness />)
    await waitFor(() => expect(echarts.init).toHaveBeenCalled())
    const option = echarts.chart.setOption.mock.calls[0]?.[0] as {
      dataZoom?: { type?: string; xAxisIndex?: number; filterMode?: string }[]
    }
    expect(option.dataZoom?.[0]).toMatchObject({
      type: "inside",
      xAxisIndex: 0,
      filterMode: "none",
    })

    const beforeZoom = echarts.chart.setOption.mock.calls.length
    echarts.setState(20, 60)
    act(() => echarts.listeners.get("dataZoom")?.())
    expect(screen.getByTestId("state")).toHaveTextContent("zoomed")
    // The gesture is handled inside ECharts; the chart option is not rebuilt.
    expect(echarts.chart.setOption.mock.calls.length).toBe(beforeZoom)

    view.rerender(<Harness resetKey="second" />)
    expect(screen.getByTestId("state")).toHaveTextContent("full")
    expect(echarts.chart.dispatchAction).toHaveBeenLastCalledWith({ type: "dataZoom", start: 0, end: 100 })
  })

  it("resets on the control, double click and the 0 key", async () => {
    render(<Harness />)
    await waitFor(() => expect(echarts.init).toHaveBeenCalled())
    const chart = screen.getByTestId("chart")

    act(() => {
      fireEvent.keyDown(chart, { key: "+" })
    })
    expect(chart.getAttribute("aria-keyshortcuts")).toContain("ArrowLeft")
    expect(screen.getByTestId("state")).toHaveTextContent("zoomed")

    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "reset" }))
    })
    expect(screen.getByTestId("state")).toHaveTextContent("full")
    expect(echarts.chart.dispatchAction).toHaveBeenLastCalledWith({ type: "dataZoom", start: 0, end: 100 })

    act(() => {
      fireEvent.keyDown(chart, { key: "+" })
    })
    expect(screen.getByTestId("state")).toHaveTextContent("zoomed")
    act(() => echarts.zrListeners.get("dblclick")?.())
    expect(screen.getByTestId("state")).toHaveTextContent("full")

    act(() => {
      fireEvent.keyDown(chart, { key: "+" })
    })
    expect(screen.getByTestId("state")).toHaveTextContent("zoomed")
    act(() => {
      fireEvent.keyDown(chart, { key: "0" })
    })
    expect(screen.getByTestId("state")).toHaveTextContent("full")
  })

  it("pans with arrow keys only inside a zoomed window", async () => {
    render(<Harness />)
    await waitFor(() => expect(echarts.init).toHaveBeenCalled())
    const chart = screen.getByTestId("chart")

    act(() => {
      fireEvent.keyDown(chart, { key: "ArrowRight" })
    })
    expect(echarts.chart.dispatchAction).toHaveBeenLastCalledWith({ type: "dataZoom", start: 0, end: 100 })

    act(() => {
      fireEvent.keyDown(chart, { key: "+" })
    })
    const zoomedCall = echarts.chart.dispatchAction.mock.calls.at(-1)?.[0] as { start: number; end: number }
    act(() => {
      fireEvent.keyDown(chart, { key: "ArrowRight" })
    })
    const panned = echarts.chart.dispatchAction.mock.calls.at(-1)?.[0] as { start: number; end: number }
    expect(panned.start).toBeGreaterThan(zoomedCall.start)
    expect(panned.end).toBeGreaterThan(zoomedCall.end)
  })
})
