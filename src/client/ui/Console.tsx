import { Button } from "antd"
import { ChevronDown } from "lucide-react"
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react"
import type { ConsoleChunk } from "../../contracts/http/runs"
import { append, visible } from "./consoleText"

const interval = 1500
/** 距底部不超过这个距离时跟随最新输出。 */
const threshold = 24

interface Props {
  /** 读取游标之后的内容。 */
  read: (cursor: number) => Promise<ConsoleChunk>
  /** 变化时从头读取。 */
  version: string
  /** 开始读取时输出是否还在增长；之后以 read 返回的 active 为准。 */
  active: boolean
  title: string
  /** 输出还在增长但还没有内容时显示。 */
  waiting: string
  /** 输出已经结束且没有内容时显示。 */
  empty: string
  action?: ReactNode
  compact?: boolean
}

/**
 * 一段持续增长的文本输出，像终端里的控制台。输出增长时自动跟随最新内容，
 * 向上翻阅时停在当前阅读位置，滚回底部或点击“回到最新”后继续跟随。
 */
export function Console(props: Props) {
  // version 变化就是另一份输出：重新挂载，从头读取
  return <ConsoleBody key={props.version} {...props} />
}

function ConsoleBody({ read, active, title, waiting, empty, action, compact }: Omit<Props, "version">) {
  const [text, setText] = useState("")
  const [live, setLive] = useState(active)
  // 上一次读取以回车符结尾时，下一次读取覆盖当前一行
  const overwrite = useRef(false)
  const cursor = useRef(0)
  const size = useRef(0)
  const [follow, setFollow] = useState(true)
  const pane = useRef<HTMLPreElement>(null)
  const source = useRef({ read, active })
  source.current = { read, active }

  const push = useCallback((chunk: string) => {
    setText((current) => {
      const next = append(current, chunk, overwrite.current)
      overwrite.current = next.overwrite
      return next.text
    })
  }, [])

  useEffect(() => {
    setText("")
    setLive(source.current.active)
    setFollow(true)
    overwrite.current = false
    cursor.current = 0
    size.current = 0
    let growing = source.current.active
    let stopped = false
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      let more = growing
      try {
        const chunk = await source.current.read(cursor.current)
        if (stopped) return
        cursor.current = chunk.cursor
        size.current = chunk.size
        growing = chunk.active
        setLive(growing)
        if (chunk.text) push(chunk.text)
        // 还在增长时读到末尾也继续；已经结束的输出读到末尾为止
        more = growing || cursor.current < size.current
      } catch {
        // 输出暂时读不到：还在增长时下一次再试
      }
      if (!stopped && more) timer = setTimeout(poll, interval)
    }
    void poll()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [push])

  // 跟随时每次渲染后滚到底部
  useEffect(() => {
    if (follow && pane.current) pane.current.scrollTop = pane.current.scrollHeight
  })

  return (
    <section className={`event-panel${compact ? " console-compact" : ""}`} aria-label={title}>
      <div className="run-row report-heading">
        <h2>{title}</h2>
        <span className="spacer" />
        {action}
      </div>
      <div className="console-frame">
        <pre
          className="console"
          ref={pane}
          onScroll={(event) => {
            const element = event.currentTarget
            // 跟随由滚动位置决定：向上翻阅后停止，滚回底部恢复
            const bottom = element.scrollHeight - element.scrollTop - element.clientHeight <= threshold
            setFollow((current) => (current === bottom ? current : bottom))
          }}
        >
          {visible(text) || (live ? waiting : empty)}
        </pre>
        {text && !follow && (
          <Button
            size="small"
            className="console-latest"
            icon={<ChevronDown size={13} />}
            onClick={() => {
              setFollow(true)
              if (pane.current) pane.current.scrollTop = pane.current.scrollHeight
            }}
          >
            回到最新
          </Button>
        )}
      </div>
    </section>
  )
}
