import {
  Activity,
  ArrowUpRight,
  BatteryMedium,
  BookOpen,
  BrainCircuit,
  ChartLine,
  Check,
  Database,
  FlaskConical,
  GitCompareArrows,
  Moon,
  Package,
  Settings,
  Sun,
} from "lucide-react"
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

const nav = [
  {
    label: "数据",
    pages: [
      { to: "/data", name: "电池与数据集", icon: Database },
      { to: "/battery-detail", name: "电池详情", icon: BatteryMedium },
      { to: "/data/overview", name: "数据概览", icon: ChartLine },
      { to: "/data/trends", name: "多曲线对比", icon: ChartLine },
    ],
  },
  {
    label: "实验",
    pages: [
      { to: "/experiments", name: "实验", icon: FlaskConical },
      { to: "/components", name: "组件库", icon: Package },
      { to: "/scheduler", name: "任务与资源", icon: Activity },
    ],
  },
  {
    label: "分析",
    pages: [
      { to: "/analysis/domain-shift", name: "电池域差异分析", icon: GitCompareArrows },
      { to: "/analysis/single-model", name: "单模型预测", icon: BrainCircuit },
      { to: "/analysis/multi-model", name: "多模型结果对比", icon: ChartLine },
    ],
  },
]

const navItem =
  "group flex h-8 items-center gap-2.5 rounded-md px-2 text-sm text-muted-foreground transition-colors hover:bg-sidebar-accent/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring/50 focus-visible:outline-none max-md:justify-center max-md:px-0"
const navItemActive = "bg-sidebar-accent font-medium text-sidebar-accent-foreground"

export function Shell() {
  const location = useLocation()
  const { colorMode, setColorMode } = useTheme()
  const isDark = colorMode === "night" || colorMode === "dark"
  const matchesPath = (to: string) => location.pathname === to || location.pathname.startsWith(`${to}/`)
  const isActive = (to: string) =>
    to === "/data"
      ? ["/data", "/batteries", "/splits"].some((path) => location.pathname === path)
      : matchesPath(to)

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
                  if (page.to.startsWith("/data-layer/")) {
                    return (
                      <a
                        key={page.to}
                        href={page.to}
                        target="_blank"
                        rel="noopener noreferrer"
                        title="在新标签页打开数据层"
                        className={navItem}
                      >
                        <Icon className="size-4 shrink-0" aria-hidden="true" />
                        <span className="max-md:hidden">{page.name}</span>
                        <ArrowUpRight
                          className="ml-auto size-3.5 shrink-0 text-muted-foreground max-md:hidden"
                          aria-hidden="true"
                        />
                        <span className="sr-only">（数据层，在新标签页打开）</span>
                      </a>
                    )
                  }
                  const active = isActive(page.to)
                  return (
                    <Link
                      key={page.to}
                      to={page.to}
                      aria-current={active ? "page" : undefined}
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
            aria-current={location.pathname === "/guide" ? "page" : undefined}
            aria-label="使用指南"
            className={cn(navItem, location.pathname === "/guide" && navItemActive)}
          >
            <BookOpen className="size-4 shrink-0" aria-hidden="true" />
            <span className="max-md:hidden">使用指南</span>
          </Link>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                aria-label="设置"
                className="h-8 w-full justify-start gap-2.5 px-2 text-sm font-normal text-muted-foreground hover:bg-sidebar-accent/60 hover:text-foreground max-md:justify-center max-md:px-0"
              >
                <Settings className="size-4 shrink-0" aria-hidden="true" />
                <span className="max-md:hidden">设置</span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent side="top" align="start" className="w-44">
              <DropdownMenuItem onSelect={() => setColorMode("day")}>
                <Sun aria-hidden="true" />
                浅色主题
                <Check className={cn("ml-auto", !isDark ? "opacity-100" : "opacity-0")} aria-hidden="true" />
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setColorMode("night")}>
                <Moon aria-hidden="true" />
                深色主题
                <Check className={cn("ml-auto", isDark ? "opacity-100" : "opacity-0")} aria-hidden="true" />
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
        <Outlet />
      </main>
    </div>
  )
}
