import { App, Button, Radio, Select } from "antd"
import { ArrowLeft, Menu, Search } from "lucide-react"
import type { Library } from "../../contracts/http/data"
import type { Task } from "../../contracts/http/system"
import { returnToWorkbench } from "../ui/address"
import { feature } from "../ui/feature"
import { StorageSettings } from "./StorageSettings"
import { SystemResources } from "./SystemResources"
import { environmentGroup, groups, openSettings, type SettingsGroup } from "./settingsLocation"
import "./settings.css"

const EnvironmentSettings = feature(async () => ({
  default: (await import("./EnvironmentSettings")).EnvironmentSettings,
}))
const OptionalTools = feature(() => import("../features/environments/OptionalTools"))
const PythonManager = feature(() => import("../features/environments/PythonManager"))
const Schedule = feature(() => import("./Schedule"))
const LogHistory = feature(() => import("./LogHistory"))
export interface Appearance {
  dark: boolean
  preference: string
  onTheme: (theme: string) => void
}

export function SettingsMenu({ group, onPick }: { group: SettingsGroup; onPick: () => void }) {
  const env = environmentGroup(group)
  const available = groups.filter(({ key }) => environmentGroup(key) === env)
  return (
    <nav className="settings-menu" aria-label={env ? "环境分组" : "设置分组"}>
      <strong>{env ? "环境" : "设置"}</strong>
      {Array.from(new Set(available.map((g) => g.category)), (category) => (
        <section key={category}>
          <h2>{category}</h2>
          <div className="tree-branch">
            {available
              .filter((g) => g.category === category)
              .map(({ key, label }) => (
                <button
                  type="button"
                  key={key}
                  aria-current={group === key ? "page" : undefined}
                  onClick={() => {
                    openSettings(key)
                    onPick()
                  }}
                >
                  {label}
                </button>
              ))}
          </div>
        </section>
      ))}
    </nav>
  )
}

type Props = Omit<Appearance, "dark"> & {
  group: SettingsGroup
  library: Library
  onOpen: (task: Task) => void
  onInspect: (id: string) => void
  onRun: (id: string) => void
  onMenu?: () => void
  onReset: () => void
}

export function Settings({ group, preference, onTheme, library, onReset, onMenu, onOpen, onInspect, onRun }: Props) {
  const { message } = App.useApp()
  const env = environmentGroup(group)
  const current = groups.find(({ key }) => key === group)
  return (
    <section
      className={group === "python" ? "settings-page python-settings" : "settings-page"}
      aria-label={env ? "计算环境" : "工作台设置"}
    >
      <div className="settings-header">
        <Button type="text" icon={<ArrowLeft size={16} />} aria-label="返回工作台" onClick={returnToWorkbench}>
          {!onMenu && "返回工作台"}
        </Button>
        {onMenu && (
          <Button type="text" icon={<Menu size={16} />} aria-label={env ? "环境分组" : "设置分组"} onClick={onMenu} />
        )}
        <h1>{current?.label}</h1>
        <Select<SettingsGroup>
          showSearch={{ filterOption: (text, option) => !!option?.search.includes(text.trim().toLowerCase()) }}
          aria-label="搜索设置和环境"
          placeholder="搜索设置和环境"
          prefix={<Search size={14} />}
          options={[env, !env].flatMap((environment) =>
            groups
              .filter(({ key }) => environmentGroup(key) === environment)
              .map(({ key, label, terms, category }) => ({
                value: key,
                label: environment === env ? label : `${environment ? "环境" : "设置"} / ${label}`,
                search: `${category} ${label} ${terms}`.toLowerCase(),
              })),
          )}
          notFoundContent="未找到匹配的设置"
          value={null}
          onChange={openSettings}
        />
      </div>
      <div className="settings-body">
        {group === "appearance" ? (
          <>
            <div className="setting-row">
              <div>
                <h2>颜色主题</h2>
                <p className="fine-print">选择当前浏览器的工作台配色。跟随系统时会自动切换明暗。</p>
              </div>
              <Radio.Group
                aria-label="颜色主题"
                value={preference}
                onChange={(e) => onTheme(e.target.value)}
                optionType="button"
                options={[
                  { value: "system", label: "跟随系统" },
                  { value: "light", label: "浅色" },
                  { value: "dark", label: "深色" },
                ]}
              />
            </div>
            <div className="setting-row">
              <div>
                <h2>面板与侧栏</h2>
                <p className="fine-print">恢复侧栏和底部面板的默认尺寸与显隐。打开的编辑器和运行中的任务会保留。</p>
              </div>
              <Button
                onClick={() => {
                  onReset()
                  void message.success("已恢复默认布局")
                }}
              >
                恢复默认布局
              </Button>
            </div>
          </>
        ) : group === "tasks" ? (
          <Schedule library={library} onOpen={onOpen} onInspect={onInspect} />
        ) : group === "logs" ? (
          <LogHistory inline initial="all" onRun={onRun} onClose={returnToWorkbench} />
        ) : group === "tools" ? (
          <OptionalTools />
        ) : group === "python" ? (
          <PythonManager />
        ) : group === "system" ? (
          <SystemResources />
        ) : group === "service" ? (
          <StorageSettings library={library} />
        ) : (
          <EnvironmentSettings key={group} purpose={group} />
        )}
      </div>
    </section>
  )
}
