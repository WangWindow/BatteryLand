import { App, Button, Radio, Select } from "antd"
import { ArrowLeft, Search } from "lucide-react"
import { Fragment } from "react"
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
const SchedulingSettings = feature(async () => ({
  default: (await import("./EnvironmentSettings")).SchedulingSettings,
}))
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
      {available.map(({ key, label, category }, i) => (
        <Fragment key={key}>
          {available[i - 1]?.category !== category && <h2>{category}</h2>}
          <button
            type="button"
            aria-current={group === key ? "page" : undefined}
            onClick={() => {
              openSettings(key)
              onPick()
            }}
          >
            {label}
          </button>
        </Fragment>
      ))}
    </nav>
  )
}

function Service({ library }: { library: Library }) {
  return (
    <>
      <dl className="metadata">
        <dt>版本</dt>
        <dd>BatteryLand {library.version}</dd>
        <dt>构建标识</dt>
        <dd>
          <code>{library.buildId}</code>
        </dd>
        <dt>工作台地址</dt>
        <dd>{location.origin}</dd>
        <dt>实例标识</dt>
        <dd>
          <code>{library.instance}</code>
        </dd>
        <dt>数据源</dt>
        <dd>{library.sources.length} 个已登记目录</dd>
        <dt>系统日志</dt>
        <dd>每段 1 MiB，保留最近 4 段</dd>
      </dl>
      <p className="fine-print">目录索引和文件选择保存在服务器。界面偏好保存在当前浏览器。本机打开的文本不会上传。</p>
    </>
  )
}

type Props = Omit<Appearance, "dark"> & {
  group: SettingsGroup
  library: Library
  onOpen: (task: Task) => void
  onInspect: (id: string) => void
  onRun: (id: string) => void
  onReset: () => void
}

export function Settings({ group, preference, onTheme, library, onReset, onOpen, onInspect, onRun }: Props) {
  const { message } = App.useApp()
  const env = environmentGroup(group)
  const current = groups.find(({ key }) => key === group)
  return (
    <section className="settings-page" aria-label={env ? "计算环境" : "工作台设置"}>
      <div className="settings-header">
        <Button type="text" icon={<ArrowLeft size={16} />} onClick={returnToWorkbench}>
          返回工作台
        </Button>
        <Select<SettingsGroup>
          showSearch={{ filterOption: (text, option) => !!option?.search.includes(text.trim().toLowerCase()) }}
          aria-label={env ? "搜索环境" : "搜索设置"}
          placeholder={env ? "搜索环境，如 GPU 或 Python" : "搜索设置，如主题、日志或并行"}
          prefix={<Search size={14} />}
          options={groups
            .filter(({ key }) => environmentGroup(key) === env)
            .map(({ key, label, terms, category }) => ({
              value: key,
              label,
              search: `${category} ${label} ${terms}`.toLowerCase(),
            }))}
          notFoundContent="未找到匹配的设置"
          value={null}
          onChange={openSettings}
        />
      </div>
      <div
        className={`settings-body${group === "tasks" || group === "logs" || group === "python" ? " expanded-settings" : ""}`}
      >
        <span className="context">
          {env ? "环境" : "设置"} / {current?.category}
        </span>
        <h1>{current?.label}</h1>
        {group === "appearance" ? (
          <>
            <h2>颜色主题</h2>
            <Radio.Group
              value={preference}
              onChange={(e) => onTheme(e.target.value)}
              optionType="button"
              options={[
                { value: "system", label: "跟随系统" },
                { value: "light", label: "浅色" },
                { value: "dark", label: "深色" },
              ]}
            />
            <h2>面板与侧栏</h2>
            <p>
              <Button
                onClick={() => {
                  onReset()
                  void message.success("已恢复默认布局")
                }}
              >
                恢复默认布局
              </Button>
            </p>
            <p className="fine-print">侧栏、底部面板的尺寸和显隐保存在当前浏览器。恢复布局不会关闭编辑器或中断任务。</p>
          </>
        ) : group === "tasks" ? (
          <Schedule library={library} onOpen={onOpen} onInspect={onInspect} />
        ) : group === "logs" ? (
          <LogHistory inline initial="all" onRun={onRun} onClose={returnToWorkbench} />
        ) : group === "python" ? (
          <PythonManager />
        ) : group === "system" ? (
          <SystemResources />
        ) : group === "storage" ? (
          <StorageSettings library={library} />
        ) : group === "service" ? (
          <Service library={library} />
        ) : group === "scheduler" ? (
          <SchedulingSettings />
        ) : (
          <EnvironmentSettings key={group} purpose={group} />
        )}
      </div>
    </section>
  )
}
