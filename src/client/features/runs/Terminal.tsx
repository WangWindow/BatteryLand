import { useCallback } from "react"
import { active, type ConsoleChunk, type RunDetail } from "../../../contracts/http/runs"
import { request } from "../../api/http"
import { Console } from "../../ui/Console"
import { DownloadFile } from "../../ui/DownloadFile"
import { downloadPrefix } from "../../ui/format"

/** 运行目录里 train.log 的终端输出：deeplatform 进程的真实输出。 */
export function Terminal({ run }: { run: RunDetail }) {
  const running = active(run.state)
  const read = useCallback((cursor: number) => request<ConsoleChunk>(`runs/${run.id}/log?cursor=${cursor}`), [run.id])
  const saved = run.artifacts.some((file) => file.name === "train.log")
  return (
    <Console
      read={read}
      version={`${run.id}:${running}`}
      active={running}
      title="终端输出"
      waiting="等待进程输出…"
      empty="这次运行没有终端输出。"
      action={
        saved ? (
          <DownloadFile
            path={`runs/${run.id}/artifacts/train.log`}
            name={`${downloadPrefix(run)}-train.log`}
            label="下载日志"
          />
        ) : undefined
      }
    />
  )
}
