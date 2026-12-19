import type { RunDetail } from "../../../contracts/http/runs"
import { DownloadFile } from "../../ui/DownloadFile"
import { count, size } from "../../ui/format"

export function RunArchive({ run }: { run: RunDetail }) {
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
        <span className="context">
          {count(run.artifacts.length)} 个产物 · 压缩前 {size(bytes)}
        </span>
      </div>
      <p className="fine-print">ZIP 包含这次运行的实验目录、运行记录和校验清单。原始电芯数据不随归档复制。</p>
    </>
  )
}
