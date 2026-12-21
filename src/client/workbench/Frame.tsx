import { Drawer, Splitter } from "antd"
import { Activity, BookOpenText, CircleCheck, Cpu, Settings2, Terminal, TriangleAlert } from "lucide-react"
import { type ReactNode, useEffect, useState } from "react"
import type { Library, Source } from "../../contracts/http/data"
import type { Task } from "../../contracts/http/system"
import { InspectionStatus } from "../features/data/Inspection"
import type { Browse } from "../features/data/Overview"
import { totals } from "../features/data/summary"
import { RunningStatus } from "../features/runs/RunningStatus"
import { AsyncView } from "../ui/AsyncView"
import { count } from "../ui/format"
import { getPreference, setPreference } from "../ui/preferences"
import BottomPanel, { type Panel } from "./BottomPanel"
import { Header } from "./Header"
import { type Page, pages, ResourceSidebar, sections, useNarrowWindow } from "./navigation"
import { ProblemButton } from "./ProblemPanel"
import { type Appearance, Settings, SettingsMenu } from "./Settings"
import { environmentGroup, openSettings, type useSettingsLocation } from "./settingsLocation"

interface Layout {
  sidebar: boolean
  width: number
  panel: boolean
  height: number
  tab: Panel
}

const initial: Layout = { sidebar: true, width: 232, panel: false, height: 204, tab: "logs" }

function restoreLayout(key: string): Layout {
  try {
    const saved: Partial<Layout> = JSON.parse(getPreference(key) ?? "{}")
    return {
      sidebar: saved.sidebar !== false,
      width:
        typeof saved.width === "number" && Number.isFinite(saved.width) && saved.width >= 184
          ? saved.width
          : initial.width,
      panel: saved.panel === true,
      height:
        typeof saved.height === "number" && Number.isFinite(saved.height) && saved.height >= 100
          ? saved.height
          : initial.height,
      tab: saved.tab === "tasks" ? "tasks" : "logs",
    }
  } catch {
    return initial
  }
}

interface Props extends Appearance {
  library: Library
  source?: Source
  page: Page
  documentOpen: boolean
  busy: boolean
  connection: "online" | "offline" | "changed"
  drawer: boolean
  setDrawer: (open: boolean) => void
  resources: ReactNode
  children: ReactNode
  browse: Browse
  navigate: (page: Page) => void
  onInspect: (id: string) => void
  settings: ReturnType<typeof useSettingsLocation>
  reading: boolean
  onGuide: () => void
  openFile: () => void
  create: () => void
  showTask: (task: Task) => void
  showRun: (id: string) => void
}

/** Layout owns window geometry. The document and experiment sessions outlive every resize. */
export function Frame({
  library,
  source,
  page,
  documentOpen,
  busy,
  connection,
  drawer,
  setDrawer,
  resources,
  children,
  browse,
  navigate,
  onInspect,
  reading,
  settings,
  onGuide,
  openFile,
  create,
  showTask,
  showRun,
  dark,
  preference,
  onTheme,
}: Props) {
  const key = `layout.${library.instance}`
  const [layout, setLayout] = useState(() => restoreLayout(key))
  const { sidebar, panel, tab, width, height } = layout
  const environment = environmentGroup(settings?.key)
  const supplemental = reading || !!settings
  const navigation = settings ? <SettingsMenu group={settings.key} onPick={() => setDrawer(false)} /> : resources
  const total = totals(source)
  const narrow = useNarrowWindow()
  const [contents, setContents] = useState(true)
  const side = (supplemental ? contents : sidebar) && !narrow
  useEffect(() => setPreference(key, JSON.stringify(layout)), [layout, key])
  const change = (patch: Partial<Layout>) => setLayout((previous) => ({ ...previous, ...patch }))
  const resizeSidebar = ([next]: number[]) => {
    if (side && next && next >= 184) change({ width: Math.round(next) })
  }
  const resizePanel = ([, next]: number[]) => {
    if (panel && next && next >= 100) change({ height: Math.round(next) })
  }
  const toggleResources = () => {
    if (narrow) setDrawer(!drawer)
    else if (supplemental) setContents(!contents)
    else change({ sidebar: !sidebar })
  }
  const togglePanel = (next: Panel = tab) => change({ tab: next, panel: !panel || tab !== next })
  useEffect(() => {
    const show = () => setLayout((previous) => ({ ...previous, tab: "problems", panel: true }))
    window.addEventListener("batteryland:problems", show)
    return () => window.removeEventListener("batteryland:problems", show)
  }, [])
  function openActivity(next: Page) {
    if (!supplemental && next === page && !documentOpen) return toggleResources()
    navigate(next)
    setDrawer(false)
  }
  return (
    <div className="workbench">
      <Header
        dark={dark}
        canSearch={!!source && !supplemental}
        onGuide={onGuide}
        onTheme={() => onTheme(dark ? "light" : "dark")}
        onSearch={(search) => browse({ search })}
        onOpen={openFile}
        onNew={create}
        onResources={toggleResources}
        onPanel={() => togglePanel()}
      />
      <div className="workarea">
        <nav className="activities" aria-label="工作台">
          {pages.map((key) => {
            const { label, title, icon: Icon } = sections[key]
            const current = !supplemental && page === key && !documentOpen
            const addSource = key === "files" && !source
            return (
              <button
                type="button"
                key={key}
                aria-pressed={current}
                onClick={() => openActivity(key)}
                disabled={addSource && busy}
                title={addSource ? `${title} · 添加数据源` : current ? `${title} · 切换资源栏` : title}
              >
                <Icon />
                {label}
              </button>
            )
          })}
          <div className="spacer" />
          <button
            type="button"
            aria-pressed={environment}
            onClick={environment ? toggleResources : () => openSettings("system")}
            title="系统资源与 Python 环境"
          >
            <Cpu />
            环境
          </button>
          <button
            type="button"
            aria-pressed={reading}
            onClick={reading ? toggleResources : onGuide}
            title={reading ? "切换文档目录" : "文档 (F1)"}
          >
            <BookOpenText />
            文档
          </button>
          <button
            type="button"
            title="设置 (Ctrl+,)"
            aria-pressed={!!settings && !environment}
            onClick={settings && !environment ? toggleResources : () => openSettings()}
          >
            <Settings2 />
            设置
          </button>
        </nav>
        <Splitter className="main-split" lazy onResize={resizeSidebar} onResizeEnd={resizeSidebar}>
          <Splitter.Panel min={side ? 184 : 0} max="40%" size={side ? width : 0} resizable={side}>
            {side && navigation}
          </Splitter.Panel>
          <Splitter.Panel>
            <Splitter orientation="vertical" lazy onResize={resizePanel} onResizeEnd={resizePanel}>
              <Splitter.Panel min="36%">
                <main className={`editor-area${supplemental ? " reading" : ""}`}>
                  <ResourceSidebar value={side}>
                    {children}
                    {settings && (
                      <AsyncView label="设置">
                        <Settings
                          key={settings.key}
                          group={settings.key}
                          onOpen={showTask}
                          onRun={showRun}
                          onInspect={onInspect}
                          library={library}
                          preference={preference}
                          onTheme={onTheme}
                          onMenu={narrow ? toggleResources : undefined}
                          onReset={() => {
                            setLayout(initial)
                            setContents(true)
                          }}
                        />
                      </AsyncView>
                    )}
                  </ResourceSidebar>
                </main>
              </Splitter.Panel>
              <Splitter.Panel min={panel ? 100 : 0} max="60%" size={panel ? height : 0} resizable={panel}>
                {panel && (
                  <AsyncView label="底部面板">
                    <BottomPanel
                      build={library.buildId}
                      tab={tab}
                      onChange={(tab) => change({ tab })}
                      onOpen={showTask}
                      onInspect={onInspect}
                      onRun={showRun}
                      onClose={() => change({ panel: false })}
                    />
                  </AsyncView>
                )}
              </Splitter.Panel>
            </Splitter>
          </Splitter.Panel>
        </Splitter>
      </div>
      <footer className="status-bar">
        <button type="button" onClick={() => openSettings("service")}>
          {connection !== "online" ? <TriangleAlert className="negative" /> : <CircleCheck className="positive" />}
          {connection === "changed" ? "服务已切换" : connection === "offline" ? "正在重连" : "本机已连接"}
        </button>
        {source && (
          <span className="truncate desktop">
            {source.name} · {count(total.files)} 个文件
          </span>
        )}
        <div className="spacer" />
        <RunningStatus onOpen={showTask} />
        <InspectionStatus onOpen={onInspect} />
        {source && total.selected > 0 && (page === "overview" || documentOpen) && (
          <button type="button" onClick={() => browse({ filter: "selected" })}>
            已选 {count(total.selected)}
          </button>
        )}
        <button type="button" aria-pressed={panel && tab === "tasks"} onClick={() => togglePanel("tasks")}>
          <Activity /> 任务
        </button>
        <button type="button" aria-pressed={panel && tab === "logs"} onClick={() => togglePanel("logs")}>
          <Terminal />
          {busy ? "更新中…" : "系统日志"}
        </button>
        <ProblemButton active={panel && tab === "problems"} onClick={() => togglePanel("problems")} />
      </footer>

      {narrow && (
        <Drawer
          placement="left"
          open={drawer}
          size={275}
          onClose={() => setDrawer(false)}
          closable={false}
          styles={{ body: { padding: 0 } }}
        >
          {navigation}
        </Drawer>
      )}
    </div>
  )
}
