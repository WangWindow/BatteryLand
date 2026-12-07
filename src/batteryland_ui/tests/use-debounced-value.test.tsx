import { act, renderHook } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { useDebouncedValue } from "../src/lib/use-debounced-value"

describe("useDebouncedValue", () => {
  it("keeps the raw value until the delay elapses, then settles", () => {
    vi.useFakeTimers()
    try {
      const view = renderHook(({ value }) => useDebouncedValue(value, 300), {
        initialProps: { value: "a" },
      })
      expect(view.result.current).toBe("a")

      act(() => view.rerender({ value: "ab" }))
      expect(view.result.current).toBe("a")

      act(() => {
        vi.advanceTimersByTime(299)
      })
      expect(view.result.current).toBe("a")

      act(() => {
        vi.advanceTimersByTime(1)
      })
      expect(view.result.current).toBe("ab")
    } finally {
      vi.useRealTimers()
    }
  })

  it("does not update when the value returns to the settled one before the delay", () => {
    vi.useFakeTimers()
    try {
      const view = renderHook(({ value }) => useDebouncedValue(value, 300), {
        initialProps: { value: "a" },
      })
      act(() => view.rerender({ value: "b" }))
      act(() => {
        vi.advanceTimersByTime(200)
      })
      act(() => view.rerender({ value: "a" }))
      act(() => {
        vi.advanceTimersByTime(400)
      })
      expect(view.result.current).toBe("a")
    } finally {
      vi.useRealTimers()
    }
  })
})
