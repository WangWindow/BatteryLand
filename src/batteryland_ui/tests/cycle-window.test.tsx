import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, render, renderHook } from "@testing-library/react"
import type { ReactNode } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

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
  const init = vi.fn(() => chart)
  return {
    chart,
    state,
    listeners,
    zrListeners,
    init,
    setState: (start: number, end: number) => {
      state.start = start
      state.end = end
    },
    reset: () => {
      state.start = 0
      state.end = 100
      listeners.clear()
      zrListeners.clear()
      init.mockClear()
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

const batteryCycles = vi.hoisted(() => vi.fn())

vi.mock("../src/api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/api/client")>()
  return { ...actual, api: { ...actual.api, batteryCycles } }
})

import { CYCLE_CHART_MAX_POINTS, type CyclePage } from "../src/api/client"
import { CapacityTrajectory } from "../src/components/battery-detail/capacity-trajectory"
import type { CycleRow } from "../src/components/battery-detail/model"
import {
  type CycleWindow,
  isDecimatedCycles,
  useCycleZoomWindow,
} from "../src/components/battery-detail/use-cycle-window"
import { useAbsoluteCycleWindows } from "../src/components/trends/use-absolute-cycles"

function readyPage(number: number[], overrides: Partial<CyclePage> = {}): CyclePage {
  const last = number.at(-1) ?? 0
  return {
    battery_id: "b1",
    start: 0,
    end: last,
    total: number.length,
    number,
    discharge_ah: number.map((value) => 2 - value * 0.0001),
    charge_ah: number.map(() => null),
    ...overrides,
  }
}

function makeWrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  )
}

beforeEach(() => {
  batteryCycles.mockReset()
  echarts.reset()
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe("decimation detection", () => {
  it("requires downsampled with a returned count pinned at the budget", () => {
    expect(
      isDecimatedCycles(readyPage([1], { downsampled: true, max_points: 4000, returned_count: 4000 })),
    ).toBe(true)
    expect(isDecimatedCycles(readyPage([1]))).toBe(false)
    expect(
      isDecimatedCycles(readyPage([1], { downsampled: false, max_points: 4000, returned_count: 1 })),
    ).toBe(false)
    expect(
      isDecimatedCycles(readyPage([1], { downsampled: true, max_points: 4000, returned_count: 1 })),
    ).toBe(false)
    expect(isDecimatedCycles(undefined)).toBe(false)
  })
})

describe("cycle zoom window", () => {
  it("sends one debounced exact request for a decimated series", async () => {
    batteryCycles.mockResolvedValue({ kind: "ready", data: readyPage([100, 150, 200]) })
    const wrapper = makeWrapper()
    const view = renderHook(
      ({ window }: { window: CycleWindow | null }) =>
        useCycleZoomWindow({ batteryId: "b1", window, decimated: true }),
      { wrapper, initialProps: { window: null as CycleWindow | null } },
    )

    await act(async () => {
      await view.rerender({ window: { start: 100, end: 200 } })
    })
    // The zoom is still moving; nothing may be requested yet.
    expect(batteryCycles).not.toHaveBeenCalled()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(299)
    })
    expect(batteryCycles).not.toHaveBeenCalled()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2)
    })
    expect(batteryCycles).toHaveBeenCalledTimes(1)
    expect(batteryCycles.mock.calls[0]).toEqual(["b1", 100, 200, CYCLE_CHART_MAX_POINTS, expect.anything()])
    await act(async () => {})
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(view.result.current.page?.number).toEqual([100, 150, 200])
  })

  it("collapses a moving zoom into one request for the final window", async () => {
    batteryCycles.mockResolvedValue({ kind: "ready", data: readyPage([1]) })
    const wrapper = makeWrapper()
    const view = renderHook(
      ({ window }: { window: CycleWindow | null }) =>
        useCycleZoomWindow({ batteryId: "b1", window, decimated: true }),
      { wrapper, initialProps: { window: null as CycleWindow | null } },
    )

    await act(async () => {
      await view.rerender({ window: { start: 10, end: 90 } })
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })
    await act(async () => {
      await view.rerender({ window: { start: 20, end: 80 } })
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })
    await act(async () => {
      await view.rerender({ window: { start: 25, end: 75 } })
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300)
    })

    expect(batteryCycles).toHaveBeenCalledTimes(1)
    expect(batteryCycles.mock.calls[0]?.slice(0, 4)).toEqual(["b1", 25, 75, CYCLE_CHART_MAX_POINTS])
  })

  it("skips the refetch for a series that was never decimated", async () => {
    const wrapper = makeWrapper()
    const view = renderHook(
      ({ window }: { window: CycleWindow | null }) =>
        useCycleZoomWindow({ batteryId: "b1", window, decimated: false }),
      { wrapper, initialProps: { window: null as CycleWindow | null } },
    )

    await act(async () => {
      await view.rerender({ window: { start: 10, end: 90 } })
      await vi.advanceTimersByTimeAsync(400)
    })
    expect(batteryCycles).not.toHaveBeenCalled()
    expect(view.result.current.page).toBeUndefined()
  })

  it("polls a pending window answer and stops once ready", async () => {
    batteryCycles
      .mockResolvedValueOnce({ kind: "pending", status: "running" })
      .mockResolvedValue({ kind: "ready", data: readyPage([10, 20]) })
    const wrapper = makeWrapper()
    renderHook(
      ({ window }: { window: CycleWindow | null }) =>
        useCycleZoomWindow({ batteryId: "b1", window, decimated: true }),
      { wrapper, initialProps: { window: { start: 10, end: 20 } as CycleWindow | null } },
    )

    await act(async () => {
      await vi.advanceTimersByTimeAsync(300)
    })
    expect(batteryCycles).toHaveBeenCalledTimes(1)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500)
    })
    expect(batteryCycles).toHaveBeenCalledTimes(2)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000)
    })
    expect(batteryCycles).toHaveBeenCalledTimes(2)
  })
})

describe("trajectory zoom reporting", () => {
  const rows: CycleRow[] = Array.from({ length: 1000 }, (_, index) => ({
    number: index + 1,
    discharge: 2,
    charge: null,
  }))

  function renderTrajectory(onZoomWindow: (window: CycleWindow | null) => void) {
    return render(
      <CapacityTrajectory
        battery={{ name: "a.pkl", sourceName: "S", rows, baseline: 2, label: null }}
        unit="relative"
        window="all"
        onZoomWindow={onZoomWindow}
        onUnitChange={vi.fn()}
        onWindowChange={vi.fn()}
        onSelectCycle={vi.fn()}
        onPickComparison={vi.fn()}
        onClearComparison={vi.fn()}
        onRetry={vi.fn()}
        onRetryComparison={vi.fn()}
      />,
    )
  }

  it("reports the settled cycle window with outward rounding", async () => {
    const onZoomWindow = vi.fn()
    renderTrajectory(onZoomWindow)
    expect(echarts.init).toHaveBeenCalled()

    echarts.setState(25, 75)
    act(() => echarts.listeners.get("dataZoom")?.())
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300)
    })
    expect(onZoomWindow).toHaveBeenCalledTimes(1)
    expect(onZoomWindow).toHaveBeenCalledWith({ start: 250, end: 750 })

    echarts.setState(12.3, 48.6)
    act(() => echarts.listeners.get("dataZoom")?.())
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300)
    })
    expect(onZoomWindow).toHaveBeenLastCalledWith({ start: 123, end: 486 })
  })

  it("collapses one gesture into one report and clears on reset", async () => {
    const onZoomWindow = vi.fn()
    renderTrajectory(onZoomWindow)
    expect(echarts.init).toHaveBeenCalled()

    act(() => {
      echarts.setState(30, 70)
      echarts.listeners.get("dataZoom")?.()
      echarts.listeners.get("dataZoom")?.()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200)
      echarts.setState(30, 70)
      echarts.listeners.get("dataZoom")?.()
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(onZoomWindow).toHaveBeenCalledTimes(1)
    expect(onZoomWindow).toHaveBeenCalledWith({ start: 300, end: 700 })

    echarts.setState(0, 100)
    act(() => echarts.listeners.get("dataZoom")?.())
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300)
    })
    expect(onZoomWindow).toHaveBeenLastCalledWith(null)
  })
})

describe("trends cycle windows", () => {
  it("refetches only decimated batteries inside the range", async () => {
    batteryCycles.mockImplementation((id: string) =>
      Promise.resolve({ kind: "ready", data: readyPage([1, 50, 100], { battery_id: id }) }),
    )
    const decimated = new Set(["a"])
    const wrapper = makeWrapper()
    const view = renderHook(
      ({ maxCycle }: { maxCycle: number | null }) =>
        useAbsoluteCycleWindows(["a", "b"], maxCycle, decimated, true),
      { wrapper, initialProps: { maxCycle: null as number | null } },
    )

    await act(async () => {
      await view.rerender({ maxCycle: null })
      await vi.advanceTimersByTimeAsync(400)
    })
    expect(batteryCycles).not.toHaveBeenCalled()

    await act(async () => {
      await view.rerender({ maxCycle: 100 })
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300)
    })
    await act(async () => {})
    expect(batteryCycles).toHaveBeenCalledTimes(1)
    expect(batteryCycles.mock.calls[0]?.slice(0, 4)).toEqual(["a", 0, 100, CYCLE_CHART_MAX_POINTS])
    expect(view.result.current.series.a?.number).toEqual([1, 50, 100])
    expect(view.result.current.series.b).toBeUndefined()
  })

  it("requests nothing without a decimated series", async () => {
    const wrapper = makeWrapper()
    const view = renderHook(
      ({ maxCycle }: { maxCycle: number | null }) =>
        useAbsoluteCycleWindows(["a", "b"], maxCycle, new Set<string>(), true),
      { wrapper, initialProps: { maxCycle: null as number | null } },
    )

    await act(async () => {
      await view.rerender({ maxCycle: 500 })
      await vi.advanceTimersByTimeAsync(400)
    })
    expect(batteryCycles).not.toHaveBeenCalled()
    expect(view.result.current.series).toEqual({})
  })
})
