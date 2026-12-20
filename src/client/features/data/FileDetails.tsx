import { useQuery } from "@tanstack/react-query"
import { Alert, Button, Drawer, Pagination, Spin } from "antd"
import { ChartSpline } from "lucide-react"
import { useState } from "react"
import { channels } from "../../../contracts/compute/signals"
import type { FileReview } from "../../../contracts/http/catalog"
import { defaultQuery, type IndexedFile, pageSize } from "../../../contracts/http/data"
import { count, dateTime, size } from "../../ui/format"
import { TechnicalValue } from "../../ui/TechnicalValue"
import { issueLabels } from "./catalog"
import { measures, quantity, rates } from "./measurements"
import { filesQuery } from "./queries"

export function reviewStatus(review?: FileReview) {
  if (!review) return <span className="context">待建索引</span>
  if (!review.profile) return <span className="negative">读取失败</span>
  const issues = review.profile.quality.issues
  if (issues.length) return <span className="caution">复核 · {issues.length}</span>
  return <span className="positive">未见异常</span>
}

function Report({ review, onPreview }: { review?: FileReview; onPreview: (cycle?: number) => void }) {
  if (!review)
    return (
      <p className="fine-print">打开曲线会同时生成该文件的分析报告。批量处理可在概览或文件目录点击“建立分析索引”。</p>
    )
  if (!review.profile) return <Alert type="error" title="读取失败" description={review.error} />
  const { metadata, quality } = review.profile
  return (
    <>
      <div className="section-heading">
        <h2>信号质量</h2>
        <span className="context">{dateTime(review.checkedAt)}</span>
      </div>
      <p>
        共 {count(quality.cycles)} 条循环记录，{count(quality.points)} 个采样点。
      </p>
      {quality.issues.length ? (
        <>
          {quality.issues.map(({ rule, count: n, positions }) => (
            <div className="quality-rule" key={rule}>
              <div className="section-heading">
                <b>{issueLabels[rule]}</b>
                <span className="caution">{count(n)} 条</span>
              </div>
              <div className="quality-examples">
                {positions.map((offset) => (
                  <button
                    key={offset}
                    type="button"
                    className="link"
                    title={`查看第 ${offset + 1} 条记录的信号`}
                    onClick={() => onPreview(offset)}
                  >
                    #{offset + 1}
                  </button>
                ))}
                {n > positions.length && <span className="context">…</span>}
              </div>
            </div>
          ))}
          <p className="fine-print">
            点击记录序号查看曲线。每项最多列出前 12 条。关键通道包括时间、电压、电流和放电容量。同一条记录可能涉及多项。
          </p>
        </>
      ) : (
        <p className="fine-print positive">未发现信号异常。</p>
      )}
      <h2>统计特征</h2>
      {quality.stats ? (
        <div className="file-statistics">
          <table>
            <thead>
              <tr>
                <th>信号</th>
                <th>样本数</th>
                <th>最小</th>
                <th>均值</th>
                <th>最大</th>
              </tr>
            </thead>
            <tbody>
              {channels.map((key) => {
                const row = quality.stats?.[key]
                return (
                  <tr key={key}>
                    <td>
                      {measures[key].name} / {measures[key].unit}
                    </td>
                    <td>{count(row?.count ?? 0)}</td>
                    <td>{quantity(row?.min, "")}</td>
                    <td>{quantity(row?.mean, "")}</td>
                    <td>{quantity(row?.max, "")}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          <p className="fine-print">汇总全部循环的有效采样点，缺测值不参与均值计算。</p>
        </div>
      ) : (
        <p className="context">补建分析索引后可查看各信号统计。</p>
      )}
      {review.identical > 1 && (
        <Alert
          type="warning"
          title={`该数据源内共 ${count(review.identical)} 条路径的内容相同`}
          description="按文件分别保留标签，划分时只使用一份。"
        />
      )}
      {review.related > review.identical && (
        <Alert type="warning" title={`共有 ${count(review.related)} 条路径使用相同电芯编号，内容存在差异`} />
      )}
      <dl className="metadata">
        <dt>电芯编号</dt>
        <dd>{metadata.cellId ?? "未记录"}</dd>
        <dt>正极 / 负极</dt>
        <dd>
          {metadata.cathode ?? "—"} / {metadata.anode ?? "—"}
        </dd>
        <dt>封装</dt>
        <dd>{metadata.formFactor ?? "—"}</dd>
        <dt>标称容量</dt>
        <dd>{quantity(metadata.nominalAh, "Ah")}</dd>
        <dt>充电倍率</dt>
        <dd>{rates(metadata.chargeRates)}</dd>
        <dt>放电倍率</dt>
        <dd>{rates(metadata.dischargeRates)}</dd>
        <dt>实测温度</dt>
        <dd>
          {quality.temperatureCycles
            ? `${quantity(quality.temperatureMin, "°C", 2)} 至 ${quantity(quality.temperatureMax, "°C", 2)}（${count(quality.temperatureCycles)} 条记录）`
            : "未记录"}
        </dd>
        <dt>SHA-256</dt>
        <dd>
          <TechnicalValue value={review.digest} />
        </dd>
      </dl>
    </>
  )
}

export function labelStatus(file: IndexedFile) {
  if (file.cycles !== null) return <span className="positive">有效</span>
  if (file.labelKey !== null) return <span className="negative">值无效</span>
  return <span className="caution">未匹配</span>
}

function RelatedFiles({ id, file, onOpen }: { id: string; file: IndexedFile; onOpen: (other: IndexedFile) => void }) {
  const [page, setPage] = useState(1)
  const { data, error } = useQuery(filesQuery(id, { ...defaultQuery, relatedTo: file.id, page }))
  const digest = file.review?.profile ? file.review.digest : undefined
  if (error) return <Alert type="error" title={error.message} />
  if (!data) return <Spin />
  if (data.total < 2) return null
  return (
    <section className="related-files">
      <h2>同名、同编号或相同内容 · {count(data.total)}</h2>
      {data.items.map((row) => {
        const same = digest && row.review?.profile && row.review.digest === digest
        const conflict = same && row.cycles !== null && file.cycles !== null && row.cycles !== file.cycles
        return (
          <div className="related-file" key={row.id}>
            <button
              className="link truncate"
              type="button"
              disabled={file.id === row.id}
              title={`${row.group}/${row.name}`}
              onClick={() => onOpen(row)}
            >
              {row.group}/{row.name}
            </button>
            <span className={conflict ? "negative" : "context"}>
              {row.cycles === null ? labelStatus(row) : `${count(row.cycles)} 圈`}
              {conflict && " · 标签冲突"}
            </span>
            <small className="context">
              {row.id === file.id
                ? "当前文件"
                : same
                  ? "内容相同"
                  : !row.review?.profile || !digest
                    ? "内容待核对"
                    : "内容不同"}
              {" · "}
              {row.labelFile ?? "无标签文件"}
            </small>
          </div>
        )
      })}
      <Pagination
        hideOnSinglePage
        size="small"
        simple
        pageSize={pageSize}
        total={data.total}
        current={data.page}
        onChange={setPage}
      />
    </section>
  )
}

export function FileDetails({
  sourceId,
  onOpen,
  file,
  onClose,
  onPreview,
}: {
  file: IndexedFile
  sourceId: string
  onOpen: (other: IndexedFile) => void
  onClose: () => void
  onPreview: (cycle?: number) => void
}) {
  return (
    <Drawer
      title="文件信息"
      open
      size="min(480px, 96vw)"
      extra={
        <Button type="primary" icon={<ChartSpline size={15} />} onClick={() => onPreview()}>
          查看曲线
        </Button>
      }
      onClose={onClose}
    >
      <h2 className="filename">{file.name}</h2>
      {(file.copies > 1 || (file.review?.profile && (file.review.identical > 1 || file.review.related > 1))) && (
        <RelatedFiles id={sourceId} file={file} onOpen={onOpen} />
      )}
      <Report review={file.review} onPreview={onPreview} />
      <h2>文件属性</h2>
      <dl className="metadata">
        <dt>数据分组</dt>
        <dd>{file.group}</dd>
        <dt>相对路径</dt>
        <dd>
          <code>
            {file.group}/{file.name}
          </code>
        </dd>
        <dt>文件大小</dt>
        <dd>
          {size(file.bytes)} · {count(file.bytes)} 字节
        </dd>
        <dt>修改时间</dt>
        <dd>{dateTime(file.modifiedAt)}</dd>
        <dt>同名文件</dt>
        <dd>{file.copies} 条路径</dd>
        <dt>索引标识</dt>
        <dd>
          <TechnicalValue value={file.id} label="查看原始标识" />
        </dd>
      </dl>
      <h2>EOL</h2>
      <dl className="metadata">
        <dt>匹配状态</dt>
        <dd>{labelStatus(file)}</dd>
        <dt>循环次数</dt>
        <dd>{file.cycles === null ? "—" : count(file.cycles)}</dd>
        <dt>原始数值</dt>
        <dd>{file.rawLabel ?? "—"}</dd>
        <dt>标签文件</dt>
        <dd>{file.labelFile ? `Life labels/${file.labelFile}` : "未找到分组标签文件"}</dd>
        <dt>匹配键</dt>
        <dd>{file.labelKey ?? "未匹配"}</dd>
      </dl>
      {file.labelKey && file.labelKey !== file.name && (
        <p className="fine-print">此记录按 Tongji 的文件名别名规则匹配。</p>
      )}
      <p className="fine-print">文件属性和 EOL 来自上次扫描。内容与编号仅核对已索引文件。</p>
    </Drawer>
  )
}
