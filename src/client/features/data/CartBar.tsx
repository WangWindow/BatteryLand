import { useQuery } from "@tanstack/react-query"
import { App, Button, Drawer } from "antd"
import { ShoppingCart, Trash2 } from "lucide-react"
import { useState } from "react"
import type { FileQuery, Selection, Source } from "../../../contracts/http/data"
import { AsyncView } from "../../ui/AsyncView"
import { feature } from "../../ui/feature"
import { count } from "../../ui/format"
import { SaveDatasetButton } from "../datasets/SaveDataset"
import { selectionQuery } from "./queries"
import { totals } from "./summary"
import "./cart.css"

const CartDetails = feature(() => import("./CartDetails"))

export interface CartProps {
  source: Source
  busy: boolean
  onSelect: (change: Selection | null) => void
}
interface Props extends CartProps {
  query: FileQuery
  visible: boolean
  outside: number
  onDataset: (versionId: string) => void
  showSelected: () => void
}

export function CartBar({ source, busy, onSelect, query, visible, outside, onDataset, showSelected }: Props) {
  const [open, setOpen] = useState(false)
  const { modal } = App.useApp()
  const { selected } = totals(source)
  const { data } = useQuery({ ...selectionQuery(source.id), enabled: visible && selected > 0 && !busy })
  const info = data?.count === selected ? data : undefined
  const clear = () =>
    modal.confirm({
      title: "清空购物车？",
      content: `将移出 ${source.name} 的 ${count(selected)} 个文件，包括其他文件夹的已选项。保留原始文件、索引和已有数据集。`,
      okText: "清空购物车",
      cancelText: "取消",
      onOk: () => onSelect(null),
    })
  const save = (
    <SaveDatasetButton
      sourceId={source.id}
      query={query}
      disabled={busy || !selected}
      onOpen={(id) => {
        setOpen(false)
        onDataset(id)
      }}
    />
  )
  return (
    <>
      <section className="cart-bar" aria-label="数据集购物车">
        <Button type="text" icon={<ShoppingCart size={17} />} title="按文件夹查看购物车" onClick={() => setOpen(true)}>
          购物车 {count(selected)}
        </Button>
        <span className="cart-summary truncate context" aria-live="polite">
          {selected ? (
            <>
              {info && (
                <>
                  {count(info.groups.length)} 个文件夹 ·{" "}
                  {info.reviewed === selected
                    ? `去重后 ${count(info.contents)} 块`
                    : `待索引 ${count(selected - info.reviewed)} 个`}
                </>
              )}
              {outside > 0 && <span className="caution"> · 其他位置 {count(outside)}</span>}
              {!!info?.conflicts && <span className="negative"> · {count(info.conflicts)} 组标签冲突</span>}
            </>
          ) : (
            "勾选或框选即可加入，切换文件夹会保留选择"
          )}
        </span>
        <span className="spacer" />
        {selected > 0 && (
          <Button
            type="text"
            title="清空购物车"
            aria-label="清空购物车"
            icon={<Trash2 size={15} />}
            disabled={busy}
            onClick={clear}
          />
        )}
        {save}
      </section>
      {visible && open && (
        <Drawer
          open
          onClose={() => setOpen(false)}
          placement="bottom"
          size="min(74vh,700px)"
          title={`购物车 · ${source.name}`}
          extra={save}
        >
          <AsyncView label="购物车">
            <CartDetails
              source={source}
              busy={busy}
              onSelect={onSelect}
              showSelected={() => {
                setOpen(false)
                showSelected()
              }}
            />
          </AsyncView>
        </Drawer>
      )}
    </>
  )
}
