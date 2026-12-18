import { Button, Dropdown, Input, type InputRef } from "antd"
import { ChevronDown, FilePlus2, FolderOpen, Moon, PanelBottom, PanelLeft, Search, Sun } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import logo from "../ui/battery.svg"
import { openSettings } from "./settingsLocation"

interface HeaderProps {
  dark: boolean
  canSearch: boolean
  onTheme: () => void
  onSearch: (name: string) => void
  onOpen: () => void
  onNew: () => void
  onResources: () => void
  onPanel: () => void
  onGuide: () => void
}

export function Header({
  dark,
  canSearch,
  onTheme,
  onSearch,
  onOpen,
  onNew,
  onResources,
  onPanel,
  onGuide,
}: HeaderProps) {
  const [search, setSearch] = useState("")
  const input = useRef<InputRef>(null)
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (
        event.key === "F1" &&
        !event.defaultPrevented &&
        !event.repeat &&
        !event.isComposing &&
        !(event.target instanceof Element && event.target.closest(".monaco-editor,.ant-modal,.ant-drawer"))
      ) {
        event.preventDefault()
        onGuide()
        return
      }
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.repeat ||
        event.shiftKey ||
        event.altKey ||
        !(event.ctrlKey || event.metaKey)
      )
        return
      const target = event.target
      if (target instanceof Element && target.closest(".monaco-editor,.ant-modal,.ant-drawer,[contenteditable=true]"))
        return
      const key = event.key.toLowerCase()
      if (key === ",") {
        event.preventDefault()
        openSettings()
      } else if (key === "k" && canSearch && input.current?.input?.offsetWidth) {
        event.preventDefault()
        input.current.focus({ cursor: "all" })
      } else if (
        (key === "b" || key === "j") &&
        !(target instanceof Element && target.closest("input,textarea,select"))
      ) {
        event.preventDefault()
        if (key === "b") onResources()
        else onPanel()
      }
    }
    window.addEventListener("keydown", keydown)
    return () => window.removeEventListener("keydown", keydown)
  }, [canSearch, onPanel, onResources, onGuide])

  return (
    <header className="top-bar">
      <div className="brand">
        <img src={logo} alt="" width={25} height={25} />
        BatteryLand
      </div>
      <Dropdown
        trigger={["click"]}
        menu={{
          items: [
            { key: "new", icon: <FilePlus2 size={15} />, label: "新建文本", onClick: onNew },
            { key: "open", icon: <FolderOpen size={15} />, label: "打开本机文件…", onClick: onOpen },
          ],
        }}
      >
        <Button type="text" size="small">
          文件 <ChevronDown size={12} />
        </Button>
      </Dropdown>
      <Button
        className="desktop"
        type="text"
        size="small"
        onClick={onResources}
        icon={<PanelLeft size={16} />}
        title="切换资源栏 (Ctrl+B)"
        aria-label="切换资源栏"
      />
      <div className="quick-search">
        {canSearch && (
          <Input
            ref={input}
            size="small"
            prefix={<Search size={14} />}
            suffix={<kbd>Ctrl K</kbd>}
            aria-label="快速查找文件"
            placeholder="快速查找文件"
            value={search}
            maxLength={255}
            allowClear
            onChange={(e) => setSearch(e.target.value)}
            onPressEnter={() => {
              onSearch(search.trim())
              setSearch("")
              input.current?.blur()
            }}
          />
        )}
      </div>
      <Button
        type="text"
        size="small"
        title="切换底部面板 (Ctrl+J)"
        aria-label="切换底部面板"
        icon={<PanelBottom size={16} />}
        onClick={() => onPanel()}
      />
      <Button
        type="text"
        size="small"
        title={dark ? "浅色主题" : "深色主题"}
        aria-label="切换主题"
        onClick={onTheme}
        icon={dark ? <Sun size={16} /> : <Moon size={16} />}
      />
    </header>
  )
}
