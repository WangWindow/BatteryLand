import { Button } from "antd"
import { ChevronDown, Pause } from "lucide-react"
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
/** 运行目录里 train.log 的终端输出：进程的真实输出，运行期间自动跟随。 */
export function Terminal({ run }: { run: RunDetail }) {
  const [text, setText] = useState("")
  // 上一次读取以回车符结尾时，下一次读取覆盖当前一行
  const overwrite = useRef(false)
  const cursor = useRef(0)
  const size = useRef(0)
  const [total, setTotal] = useState(0)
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
        setTotal(chunk.size)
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

  // 每次渲染后跟随到底部
  useEffect(() => {
    if (follow && pane.current) pane.current.scrollTop = pane.current.scrollHeight
  })

  const saved = run.artifacts.some((file) => file.name === "train.log")
  return (
    <section className="event-panel" aria-label="运行日志">
      <div className="run-row report-heading">
        <h2>终端输出</h2>
        <span className="context">
          {running
            ? follow
              ? "正在跟随进程输出"
              : "已暂停跟随"
            : cursor.current < total
              ? "正在读取剩余日志"
              : "进程已结束"}
        </span>
        <span className="spacer" />
        {running && !follow && (
          <Button size="small" icon={<ChevronDown size={13} />} onClick={() => setFollow(true)}>
            回到最新
          </Button>
        )}
        {running && follow && (
          <Button size="small" icon={<Pause size={13} />} onClick={() => setFollow(false)}>
            暂停跟随
          </Button>
        )}
        {saved && (
          <DownloadFile
            path={`runs/${run.id}/artifacts/train.log`}
            name={`R${run.number}-train.log`}
            label="下载日志"
          />
        )}
      </div>
      <pre
        className="run-terminal"
        ref={pane}
        onScroll={(event) => {
          const element = event.currentTarget
          if (element.scrollHeight - element.clientHeight - element.scrollTop > 28) setFollow(false)
        }}
      >
        {visible(text) || (running ? "等待进程输出…" : "这次运行没有终端输出。")}
      </pre>
    </section>
  )
}
