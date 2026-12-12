import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { createBrowserRouter, Navigate, RouterProvider } from "react-router-dom"
import { TooltipProvider } from "@/components/ui/tooltip"
import { retryQuery } from "./api/client"
import { SelectionProvider } from "./app/context"
import { RouteError } from "./app/route-error"
import { Shell } from "./app/shell"
import { AppThemeProvider, initializeTheme } from "./app/theme"
import { BundlePageRoute } from "./features/bundles/runtime"
import "./index.css"

const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 30_000, retry: retryQuery, refetchOnWindowFocus: false } },
})
const router = createBrowserRouter([
  {
    Component: Shell,
    errorElement: <RouteError />,
    HydrateFallback: () => (
      <div className="flex min-h-dvh items-center justify-center text-sm text-muted-foreground" role="status">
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
      {
        path: "data/overview",
        lazy: async () => ({ Component: (await import("./pages/data-overview")).default }),
      },
      {
        path: "battery-detail",
        lazy: async () => ({ Component: (await import("./pages/battery-detail")).default }),
      },
      {
        path: "data/trends",
        lazy: async () => ({ Component: (await import("./pages/trends")).default }),
      },
      {
        path: "data/federated",
        lazy: async () => ({ Component: (await import("./pages/federated-splits")).default }),
      },
      { path: "batteries", lazy: async () => ({ Component: (await import("./pages/data")).default }) },
      { path: "splits", lazy: async () => ({ Component: (await import("./pages/data")).default }) },
      { path: "components", lazy: async () => ({ Component: (await import("./pages/components")).default }) },
      { path: "weights", lazy: async () => ({ Component: (await import("./pages/weights")).default }) },
      {
        path: "guide",
        lazy: async () => ({ Component: (await import("./pages/guide")).GuideIndex }),
      },
      {
        path: "guide/:slug",
        lazy: async () => ({ Component: (await import("./pages/guide")).GuideRoute }),
      },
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
        path: "system/operation-logs",
        lazy: async () => ({ Component: (await import("./pages/operation-logs")).default }),
      },
      {
        path: "system/bundles",
        lazy: async () => ({ Component: (await import("./pages/bundles")).default }),
      },
      { path: "analysis/datasets", element: <Navigate to="/data?view=datasets" replace /> },
      { path: "analysis/experiments", element: <Navigate to="/experiments" replace /> },
      {
        path: "analysis/domain-shift",
        lazy: async () => ({ Component: (await import("./pages/domain-shift")).default }),
      },
      {
        path: "analysis/runs",
        lazy: async () => ({ Component: (await import("./pages/analysis-runs")).default }),
      },
      {
        path: "analysis/runs/:id",
        lazy: async () => ({ Component: (await import("./pages/analysis-run-detail")).default }),
      },
      {
        path: "analysis/single-model",
        lazy: async () => ({ Component: (await import("./pages/single-model")).default }),
      },
      { path: "*", Component: BundlePageRoute },
    ],
  },
])

const root = document.getElementById("root")
if (!root) throw new Error("Application root is missing")
initializeTheme()

createRoot(root).render(
  <StrictMode>
    <AppThemeProvider>
      <TooltipProvider>
        <QueryClientProvider client={queryClient}>
          <SelectionProvider>
            <RouterProvider router={router} />
          </SelectionProvider>
        </QueryClientProvider>
      </TooltipProvider>
    </AppThemeProvider>
  </StrictMode>,
)
