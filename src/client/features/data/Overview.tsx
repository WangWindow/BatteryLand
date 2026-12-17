import { Button, Segmented } from "antd"
import {
  ArrowRight,
  ChartNoAxesCombined,
  Database,
  FileQuestion,
  Files,
  FolderOpen,
  HardDrive,
  Table2,
} from "lucide-react"
import { lazy, useState } from "react"
import type { FileQuery, Source } from "../../../contracts/http/data"
import { AsyncView } from "../../ui/AsyncView"
import { count, dateTime, size } from "../../ui/format"
import { totals } from "./summary"

const Composition = lazy(() => import("../../charts/Composition"))
const GroupTable = lazy(() => import("./GroupTable"))

export type Browse = (options?: Partial<FileQuery>) => void

interface OverviewProps {
  source: Source
  dark: boolean
  onBrowse: Browse
}

export function Welcome({ onRegister, onFile }: { onRegister: () => void; onFile: () => void }) {
  return (
    <div className="welcome">
      <section>
        <div className="welcome-heading">
          <Database size={29} />
          <h1>开始使用 BatteryLand</h1>
        </div>
        <p>登记服务器上的 BatteryLife 目录，即可浏览数据分组、文件和寿命标签。</p>
        <div className="welcome-actions">
          <Button type="primary" icon={<HardDrive size={16} />} onClick={onRegister}>
            登记服务器目录
          </Button>
          <Button icon={<FolderOpen size={16} />} onClick={onFile}>
            打开本机文本文件
          </Button>
        </div>
        <div className="welcome-guide">
          <h2>如何选择数据目录</h2>
          <p>选择包含各数据分组的上一级目录。寿命标签可选。</p>
          <pre>
            BatteryLife_Processed/{"\n"}├─ CALCE/{"\n"}│ └─ CALCE_CS2_33.pkl{"\n"}└─ Life labels/{"\n"} └─
            CALCE_labels.json
          </pre>
        </div>
        <p className="fine-print">登记只创建索引，不复制数据，也不执行 PKL 内容。本机文本仅在浏览器中打开。</p>
      </section>
    </div>
  )
}

export function Overview({ source, dark, onBrowse }: OverviewProps) {
  const [view, setView] = useState("chart")
  // Bound the canvas height on sources with hundreds of groups.
  const canPlot = source.groups.length <= 100
  const summary = totals(source)
  const unmatched = summary.files - summary.matched - summary.invalid
  return (
    <div className="page overview">
      <div className="page-heading">
        <div>
          <h1>数据概览</h1>
          <div className="context">
            {source.name} <span>·</span> 索引更新于 {dateTime(source.scannedAt)}
          </div>
        </div>
        <Button type="primary" icon={<ArrowRight size={16} />} iconPlacement="end" onClick={() => onBrowse()}>
          浏览文件
        </Button>
      </div>
      <div className="metrics">
        <button type="button" onClick={() => onBrowse()}>
          <span>
            <Files />
            PKL 文件
          </span>
          <strong>{count(summary.files)}</strong>
          <small>{source.groups.length} 个分组</small>
        </button>
        <button type="button" onClick={() => onBrowse({ sort: "bytes", order: "desc" })}>
          <span>
            <HardDrive />
            文件总大小
          </span>
          <strong>{size(summary.bytes)}</strong>
          <small>原目录 · 只读登记</small>
        </button>
        <button type="button" onClick={() => onBrowse({ filter: "matched" })}>
          <span>
            <ChartNoAxesCombined />
            有效寿命标签
          </span>
          <strong>{count(summary.matched)}</strong>
          <small>覆盖率 {((summary.matched / summary.files) * 100).toFixed(1)}%</small>
        </button>
        <button type="button" onClick={() => onBrowse({ filter: "duplicates" })}>
          <span>
            <FileQuestion />
            跨组同名文件
          </span>
          <strong>{count(summary.duplicates)}</strong>
          <small>保留所有路径</small>
        </button>
      </div>
      <div className="section-heading">
        <h2>文件组成</h2>
        {canPlot ? (
          <Segmented
            value={view}
            onChange={setView}
            options={[
              { label: "桑基图", value: "chart", icon: <ChartNoAxesCombined size={14} /> },
              { label: "分组表", value: "table", icon: <Table2 size={14} /> },
            ]}
          />
        ) : (
          <span className="context">分组较多，已切换为分页表格</span>
        )}
      </div>
      <div className="legend">
        <button type="button" onClick={() => onBrowse({ filter: "matched" })}>
          <i className="valid" />
          有效标签 {count(summary.matched)}
        </button>
        <button type="button" onClick={() => onBrowse({ filter: "unmatched" })}>
          <i className="missing" />
          未匹配 {count(unmatched)}
        </button>
        <button type="button" onClick={() => onBrowse({ filter: "invalid" })}>
          <i className="invalid" />
          值无效 {count(summary.invalid)}
        </button>
        <span>按文件路径计数，点击可查看明细</span>
      </div>
      {view === "chart" && canPlot ? (
        <AsyncView label="桑基图" key="chart">
          <Composition source={source} dark={dark} onBrowse={onBrowse} />
        </AsyncView>
      ) : (
        <AsyncView label="分组表" key="table">
          <GroupTable source={source} onBrowse={onBrowse} />
        </AsyncView>
      )}
      <p className="fine-print">
        寿命标签来自 Life labels 目录。未匹配表示未找到对应键，值无效表示记录并非正整数。文件数不代表独立电芯数。
      </p>
    </div>
  )
}
