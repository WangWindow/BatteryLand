import {
  Activity,
  BookOpen,
  BrainCircuit,
  ChartLine,
  Check,
  Database,
  FlaskConical,
  GitCompareArrows,
  type LucideIcon,
  Monitor,
  Moon,
  Network,
  Package,
  Palette,
  ScrollText,
  Server,
  Sun,
  Weight,
} from "lucide-react"
import { createContext, useContext, useEffect, useState } from "react"
import { Link, Outlet, useLocation } from "react-router-dom"
import { useTheme } from "@/app/theme"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { cn } from "@/lib/utils"

export type NavPage = { to: string; name: string; icon: LucideIcon }
export type NavGroup = { label: string; pages: NavPage[] }

export const nav: NavGroup[] = [
  {
    label: "数据",
    pages: [
      { to: "/data", name: "电池与数据集", icon: Database },
      { to: "/data/overview", name: "数据概览", icon: ChartLine },
      { to: "/data/trends", name: "多曲线对比", icon: ChartLine },
    ],
  },
  {
    label: "实验",
    pages: [
      { to: "/experiments", name: "实验", icon: FlaskConical },
      { to: "/weights", name: "模型权重", icon: Weight },
      { to: "/components", name: "组件库", icon: Package },
    ],
  },
  {
    label: "联邦学习",
    pages: [
      { to: "/federated/server", name: "服务端", icon: Server },
      { to: "/federated/experiments", name: "联邦实验", icon: Network },
    ],
  },
  {
    label: "分析",
    pages: [
      { to: "/analysis/domain-shift", name: "域差异分析", icon: GitCompareArrows },
      { to: "/analysis/single-model", name: "单模型预测", icon: BrainCircuit },
      { to: "/analysis/multi-model", name: "多模型对比", icon: ChartLine },
    ],
  },
  {
    label: "系统",
    pages: [
      { to: "/scheduler", name: "调度与资源", icon: Activity },
      { to: "/system/operation-logs", name: "操作日志", icon: ScrollText },
    ],
  },
]

/** The one active navigation entry for a pathname, with the old /data aliases. */
export function navActive(pathname: string, to: string, federatedExperiment = false): boolean {
  if (to === "/federated/experiments") {
    return (
      pathname.startsWith("/federated/experiments") ||
      (federatedExperiment && pathname.startsWith("/experiments/"))
    )
  }
  if (to === "/experiments" && federatedExperiment && pathname.startsWith("/experiments/")) {
    return false
  }
  if (to === "/data") return ["/data", "/batteries", "/splits"].includes(pathname)
  return pathname === to || pathname.startsWith(`${to}/`)
}

/**
 * Lets the shared experiment editor and detail page say whether the experiment
 * they hold is federated, so the sidebar highlights the independent entry.
 */
const FederatedExperimentContext = createContext<((active: boolean) => void) | null>(null)

export function useFederatedExperimentHighlight(active: boolean): void {
  const setActive = useContext(FederatedExperimentContext)
  useEffect(() => {
    if (!setActive) return
    setActive(active)
    return () => setActive(false)
  }, [active, setActive])
}

const navItem =
  "group flex h-8 items-center gap-2.5 rounded-md px-2 text-sm text-muted-foreground transition-colors hover:bg-sidebar-accent/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring/50 focus-visible:outline-none max-md:justify-center max-md:px-0"
const navItemActive = "bg-sidebar-accent font-medium text-sidebar-accent-foreground"

export function Shell() {
  const location = useLocation()
  const { colorMode, followsSystem, setColorMode } = useTheme()
  const isDark = colorMode === "night"
  const [federatedExperiment, setFederatedExperiment] = useState(false)
  const isActive = (to: string) => navActive(location.pathname, to, federatedExperiment)

  return (
    <div className="workbench grid min-h-dvh grid-cols-[218px_minmax(0,1fr)] bg-background text-foreground max-md:grid-cols-[64px_minmax(0,1fr)]">
      <a
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-3 focus:z-50 focus:rounded-md focus:border focus:border-ring focus:bg-background focus:px-3 focus:py-2 focus:text-sm focus:ring-2 focus:ring-ring/40"
        href="#main"
      >
        跳到主内容
      </a>
      <aside className="sticky top-0 flex h-dvh flex-col overflow-hidden border-r border-sidebar-border bg-sidebar px-3 py-4 max-md:px-2">
        <Link
          to="/data"
          className="mb-7 flex h-9 items-center gap-2.5 rounded-md px-2 text-[17px] font-semibold tracking-tight text-foreground hover:text-foreground max-md:mb-5 max-md:justify-center max-md:px-0"
        >
          <FlaskConical className="size-[22px] shrink-0 text-primary" aria-hidden="true" />
          <span className="max-md:hidden">BatteryLand</span>
        </Link>
        <nav aria-label="主导航" className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto pb-4">
          {nav.map((group) => (
            <div key={group.label}>
              <h3 className="mb-1 px-2 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase max-md:hidden">
                {group.label}
              </h3>
              <div className="flex flex-col gap-0.5">
                {group.pages.map((page) => {
                  const Icon = page.icon
                  const active = isActive(page.to)
                  return (
                    <Link
                      key={page.to}
                      to={page.to}
                      aria-current={active ? "page" : undefined}
                      aria-label={page.name}
                      title={page.name}
                      className={cn(navItem, active && navItemActive)}
                    >
                      <Icon className="size-4 shrink-0" aria-hidden="true" />
                      <span className="max-md:hidden">{page.name}</span>
                    </Link>
                  )
                })}
              </div>
            </div>
          ))}
        </nav>
        <div className="mt-auto flex flex-col gap-1 border-t border-sidebar-border pt-3">
          <Link
            to="/guide"
            aria-current={location.pathname.startsWith("/guide") ? "page" : undefined}
            aria-label="使用指南"
            className={cn(navItem, location.pathname.startsWith("/guide") && navItemActive)}
          >
            <BookOpen className="size-4 shrink-0" aria-hidden="true" />
            <span className="max-md:hidden">使用指南</span>
          </Link>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                aria-label="外观"
                className="h-8 w-full justify-start gap-2.5 px-2 text-sm font-normal text-muted-foreground hover:bg-sidebar-accent/60 hover:text-foreground max-md:justify-center max-md:px-0"
              >
                <Palette className="size-4 shrink-0" aria-hidden="true" />
                <span className="max-md:hidden">外观</span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent side="top" align="start" className="w-44">
              <DropdownMenuItem onSelect={() => setColorMode("system")}>
                <Monitor aria-hidden="true" />
                跟随系统
                <Check
                  className={cn("ml-auto", followsSystem ? "opacity-100" : "opacity-0")}
                  aria-hidden="true"
                />
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setColorMode("day")}>
                <Sun aria-hidden="true" />
                浅色主题
                <Check
                  className={cn("ml-auto", !followsSystem && !isDark ? "opacity-100" : "opacity-0")}
                  aria-hidden="true"
                />
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setColorMode("night")}>
                <Moon aria-hidden="true" />
                深色主题
                <Check
                  className={cn("ml-auto", !followsSystem && isDark ? "opacity-100" : "opacity-0")}
                  aria-hidden="true"
                />
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </aside>
      <main
        id="main"
        tabIndex={-1}
        className="mx-auto w-full max-w-[1500px] px-6 py-8 pb-16 outline-none lg:px-10 max-md:px-4 max-md:py-6"
      >
        <FederatedExperimentContext.Provider value={setFederatedExperiment}>
          <Outlet />
        </FederatedExperimentContext.Provider>
      </main>
    </div>
  )
}
