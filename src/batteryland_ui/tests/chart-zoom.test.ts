import { describe, expect, it } from "vitest"
import {
  FULL_ZOOM,
  isZoomed,
  MIN_ZOOM_SPAN,
  normalizeZoom,
  panZoom,
  resetZoom,
  zoomRange,
} from "../src/components/battery-detail/zoom"

describe("chart zoom window", () => {
  it("starts at the full range and detects zoom", () => {
    expect(isZoomed(FULL_ZOOM)).toBe(false)
    expect(isZoomed({ start: 0, end: 99 })).toBe(true)
    expect(isZoomed({ start: 1, end: 100 })).toBe(true)
    expect(isZoomed({ start: 0, end: 100 })).toBe(false)
  })

  it("clamps values into 0–100 and rejects inverted windows", () => {
    expect(normalizeZoom({ start: -20, end: 140 })).toEqual({ start: 0, end: 100 })
    expect(normalizeZoom({ start: 80, end: 20 })).toEqual(FULL_ZOOM)
    expect(normalizeZoom({ start: Number.NaN, end: 60 })).toEqual({ start: 0, end: 60 })
  })

  it("keeps at least the minimum visible span", () => {
    const range = normalizeZoom({ start: 50, end: 50.01 })
    expect(range.end - range.start).toBeCloseTo(MIN_ZOOM_SPAN, 10)
    expect(range.start).toBeGreaterThanOrEqual(0)
    expect(range.end).toBeLessThanOrEqual(100)
  })

  it("zooms around the centre without leaving the axis", () => {
    expect(zoomRange(FULL_ZOOM, 0.5)).toEqual({ start: 25, end: 75 })
    expect(zoomRange({ start: 0, end: 50 }, 0.5)).toEqual({ start: 12.5, end: 37.5 })
    expect(zoomRange({ start: 80, end: 100 }, 0.5)).toEqual({ start: 85, end: 95 })
    expect(zoomRange({ start: 25, end: 75 }, 2)).toEqual({ start: 0, end: 100 })
  })

  it("pans by a fraction of the visible window and stops at the edges", () => {
    expect(panZoom({ start: 20, end: 60 }, 0.25)).toEqual({ start: 30, end: 70 })
    expect(panZoom({ start: 20, end: 60 }, -0.25)).toEqual({ start: 10, end: 50 })
    expect(panZoom({ start: 0, end: 40 }, -1)).toEqual({ start: 0, end: 40 })
    expect(panZoom({ start: 80, end: 100 }, 1)).toEqual({ start: 80, end: 100 })
    expect(panZoom(FULL_ZOOM, 0.5)).toEqual(FULL_ZOOM)
  })

  it("resets to a fresh full-range object", () => {
    const first = resetZoom()
    const second = resetZoom()
    expect(first).toEqual(FULL_ZOOM)
    expect(second).not.toBe(first)
    expect(second).not.toBe(FULL_ZOOM)
  })
})
