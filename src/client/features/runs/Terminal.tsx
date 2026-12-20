import { Button } from "antd"
import { ChevronDown } from "lucide-react"
import { useCallback, useEffect, useRef, useState } from "react"
import { active, type RunDetail } from "../../../contracts/http/runs"
import { request } from "../../api/http"
import { DownloadFile } from "../../ui/DownloadFile"
import { append, visible } from "./terminalText"

interface Chunk {
  text: string
  cursor: number
  size: number
  active: boolean
}

const interval = 1500
/** 距底部不超过这个距离时跟随最新输出。 */
const threshold = 24

/**
 * 运行目录里 train.log 的终端输出：进程的真实输出。运行期间自动跟随最新内容，
 * 向上翻阅时停在当前阅读位置，滚回底部或点击“回到最新”后继续跟随。
 */
export function Terminal({ run }: { run: RunDetail }) {
  const [text, setText] = useState("")
  // 上一次读取以回车符结尾时，下一次读取覆盖当前一行
  const overwrite = useRef(false)
  const cursor = useRef(0)
  const size = useRef(0)
  const [follow, setFollow] = useState(true)
  const pane = useRef<HTMLPreElement>(null)
  const running = active(run.state)

  const push = useCallback((chunk: string) => {
    setText((current) => {
      const next = append(current, chunk, overwrite.current)
      overwrite.current = next.overwrite
      return next.text
    })
  }, [])

  useEffect(() => {
    setText("")
    setFollow(true)
    overwrite.current = false
    cursor.current = 0
    // 日志在实验开始后才写出；运行结束且读到末尾后停止
    let stopped = false
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      try {
        const chunk = await request<Chunk>(`runs/${run.id}/log?cursor=${cursor.current}`)
        if (stopped) return
        cursor.current = chunk.cursor
        size.current = chunk.size
        if (chunk.text) push(chunk.text)
      } catch {
        // 日志暂时不可读时下一次再试
      }
      if (!stopped && (running || cursor.current < size.current)) timer = setTimeout(poll, interval)
    }
    void poll()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
    // 状态变化时从已读位置继续
  }, [run.id, running, push])

  // 跟随时每次渲染后滚到底部
  useEffect(() => {
    if (follow && pane.current) pane.current.scrollTop = pane.current.scrollHeight
  })

  const saved = run.artifacts.some((file) => file.name === "train.log")
  return (
    <section className="event-panel" aria-label="运行日志">
      <div className="run-row report-heading">
        <h2>终端输出</h2>
        <span className="spacer" />
        {saved && (
          <DownloadFile
            path={`runs/${run.id}/artifacts/train.log`}
            name={`R${run.number}-train.log`}
            label="下载日志"
          />
        )}
      </div>
      <div className="run-terminal-frame">
        <pre
          className="run-terminal"
          ref={pane}
          onScroll={(event) => {
            const element = event.currentTarget
            // 跟随由滚动位置决定：向上翻阅后停止，滚回底部恢复
            const bottom = element.scrollHeight - element.scrollTop - element.clientHeight <= threshold
            setFollow((current) => (current === bottom ? current : bottom))
          }}
        >
          {visible(text) || (running ? "等待进程输出…" : "这次运行没有终端输出。")}
        </pre>
        {text && !follow && (
          <Button
            size="small"
            className="run-terminal-latest"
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
