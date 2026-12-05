/** Horizontal zoom window expressed as percentages of the full data range. */
export type ZoomRange = { start: number; end: number }

export const FULL_ZOOM: ZoomRange = { start: 0, end: 100 }
/** Refuse to zoom in past half a percent; below that the axis is unusable. */
export const MIN_ZOOM_SPAN = 0.5
/** Keyboard zoom step for the + / - keys. */
export const KEY_ZOOM_FACTOR = 0.7
/** Keyboard pan step as a fraction of the visible window. */
export const KEY_PAN_FRACTION = 0.2

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value))
}

/** Keep a window inside 0–100 and never thinner than the minimum span. */
export function normalizeZoom(range: ZoomRange): ZoomRange {
  let start = Number.isFinite(range.start) ? clamp(range.start, 0, 100) : 0
  let end = Number.isFinite(range.end) ? clamp(range.end, 0, 100) : 100
  if (end <= start) return { ...FULL_ZOOM }
  const span = end - start
  if (span < MIN_ZOOM_SPAN) {
    const middle = (start + end) / 2
    start = clamp(middle - MIN_ZOOM_SPAN / 2, 0, 100 - MIN_ZOOM_SPAN)
    end = start + MIN_ZOOM_SPAN
  }
  return { start, end }
}

/** True when the window no longer covers the whole axis. */
export function isZoomed(range: ZoomRange, epsilon = 0.01): boolean {
  const normalized = normalizeZoom(range)
  return normalized.start > epsilon || normalized.end < 100 - epsilon
}

/**
 * Zoom around the centre of the current window. `factor` below one zooms in,
 * above one zooms out.
 */
export function zoomRange(range: ZoomRange, factor: number): ZoomRange {
  const current = normalizeZoom(range)
  if (!Number.isFinite(factor) || factor <= 0) return current
  const span = current.end - current.start
  const nextSpan = clamp(span * factor, MIN_ZOOM_SPAN, 100)
  const centre = (current.start + current.end) / 2
  let start = centre - nextSpan / 2
  let end = centre + nextSpan / 2
  if (start < 0) {
    end -= start
    start = 0
  }
  if (end > 100) {
    start -= end - 100
    end = 100
  }
  return normalizeZoom({ start, end })
}

/** Shift the window by a fraction of its own width; positive moves right. */
export function panZoom(range: ZoomRange, fraction: number): ZoomRange {
  const current = normalizeZoom(range)
  if (!isZoomed(current) || !Number.isFinite(fraction)) return current
  const span = current.end - current.start
  const shift = span * fraction
  const start = clamp(current.start + shift, 0, 100 - span)
  return normalizeZoom({ start, end: start + span })
}

/** The full range used by double-click and the reset control. */
export function resetZoom(): ZoomRange {
  return { ...FULL_ZOOM }
}
