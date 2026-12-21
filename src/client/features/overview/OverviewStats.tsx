import { Progress } from "antd"
import { BatteryMedium, ChartNoAxesCombined, Files, FolderOpen, HardDrive } from "lucide-react"
import { type Catalog, lifeBands } from "../../../contracts/http/catalog"
import { count, size } from "../../ui/format"
import { issueLabels, lifeLabels } from "../data/catalog"
import type { Browse } from "../data/Overview"
import { totals } from "../data/summary"

interface Props {
  data: Catalog
  all: boolean
  sources: number
  onBrowse: Browse
  onCells: () => void
  onAudit: () => void
}
export function OverviewStats({ data, sources, all, onBrowse, onCells, onAudit }: Props) {
  const summary = totals(data)
  return (
    <section aria-label="数据规模" className="metrics">
      <button type="button" onClick={() => onBrowse()}>
        <span>
          <Files />
          电池文件
        </span>
        <strong>{count(summary.files)}</strong>
        <small>
          {all ? `${sources} 个数据源 · ` : ""}
          {count(data.groups.length)} 个文件夹 · {size(summary.bytes)}
        </small>
      </button>
      <button type="button" onClick={onCells}>
        <span>
          <BatteryMedium />
          已索引去重电池
        </span>
        <strong>{data.reviewed ? count(data.contents) : "—"}</strong>
        <small>{data.reviewed ? `有 EOL · ${count(data.labelledCells)} 块` : "建立分析索引后统计"}</small>
      </button>
      <button type="button" onClick={() => onBrowse({ filter: "matched" })}>
        <span>
          <ChartNoAxesCombined />有 EOL 的文件
        </span>
        <strong>{count(summary.matched)}</strong>
        <small>覆盖 {(summary.files ? (summary.matched / summary.files) * 100 : 0).toFixed(1)}% 的文件</small>
      </button>
      <button type="button" onClick={onAudit}>
        <span>
          <HardDrive />
          已记录循环
        </span>
        <strong>{data.reviewed ? count(data.cycles) : "—"}</strong>
        <small>{data.reviewed ? `${count(data.points)} 个采样点 · 已去重` : "等待分析索引"}</small>
      </button>
    </section>
  )
}

function lifetimeSummary(rows: Catalog["lifetimes"]) {
  if (!rows.length) return "当前范围没有有效寿命标签"
  const min = Math.min(...rows.map((row) => row.min))
  const max = Math.max(...rows.map((row) => row.max))
  if (min === max) return `寿命标签均为 ${count(min)} 圈`
  const total = rows.reduce((sum, row) => sum + row.files, 0)
  const mean = rows.reduce((sum, row) => sum + row.files * row.mean, 0) / total
  return `范围 ${count(min)}–${count(max)} 圈 · 均值 ${count(Math.round(mean * 10) / 10)} 圈`
}

export function OverviewChecks({ data, all, onBrowse, onAudit }: Pick<Props, "data" | "all" | "onBrowse" | "onAudit">) {
  const total = totals(data)
  const coverage = total.files ? (100 * data.reviewed) / total.files : 0
  const pending = data.pending + data.outdated
  const names = all ? data.sharedNames : total.duplicates
  const bars = lifeBands.map((band) => ({ band, files: data.lifetimes.find((row) => row.band === band)?.files ?? 0 }))
  const high = Math.max(1, ...bars.map((b) => b.files))
  return (
    <div className="overview-checks">
      <section className="overview-panel">
        <div className="section-heading">
          <h2>分析索引</h2>
          <button type="button" className="link" onClick={() => onBrowse({ review: "ready" })}>
            {count(data.reviewed)} / {count(total.files)} 个文件
          </button>
        </div>
        <Progress
          size="small"
          strokeColor="var(--accent)"
          percent={coverage}
          format={() => `${coverage.toFixed(1)}%`}
        />
        <div className="index-numbers">
          <button type="button" onClick={() => onBrowse({ review: "incomplete" })}>
            待处理 <b>{count(pending + data.failed)}</b>
          </button>
          <button type="button" onClick={() => onBrowse({ review: "failed" })}>
            读取失败 <b className={data.failed ? "negative" : ""}>{count(data.failed)}</b>
          </button>
          <button type="button" onClick={() => onBrowse({ review: "issues" })}>
            信号待复核 <b className={data.issues ? "caution" : ""}>{count(data.issues)}</b>
          </button>
        </div>
        {data.outdated > 0 && <p className="caution">{count(data.outdated)} 个旧索引可补建容量轨迹与逐圈核验。</p>}
        {!data.reviewed ? (
          <p className="context">建立分析索引后，可查看材料、工况、容量退化与信号质量。</p>
        ) : (
          <p className="context">
            共 {count(data.knownCells)} 个不同电芯编号{data.missingIds > 0 && ` · ${count(data.missingIds)} 份无编号`}
          </p>
        )}
      </section>
      <section className="overview-panel">
        <div className="section-heading">
          <h2>EOL 分布</h2>
          <span className="context">圈 · 按文件计数</span>
        </div>
        {data.lifetimes.length > 0 && (
          <div className="life-bars">
            {bars.map(({ band, files }) => (
              <button
                key={band}
                type="button"
                disabled={!files}
                title={`打开 ${lifeLabels[band]} 圈的电池文件`}
                onClick={() => onBrowse({ life: band })}
              >
                <span>{lifeLabels[band]}</span>
                <span className="bar-track">
                  <i style={{ width: `${(100 * files) / high}%` }} />
                </span>
                <strong>{count(files)}</strong>
              </button>
            ))}
          </div>
        )}
        <p className="context">{lifetimeSummary(data.lifetimes)}</p>
      </section>
      <section className="overview-panel">
        <div className="section-heading">
          <h2>数据核验</h2>
          <button type="button" className="link" onClick={onAudit}>
            查看报告
          </button>
        </div>
        <div className="review-links">
          <button type="button" onClick={onAudit}>
            标签超出详细曲线{" "}
            <strong className={data.beyond ? "caution" : ""}>
              {data.reviewed > data.outdated ? count(data.beyond) : "—"}
            </strong>
          </button>
          <button type="button" onClick={() => onBrowse({ filter: all ? "sharedNames" : "duplicates" })}>
            <span>
              <FolderOpen size={13} /> {all ? "跨源" : "跨组"}同名文件
            </span>
            <strong>{count(names)}</strong>
          </button>
          {data.copies > 0 && (
            <button type="button" onClick={() => onBrowse({ review: all ? "libraryCopies" : "copies" })}>
              同内容额外副本 <strong>{count(data.copies)}</strong>
            </button>
          )}
          {data.conflicts > 0 && (
            <button type="button" onClick={() => onBrowse({ review: all ? "libraryConflicts" : "conflicting" })}>
              副本标签冲突 <strong className="negative">{count(data.conflicts)}</strong>
            </button>
          )}
          {data.issuesByRule.map((item) => (
            <button key={item.rule} type="button" onClick={() => onBrowse({ issue: item.rule })}>
              {issueLabels[item.rule]} <strong>{count(item.files)}</strong>
            </button>
          ))}
        </div>
      </section>
    </div>
  )
}
