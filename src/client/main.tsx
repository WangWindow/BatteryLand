import { QueryClientProvider } from "@tanstack/react-query"
import { App, ConfigProvider, type ConfigProviderProps } from "antd"
import zhCN from "antd/locale/zh_CN"
import { StrictMode, useEffect, useMemo, useState } from "react"
import { createRoot } from "react-dom/client"
import { queryClient } from "./api/query"
import { getPreference, setPreference } from "./ui/preferences"
import { listenForErrors } from "./ui/problems"
import { palette, workbenchTheme } from "./ui/theme"
import { Workbench } from "./workbench/Workbench"
import "./ui/base.css"

const systemTheme = window.matchMedia("(prefers-color-scheme: dark)")
const modal = {
  centered: true,
  styles: {
    container: { display: "flex", flexDirection: "column", maxHeight: "calc(100dvh - 40px)" },
    body: { minHeight: 0, overflowY: "auto", overscrollBehavior: "contain" },
  },
} satisfies ConfigProviderProps["modal"]

function Product() {
  const [preference, setTheme] = useState(() => getPreference("theme") ?? "system")
  const [systemDark, setSystemDark] = useState(systemTheme.matches)
  const dark = preference === "system" ? systemDark : preference === "dark"
  const theme = useMemo(() => workbenchTheme(dark), [dark])
  useEffect(() => {
    const sync = () => setSystemDark(systemTheme.matches)
    systemTheme.addEventListener("change", sync)
    return () => systemTheme.removeEventListener("change", sync)
  }, [])
  useEffect(() => {
    setPreference("theme", preference)
    listenForErrors()
    const root = document.documentElement
    root.style.colorScheme = dark ? "dark" : "light"
    for (const [key, value] of Object.entries(palette(dark))) root.style.setProperty(`--${key}`, value)
  }, [preference, dark])

  return (
    <ConfigProvider locale={zhCN} theme={theme} modal={modal}>
      <QueryClientProvider client={queryClient}>
        <App>
          <Workbench dark={dark} preference={preference} onTheme={setTheme} />
        </App>
      </QueryClientProvider>
    </ConfigProvider>
  )
}

const root = document.getElementById("root")
if (root)
  createRoot(root).render(
    <StrictMode>
      <Product />
    </StrictMode>,
  )
