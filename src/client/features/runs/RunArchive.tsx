import { Alert, Button, Progress } from "antd"
import { FileCheck2 } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import type { RunCheck, RunDetail } from "../../../contracts/http/runs"
import { readLines } from "../../api/http"
import { DownloadFile } from "../../ui/DownloadFile"
import { count, dateTime, size } from "../../ui/format"

export function RunArchive({ run }: { run: RunDetail }) {
  const [check, setCheck] = useState<RunCheck>()
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState("")
  const current = useRef<AbortController | null>(null)
  useEffect(() => () => current.current?.abort(), [])
  const verify = async () => {
    const controller = new AbortController()
    current.current = controller
    setCheck(undefined)
    setFailure("")
    setBusy(true)
    try {
      let finished = false
      await readLines<RunCheck>(`runs/${run.id}/verify`, { method: "POST", signal: controller.signal }, (item) => {
        if (controller.signal.aborted) return
        setCheck(item)
        finished = item.state !== "checking"
      })
      if (!finished) throw new Error("核对中断，请检查连接后重试。")
    } catch (error) {
      setCheck(undefined)
      if (!controller.signal.aborted) setFailure(error instanceof Error ? error.message : "核对失败，请重试。")
    } finally {
      current.current = null
      setBusy(false)
    }
  }
  const bytes = run.artifacts.reduce((n, file) => n + file.bytes, 0)
  return (
    <>
      <div className="run-row">
        <DownloadFile
          path={`runs/${run.id}/archive`}
          name={`BatteryLand-R${run.number}.zip`}
          label="下载运行归档"
          primary
        />
        <Button onClick={() => void verify()} loading={busy} icon={<FileCheck2 size={14} />}>
          核对复现条件
        </Button>
        {busy && <Button onClick={() => current.current?.abort()}>取消核对</Button>}
        <span className="context">
          {count(run.artifacts.length)} 个产物 · 压缩前 {size(bytes)}
        </span>
      </div>
      <p className="fine-print">
        ZIP 包含本次产物、运行记录和校验清单。外部权重与原始数据需另行保留。核对会读取参与计算的原文件，不会重新训练。
      </p>
      {failure && <Alert type="error" showIcon title={failure} />}
      {check &&
        (check.state === "checking" ? (
          <div role="status">
            <span className="context">
              {check.message} · {count(check.checked)} / {count(check.total)}
            </span>
            <Progress
              showInfo={false}
              size="small"
              status="active"
              percent={(100 * check.checked) / Math.max(1, check.total)}
            />
          </div>
        ) : (
          <Alert
            showIcon
            type={check.state === "failed" ? "error" : check.notes.length ? "warning" : "success"}
            title={check.message}
            description={`${dateTime(check.at)} · ${check.notes.join("")}${check.state === "verified" ? "核对通过仅表示输入与归档一致，重新运行仍可能受计算环境影响。" : "历史结果保持不变。"}`}
          />
        ))}
    </>
  )
}
