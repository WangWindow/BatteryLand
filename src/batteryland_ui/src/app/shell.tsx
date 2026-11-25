import {
  AiModelIcon,
  BeakerIcon,
  DatabaseIcon,
  GearIcon,
  GitCompareIcon,
  GraphIcon,
  MoonIcon,
  PackageIcon,
  PulseIcon,
  SunIcon,
} from "@primer/octicons-react"
import { ActionList, ActionMenu, BaseStyles, NavList } from "@primer/react"
import { useTheme } from "@primer/react/next"
import { Link, NavLink, Outlet, useLocation } from "react-router-dom"

const nav = [
  {
    label: "数据",
    pages: [
      { to: "/data", name: "电池与数据集", icon: DatabaseIcon },
      { to: "/data-layer/", name: "电池详情", icon: DatabaseIcon },
      { to: "/data-layer/overview", name: "数据概览", icon: GraphIcon },
      { to: "/data-layer/trends", name: "多曲线对比", icon: GraphIcon },
    ],
  },
  {
    label: "实验",
    pages: [
      { to: "/experiments", name: "实验", icon: BeakerIcon },
      { to: "/components", name: "组件库", icon: PackageIcon },
      { to: "/scheduler", name: "任务与资源", icon: PulseIcon },
    ],
  },
  {
    label: "分析",
    pages: [
      { to: "/analysis/datasets", name: "数据集比较", icon: GraphIcon },
      { to: "/analysis/experiments", name: "实验结果比较", icon: GraphIcon },
      { to: "/analysis/domain-shift", name: "电池域差异分析", icon: GitCompareIcon },
      { to: "/analysis/single-model", name: "单模型预测", icon: AiModelIcon },
      { to: "/analysis/multi-model", name: "多模型结果对比", icon: GraphIcon },
    ],
  },
]

export function Shell() {
  const location = useLocation()
  const { colorMode, setColorMode } = useTheme()
  const isDark = colorMode === "night" || colorMode === "dark"
  const matchesPath = (to: string) => location.pathname === to || location.pathname.startsWith(`${to}/`)

  function chooseColorMode(mode: "day" | "night") {
    setColorMode(mode)
    try {
      window.localStorage.setItem("batteryland.color-mode", mode)
    } catch {
      // Theme changes still work when browser storage is unavailable.
    }
  }

  return (
    <BaseStyles>
      <div className="workbench">
        <a className="skip-link" href="#main">
          跳到主内容
        </a>
        <aside className="sidebar">
          <Link to="/data" className="brand">
            <BeakerIcon size={23} />
            <span>BatteryLand</span>
          </Link>
          <NavList aria-label="主导航">
            {nav.map((group) => (
              <NavList.Group key={group.label}>
                <NavList.GroupHeading>{group.label}</NavList.GroupHeading>
                {group.pages.map((page) =>
                  page.to.startsWith("/data-layer/") ? (
                    <NavList.Item
                      key={page.to}
                      as="a"
                      href={page.to}
                      target="_blank"
                      rel="noopener noreferrer"
                      title="在新标签页打开数据层"
                    >
                      <NavList.LeadingVisual>
                        <page.icon />
                      </NavList.LeadingVisual>
                      {page.name}
                      <span className="data-layer-external-mark" aria-hidden="true">
                        ↗
                      </span>
                      <span className="sr-only">（数据层，在新标签页打开）</span>
                    </NavList.Item>
                  ) : (
                    <NavList.Item
                      key={page.to}
                      as={NavLink}
                      to={page.to}
                      aria-current={
                        (
                          page.to === "/data"
                            ? ["/data", "/batteries", "/splits"].some(matchesPath)
                            : matchesPath(page.to)
                        )
                          ? "page"
                          : undefined
                      }
                    >
                      <NavList.LeadingVisual>
                        <page.icon />
                      </NavList.LeadingVisual>
                      {page.name}
                    </NavList.Item>
                  ),
                )}
              </NavList.Group>
            ))}
          </NavList>
          <div className="sidebar-settings">
            <ActionMenu>
              <ActionMenu.Button
                aria-label="设置"
                leadingVisual={GearIcon}
                trailingAction={null}
                className="sidebar-settings-button"
              >
                <span className="sidebar-settings-label">设置</span>
              </ActionMenu.Button>
              <ActionMenu.Overlay side="outside-top" align="start">
                <ActionList selectionVariant="single">
                  <ActionList.Group title="主题">
                    <ActionList.Item selected={!isDark} onSelect={() => chooseColorMode("day")}>
                      <ActionList.LeadingVisual>
                        <SunIcon />
                      </ActionList.LeadingVisual>
                      浅色主题
                    </ActionList.Item>
                    <ActionList.Item selected={isDark} onSelect={() => chooseColorMode("night")}>
                      <ActionList.LeadingVisual>
                        <MoonIcon />
                      </ActionList.LeadingVisual>
                      深色主题
                    </ActionList.Item>
                  </ActionList.Group>
                </ActionList>
              </ActionMenu.Overlay>
            </ActionMenu>
          </div>
        </aside>
        <div className="workspace">
          <main id="main" tabIndex={-1}>
            <Outlet />
          </main>
        </div>
      </div>
    </BaseStyles>
  )
}
