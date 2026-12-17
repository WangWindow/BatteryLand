import { Button, Dropdown, Input, type InputRef } from "antd"
import { ChevronDown, FilePlus2, FolderOpen, Moon, PanelBottom, PanelLeft, Search, Sun } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import logo from "../ui/battery.svg"

interface HeaderProps {
  dark: boolean
  canSearch: boolean
  onTheme: () => void
  onSearch: (name: string) => void
  onOpen: () => void
  onNew: () => void
  onResources: () => void
  onLog: () => void
}

export function Header({ dark, canSearch, onTheme, onSearch, onOpen, onNew, onResources, onLog }: HeaderProps) {
  const [search, setSearch] = useState("")
  const input = useRef<InputRef>(null)
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (!canSearch || event.defaultPrevented || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "k")
        return
      if (event.target instanceof Element && event.target.closest(".monaco-editor")) return
      event.preventDefault()
      input.current?.focus({ cursor: "all" })
    }
    window.addEventListener("keydown", keydown)
    return () => window.removeEventListener("keydown", keydown)
  }, [canSearch])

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
        title="切换资源栏"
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
        title="切换日志"
        aria-label="切换日志"
        icon={<PanelBottom size={16} />}
        onClick={onLog}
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
