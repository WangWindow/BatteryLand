import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from "react"

/** Persisted preference values kept for compatibility with the previous theme. */
export const THEME_STORAGE_KEY = "batteryland.color-mode"

export type ColorMode = "day" | "night"
export type ColorModeInput = ColorMode | "light" | "dark" | "system"

export interface ThemeContextValue {
  /**
   * Friendly mode used by existing consumers. Runtime values are `day` or
   * `night`; the light/dark aliases stay in the type for legacy comparisons.
   */
  colorMode: ColorMode | "light" | "dark"
  /** Concrete mode applied to the document, useful for charts and editors. */
  resolvedMode: "light" | "dark"
  setColorMode: (mode: ColorModeInput) => void
}

const ThemeContext = createContext<ThemeContextValue | null>(null)

function systemColorMode(): ColorMode {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return "day"
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "night" : "day"
}

function readStoredMode(): ColorMode | null {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY)
    if (stored === "night" || stored === "dark") return "night"
    if (stored === "day" || stored === "light") return "day"
  } catch {
    // Theme selection still works when browser storage is unavailable.
  }
  return null
}

function applyColorMode(mode: ColorMode) {
  const root = document.documentElement
  const resolved = mode === "night" ? "dark" : "light"
  root.classList.toggle("dark", resolved === "dark")
  root.dataset.colorMode = resolved
  root.dataset.lightTheme = "light"
  root.dataset.darkTheme = "dark"
  root.style.colorScheme = resolved
}

/**
 * Applies the persisted or system theme before the first render to avoid a flash.
 * Call once from the application entry point.
 */
export function initializeTheme(): ColorMode {
  const mode = readStoredMode() ?? systemColorMode()
  applyColorMode(mode)
  return mode
}

/**
 * Provides the BatteryLand color mode and keeps `day`/`night` storage semantics.
 * The wrapper keeps the previous theme-root marker used by browser checks.
 */
export function AppThemeProvider({ children }: { children: ReactNode }) {
  const [colorMode, setModeState] = useState<ColorMode>(() => readStoredMode() ?? systemColorMode())
  const [hasExplicitPreference, setHasExplicitPreference] = useState(() => readStoredMode() !== null)

  useLayoutEffect(() => {
    applyColorMode(colorMode)
  }, [colorMode])

  useEffect(() => {
    if (hasExplicitPreference || typeof window.matchMedia !== "function") return
    const query = window.matchMedia("(prefers-color-scheme: dark)")
    const handleChange = () => setModeState(query.matches ? "night" : "day")
    query.addEventListener?.("change", handleChange)
    return () => query.removeEventListener?.("change", handleChange)
  }, [hasExplicitPreference])

  const setColorMode = useCallback((next: ColorModeInput) => {
    if (next === "system") {
      setHasExplicitPreference(false)
      setModeState(systemColorMode())
      try {
        window.localStorage.removeItem(THEME_STORAGE_KEY)
      } catch {
        // Ignore unavailable storage.
      }
      return
    }
    const mode = next === "light" ? "day" : next === "dark" ? "night" : next
    setHasExplicitPreference(true)
    setModeState(mode)
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, mode)
    } catch {
      // Ignore unavailable storage.
    }
  }, [])

  const value = useMemo<ThemeContextValue>(
    () => ({
      colorMode,
      resolvedMode: colorMode === "night" ? "dark" : "light",
      setColorMode,
    }),
    [colorMode, setColorMode],
  )

  return (
    <ThemeContext.Provider value={value}>
      <div
        data-component="ThemeProvider"
        data-color-mode={value.resolvedMode}
        data-light-theme="light"
        data-dark-theme="dark"
        className="min-h-dvh"
      >
        {children}
      </div>
    </ThemeContext.Provider>
  )
}

/**
 * Reads the current theme. Returns a safe light fallback outside the provider so
 * chart and editor components remain renderable in isolated tests.
 */
export function useTheme(): ThemeContextValue {
  const context = useContext(ThemeContext)
  if (context) return context
  const isDark = typeof document !== "undefined" && document.documentElement.dataset.colorMode === "dark"
  return {
    colorMode: isDark ? "night" : "day",
    resolvedMode: isDark ? "dark" : "light",
    setColorMode: () => undefined,
  }
}
