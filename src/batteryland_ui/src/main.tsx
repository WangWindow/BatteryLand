import "@primer/primitives/dist/css/functional/themes/light.css"
import "@primer/primitives/dist/css/functional/themes/dark.css"
import { ThemeProvider } from "@primer/react/next"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { createBrowserRouter, Navigate, RouterProvider } from "react-router-dom"
import { SelectionProvider } from "./app/context"
import { Shell } from "./app/shell"
import "./styles.css"

const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 30_000, retry: 1, refetchOnWindowFocus: false } },
})
const router = createBrowserRouter([
  {
    Component: Shell,
    HydrateFallback: () => (
      <div className="loading" role="status">
        正在加载工作台
      </div>
    ),
    children: [
      {
        path: "analysis/multi-model",
        lazy: async () => ({ Component: (await import("./pages/multi-model")).default }),
      },
      { index: true, element: <Navigate to="/data" replace /> },
      { path: "data", lazy: async () => ({ Component: (await import("./pages/data")).default }) },
      { path: "batteries", lazy: async () => ({ Component: (await import("./pages/data")).default }) },
      { path: "splits", lazy: async () => ({ Component: (await import("./pages/data")).default }) },
      { path: "components", lazy: async () => ({ Component: (await import("./pages/components")).default }) },
      {
        path: "experiments",
        lazy: async () => ({ Component: (await import("./pages/experiments")).default }),
      },
      {
        path: "experiments/new",
        lazy: async () => ({ Component: (await import("./pages/experiment-editor")).default }),
      },
      {
        path: "experiments/:id",
        lazy: async () => ({ Component: (await import("./pages/experiment-detail")).default }),
      },
      { path: "scheduler", lazy: async () => ({ Component: (await import("./pages/scheduler")).default }) },
      {
        path: "analysis/datasets",
        lazy: async () => ({ Component: (await import("./pages/dataset-analysis")).default }),
      },
      {
        path: "analysis/experiments",
        lazy: async () => ({ Component: (await import("./pages/result-analysis")).default }),
      },
      {
        path: "analysis/domain-shift",
        lazy: async () => ({ Component: (await import("./pages/domain-shift")).default }),
      },
      {
        path: "analysis/single-model",
        lazy: async () => ({ Component: (await import("./pages/single-model")).default }),
      },
    ],
  },
])

const root = document.getElementById("root")
if (!root) throw new Error("Application root is missing")
const initialColorMode = (() => {
  try {
    return window.localStorage.getItem("batteryland.color-mode") === "night" ? "night" : "day"
  } catch {
    return "day"
  }
})()

createRoot(root).render(
  <StrictMode>
    <ThemeProvider colorMode={initialColorMode} dayScheme="light" nightScheme="dark">
      <QueryClientProvider client={queryClient}>
        <SelectionProvider>
          <RouterProvider router={router} />
        </SelectionProvider>
      </QueryClientProvider>
    </ThemeProvider>
  </StrictMode>,
)
