import { Button } from "antd"
import { ChevronDown } from "lucide-react"
import { type ReactNode, useEffect, useRef, useState } from "react"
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
  const [attempt, retry] = useState(0)
  return <ConsoleBody key={`${props.version}:${attempt}`} {...props} onRetry={() => retry((n) => n + 1)} />
}

function ConsoleBody({
  read,
  active,
  title,
  waiting,
  empty,
  action,
  compact,
  onRetry,
}: Omit<Props, "version"> & { onRetry: () => void }) {
  const [{ text }, setBuffer] = useState({ text: "", overwrite: false })
  const [failed, setFailed] = useState(false)
  const [live, setLive] = useState(active)
  const [follow, setFollow] = useState(true)
  const pane = useRef<HTMLPreElement>(null)
  const source = useRef({ read, active })
  source.current = { read, active }

  useEffect(() => {
    let cursor = 0
    let growing = source.current.active
    let stopped = false
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      let catchUp = false
      try {
        const chunk = await source.current.read(cursor)
        if (stopped) return
        // Drain existing output promptly. At an incomplete UTF-8 sequence wait for the writer.
        catchUp = chunk.cursor > cursor && chunk.cursor < chunk.size
        cursor = chunk.cursor
        growing = chunk.active
        setLive(growing)
        setFailed(false)
        if (chunk.text) setBuffer((last) => append(last.text, chunk.text, last.overwrite))
      } catch {
        if (!stopped) setFailed(true)
      }
      if (!stopped && (growing || catchUp)) timer = setTimeout(poll, catchUp ? 30 : interval)
    }
    void poll()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [])

  // 跟随时每次渲染后滚到底部
  useEffect(() => {
    if (follow && pane.current) pane.current.scrollTop = pane.current.scrollHeight
  })

  return (
    <section className={`event-panel${compact ? " console-compact" : ""}`} aria-label={title}>
      <div className="run-row report-heading">
        <h2>{title}</h2>
        <span className="spacer" />
        {failed && (
          <Button size="small" onClick={onRetry}>
            日志读取失败，重试
          </Button>
        )}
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
