import { useQuery } from "@tanstack/react-query"
import { Alert, App, Button, Drawer, Result, Spin, Splitter, Tabs, type TabsProps } from "antd"
import {
  Activity,
  ChartNoAxesCombined,
  CircleCheck,
  Database,
  FileCode2,
  Files,
  FileText,
  Settings2,
  Terminal,
  TriangleAlert,
} from "lucide-react"
import { lazy, useRef, useState } from "react"
import { defaultQuery, type Library } from "../../contracts/http/data"
import { useDocuments } from "../editor/documents"
import { type Browse, Overview, Welcome } from "../features/data/Overview"
import { libraryQuery, useSourceActions } from "../features/data/queries"
import { RegistrationDialog, Resources } from "../features/data/Resources"
import { totals } from "../features/data/summary"
import { AsyncView } from "../ui/AsyncView"
import { count } from "../ui/format"
import { Header } from "./Header"
import { LogPanel } from "./LogPanel"
import "./workbench.css"
import "../features/data/data.css"
import { useNarrowWindow, useNavigation } from "./navigation"
import { type Appearance, Settings } from "./Settings"

const TextEditor = lazy(() => import("../editor/TextEditor"))
const FileList = lazy(() => import("../features/data/FileList"))

export function Workbench(appearance: Appearance) {
  const { data, error, refetch } = useQuery(libraryQuery)
  if (!data)
    return (
      <div className="center">
        {error ? (
          <Result
            status="warning"
            title="无法打开工作台"
            subTitle={error.message}
            extra={<Button onClick={() => void refetch()}>重新连接</Button>}
          />
        ) : (
          <>
            <Spin />
            正在打开 BatteryLand…
          </>
        )}
      </div>
    )
  return <Session {...appearance} library={data} offline={!!error} />
}

function Session({ library, offline, dark, preference, onTheme }: Appearance & { library: Library; offline: boolean }) {
  const { modal } = App.useApp()
  const { source, page, query, navigate, activeDocument, activate } = useNavigation(library)
  const { register, refresh, remove, select } = useSourceActions()
  const { docs, modified, open, close, track, create } = useDocuments(activate)
  const narrow = useNarrowWindow()
  const [drawer, setDrawer] = useState(false)
  const [sidebar, setSidebar] = useState(true)
  const [logs, setLogs] = useState(false)
  const [settings, setSettings] = useState(false)
  const [adding, setAdding] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const total = totals(source)
  const active = docs.some((doc) => doc.id === activeDocument) ? activeDocument : page
  const busy = refresh.isPending || register.isPending || remove.isPending || select.isPending
  const toggleResources = () => (narrow ? setDrawer(!drawer) : setSidebar(!sidebar))
  const openFile = () => fileInput.current?.click()
  const startRegistration = () => {
    register.reset()
    setDrawer(false)
    setAdding(true)
  }
  const chooseSource = (id: string) => {
    navigate("overview", defaultQuery, id)
    setDrawer(false)
    setAdding(false)
  }
  const browse: Browse = (options) => {
    navigate("files", { ...defaultQuery, ...options })
    setDrawer(false)
  }
  const resources = (
    <Resources
      sources={library.sources}
      source={source}
      options={query}
      busy={busy}
      refreshing={refresh.isPending}
      onBrowse={browse}
      onSource={chooseSource}
      onRegister={startRegistration}
      onRefresh={() => source && refresh.mutate(source.id)}
      onRemove={() =>
        source &&
        modal.confirm({
          title: "移除数据源？",
          content: `将移除 ${source.name} 的 ${count(total.files)} 条索引和 ${count(total.selected)} 项选择。服务器上的原始文件不受影响。`,
          okText: "移除索引",
          cancelText: "取消",
          okButtonProps: { danger: true },
          onOk: () => remove.mutateAsync(source.id),
        })
      }
      onClear={() =>
        source &&
        modal.confirm({
          title: "清空当前数据源的选择？",
          content: `共取消选择 ${count(total.selected)} 个文件，包含其他页。文件及索引将保留。`,
          okText: "清空选择",
          cancelText: "取消",
          onOk: () => select.mutateAsync({ id: source.id, change: null }),
        })
      }
    />
  )
  const tabs: TabsProps["items"] = [
    {
      key: "overview",
      label: "数据概览",
      icon: <ChartNoAxesCombined size={16} />,
      closable: false,
      children: source ? (
        <Overview source={source} dark={dark} onBrowse={browse} />
      ) : (
        <Welcome onRegister={startRegistration} onFile={openFile} />
      ),
    },
  ]
  if (source)
    tabs.push({
      key: "files",
      label: "文件目录",
      icon: <Files size={16} />,
      closable: false,
      children: (
        <AsyncView label="文件目录">
          <FileList
            key={`${source.id}-${source.scannedAt}`}
            source={source}
            options={query}
            busy={busy}
            onQuery={(next) => navigate("files", next)}
            onSelect={(change) => select.mutate({ id: source.id, change })}
          />
        </AsyncView>
      ),
    })
  for (const doc of docs) {
    const duplicate = docs.some((other) => other !== doc && other.name === doc.name)
    tabs.push({
      key: doc.id,
      icon: <FileCode2 size={15} />,
      label: (
        <span className="tab-label truncate" title={doc.name}>
          {modified.has(doc.id) ? "● " : ""}
          {doc.name}
          {duplicate ? ` · ${doc.id.slice(0, 4)}` : ""}
        </span>
      ),
      children: (
        <AsyncView label="本机编辑器">
          <TextEditor key={doc.id} doc={doc} dark={dark} onChange={track} />
        </AsyncView>
      ),
    })
  }

  return (
    <div className="workbench">
      <input
        type="file"
        ref={fileInput}
        multiple
        hidden
        onChange={(event) => {
          void open(Array.from(event.target.files ?? []))
          event.target.value = ""
        }}
      />
      <Header
        dark={dark}
        canSearch={!!source}
        onTheme={() => onTheme(dark ? "light" : "dark")}
        onSearch={(search) => browse({ search })}
        onOpen={openFile}
        onNew={create}
        onResources={toggleResources}
        onLog={() => setLogs(!logs)}
      />
      <div className="workarea">
        <nav className="activities" aria-label="工作台">
          <button type="button" aria-pressed={narrow ? drawer : sidebar} onClick={toggleResources} title="切换数据资源">
            <Database />
            数据
          </button>
          <button type="button" onClick={openFile} title="打开本机文件">
            <FileText />
            打开
          </button>
          <button type="button" aria-pressed={logs} onClick={() => setLogs(!logs)}>
            <Terminal />
            日志
          </button>
          <div className="spacer" />
          <button type="button" onClick={() => setSettings(true)}>
            <Settings2 />
            设置
          </button>
        </nav>
        <Splitter className="main-split">
          <Splitter.Panel
            min={sidebar && !narrow ? 184 : 0}
            max="40%"
            size={narrow || !sidebar ? 0 : undefined}
            defaultSize={232}
            resizable={!narrow && sidebar}
          >
            {!narrow && sidebar && resources}
          </Splitter.Panel>
          <Splitter.Panel>
            <Splitter orientation="vertical">
              <Splitter.Panel min="36%">
                <main className="editor-area">
                  {offline && <Alert type="error" title="连接中断，正在重新连接。当前显示上次读取的索引。" />}
                  {source?.issue && (
                    <Alert
                      type="warning"
                      title={`保留上次索引。${source.issue}`}
                      action={
                        <Button onClick={() => refresh.mutate(source.id)} loading={refresh.isPending}>
                          重试
                        </Button>
                      }
                    />
                  )}
                  <Tabs
                    className="work-tabs"
                    type="editable-card"
                    hideAdd
                    destroyOnHidden
                    activeKey={active}
                    items={tabs}
                    onChange={(key) => (key === "overview" || key === "files" ? navigate(key) : activate(key))}
                    onEdit={(key, action) => {
                      const doc = docs.find((doc) => doc.id === key)
                      if (doc && action === "remove") close(doc)
                    }}
                  />
                </main>
              </Splitter.Panel>
              <Splitter.Panel
                min={logs ? 100 : 0}
                max="60%"
                defaultSize={178}
                size={logs ? undefined : 0}
                resizable={logs}
              >
                {logs && <LogPanel onClose={() => setLogs(false)} />}
              </Splitter.Panel>
            </Splitter>
          </Splitter.Panel>
        </Splitter>
      </div>
      <footer className="status-bar">
        <button type="button" onClick={() => setSettings(true)}>
          {offline ? <TriangleAlert className="negative" /> : <CircleCheck className="positive" />}
          {offline ? "正在重连" : "本机已连接"}
        </button>
        {source && (
          <span className="truncate desktop">
            {source.name} · {count(total.files)} 个文件
          </span>
        )}
        <div className="spacer" />
        {source && (
          <button type="button" onClick={() => browse({ filter: "selected" })}>
            已选 {count(total.selected)}
          </button>
        )}
        <button type="button" onClick={() => setLogs(!logs)}>
          <Activity />
          {busy ? "更新中…" : "系统日志"}
        </button>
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
          {resources}
        </Drawer>
      )}
      {adding && (
        <RegistrationDialog
          suggestedPath={library.suggestedPath}
          busy={register.isPending}
          error={register.error}
          onCancel={() => setAdding(false)}
          onSubmit={(path) => register.mutate({ path }, { onSuccess: ({ id }) => chooseSource(id) })}
        />
      )}
      {settings && (
        <Settings library={library} preference={preference} onTheme={onTheme} onClose={() => setSettings(false)} />
      )}
    </div>
  )
}
