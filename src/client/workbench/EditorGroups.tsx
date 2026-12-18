import { Button, Splitter, Tabs, type TabsProps } from "antd"
import { ArrowLeft, ArrowLeftToLine, Columns2, PanelsTopLeft, X } from "lucide-react"
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { useBox } from "../ui/useBox"
import { isPage, type Page, pages, sections } from "./navigation"
import "./groups.css"

type Item = NonNullable<TabsProps["items"]>[number]
export type WorkTab = Item & {
  panel?: { node: HTMLDivElement; view: (visible: boolean) => ReactNode }
}

interface Props {
  page: Page
  views: Record<Page, ReactNode>
  tabs: WorkTab[]
  active: string
  onSelect: (key: string) => void
  onClose: (key: string, after: () => void) => void
}

/** Move the same chart DOM between groups without losing its zoom or data queries. */
function Slot({ node }: { node: HTMLDivElement }) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    ref.current?.append(node)
    return () => node.remove()
  }, [node])
  return <div className="group-slot" ref={ref} />
}

/** Defer the first visit, then keep draft state as the user moves between sections. */
function PageView({ visible, children }: { visible: boolean; children: ReactNode }) {
  const [visited, setVisited] = useState(visible)
  useEffect(() => {
    if (visible) setVisited(true)
  }, [visible])
  return visible || visited ? (
    <div className="page-view" hidden={!visible}>
      {children}
    </div>
  ) : null
}

const current = "current-page"

export function EditorGroups({ page, views, tabs, active, onSelect, onClose }: Props) {
  const [right, setRight] = useState("")
  const { ref, width } = useBox()
  const recent = useRef<string[]>([])
  useEffect(() => {
    recent.current = [active, ...recent.current.filter((id) => id !== active)].slice(0, 32)
  }, [active])
  const items = tabs.map(({ panel, ...item }) => (panel ? { ...item, children: <Slot node={panel.node} /> } : item))
  const wide = width >= 830
  const side = wide && active !== right ? items.find((t) => t.key === right) : undefined
  const main = side ? items.filter((t) => t !== side) : items
  const previous = () =>
    recent.current.find((key) => key !== active && (key === page || main.some((t) => t.key === key))) ?? page
  const select = (key: string) => {
    if (key === right) setRight("")
    onSelect(key === current ? page : key)
  }
  const close = (key: string) =>
    onClose(key, () => {
      if (key === right) setRight("")
      if (key === active) select(previous())
    })
  const doc = isPage(active) ? undefined : active
  const section = sections[page]
  const home: Item = {
    key: current,
    closable: false,
    icon: doc ? <ArrowLeft size={15} /> : <PanelsTopLeft size={15} />,
    label: doc ? `返回${section.label}` : "工作台",
    children: pages.map((key) => (
      <PageView key={key} visible={key === page}>
        {views[key]}
      </PageView>
    )),
  }
  const split = () => {
    if (!doc || !wide) return
    setRight(doc)
    onSelect(side?.key ?? previous())
  }
  const label = !wide ? "拓宽编辑区以使用分屏" : side ? "与右侧交换" : "移到右侧分屏"
  return (
    <div className="editor-groups" ref={ref}>
      <Splitter>
        <Splitter.Panel min={side ? 390 : 0}>
          <Tabs
            className="work-tabs"
            type="editable-card"
            hideAdd
            activeKey={doc ?? current}
            items={[home, ...main]}
            renderTabBar={main.length ? undefined : () => <></>}
            onChange={select}
            onEdit={(key, action) => {
              if (action === "remove" && typeof key === "string") close(key)
            }}
            tabBarExtraContent={
              doc && (
                <Button
                  type="text"
                  aria-label={label}
                  title={label}
                  disabled={!wide}
                  onClick={split}
                  icon={<Columns2 size={15} />}
                />
              )
            }
          />
        </Splitter.Panel>
        <Splitter.Panel defaultSize="50%" min={side ? 390 : 0} size={side ? undefined : 0} resizable={!!side}>
          {side && (
            <section className="side-editor" aria-label="右侧分屏">
              <header>
                {side.icon}
                {side.label}
                <span className="spacer" />
                <Button
                  size="small"
                  type="text"
                  title="移回主标签组"
                  aria-label="移回主标签组"
                  icon={<ArrowLeftToLine size={15} />}
                  onClick={() => select(side.key)}
                />
                <Button
                  size="small"
                  type="text"
                  title="关闭右侧标签"
                  aria-label="关闭右侧标签"
                  icon={<X size={15} />}
                  onClick={() => close(side.key)}
                />
              </header>
              <div className="side-content">{side.children}</div>
            </section>
          )}
        </Splitter.Panel>
      </Splitter>
      {tabs.map(
        ({ key, panel }) => panel && createPortal(panel.view(key === active || key === side?.key), panel.node, key),
      )}
    </div>
  )
}
