import type { Audit } from "../../../contracts/compute/observations"
import type { AnalyzedCell } from "../../../contracts/http/observations"
import { count, decimal } from "../../ui/format"
import { TechnicalValue } from "../../ui/TechnicalValue"
import { issueLabels } from "../data/catalog"
import { type Row, stages } from "./classification"

const names: Record<string, string> = {
  voltageV: "电压",
  currentA: "电流",
  dischargeAh: "放电容量",
  chargeAh: "充电容量",
  temperatureC: "温度",
  timeS: "时间",
}
export function ProtocolDetails({ audit }: { audit: Audit }) {
  return (
    <>
      <dt>充电协议</dt>
      <dd>{stages(audit.charge)}</dd>
      <dt>放电协议</dt>
      <dd>{stages(audit.discharge)}</dd>
    </>
  )
}
export function WindowDetails({ audit }: { audit: Audit }) {
  const w = audit.window
  const example = (list: number[]) => (list.length ? ` · 示例位置 ${list.join("、")}` : "")
  return (
    <div className="window-details">
      <h3>前 {w.inspected} 条循环记录</h3>
      <p>
        编号 {w.first ?? "未知"} → {w.last ?? "未知"} · 开头连续 {w.contiguous} 条 · 跳过 {count(w.gaps)} 个编号
        {example(w.examples.gaps)}
      </p>
      <p>
        电压、电流、放电容量均有值 {w.present} 条{example(w.examples.missing)} · 三者等长 {w.aligned} 条
        {example(w.examples.lengths)} · 与时间对齐 {w.timed} 条
      </p>
      <table>
        <thead>
          <tr>
            {["通道", "有数值", "全数值", "字段缺失", "空数组", "格式异常", "长度与时间不同"].map((item) => (
              <th key={item}>{item}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {Object.entries(w.fields).map(([key, n]) => (
            <tr key={key}>
              <td>{names[key] ?? key}</td>
              <td>{n.present ?? 0}</td>
              <td>{n.complete ?? 0}</td>
              <td>{n.absent ?? 0}</td>
              <td>{n.empty ?? 0}</td>
              <td>{n.invalid ?? 0}</td>
              <td>{n.unaligned ?? 0}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export type PreviewCell = (cell: AnalyzedCell, cycle?: number) => void

export function CellAudit({ row: { cell, checks, values }, onPreview }: { row: Row; onPreview: PreviewCell }) {
  const { metadata: m, quality: q } = cell.review.profile
  return (
    <div className="cell-audit">
      <dl>
        <dt>来源</dt>
        <dd>
          {cell.sourceName} / {cell.group} / {cell.name}
        </dd>
        <dt>内容摘要</dt>
        <dd>
          {cell.paths} 个路径 <TechnicalValue value={cell.review.digest} />
        </dd>
        <dt>EOL</dt>
        <dd>
          {cell.rawLabel ?? "—"} · {cell.labelFile ?? "无匹配文件"}
          {cell.conflicting && ` · 副本最大标签 ${cell.maxLabel}`}
        </dd>
        <dt>材料与形态</dt>
        <dd>{[m.cathode, m.anode, m.electrolyte, m.formFactor].map((v) => v ?? "—").join(" / ")}</dd>
        <dt>工作范围</dt>
        <dd>
          {decimal(m.minVoltageV)} – {decimal(m.maxVoltageV)} V · SOC {values.soc}
        </dd>
        <dt>实测温度</dt>
        <dd>
          {q.temperatureCycles
            ? `${decimal(q.temperatureMin)} – ${decimal(q.temperatureMax)} °C · ${count(q.temperatureCycles)} 条记录`
            : "未提供"}
        </dd>
        {cell.audit && <ProtocolDetails audit={cell.audit} />}
        <dt>核验</dt>
        <dd>{checks.all.join(" · ") || "未发现异常"}</dd>
        {q.issues.map((issue) => (
          <div className="audit-examples" key={issue.rule}>
            <span>
              {issueLabels[issue.rule]} · {count(issue.count)} 条
            </span>
            {issue.positions.map((pos) => (
              <button key={pos} type="button" className="link" onClick={() => onPreview(cell, pos)}>
                记录 {pos + 1}
              </button>
            ))}
          </div>
        ))}
      </dl>
      {cell.audit ? <WindowDetails audit={cell.audit} /> : <p>补建分析索引后可查看分通道统计。</p>}
    </div>
  )
}
