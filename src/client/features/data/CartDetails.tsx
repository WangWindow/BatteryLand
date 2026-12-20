import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Alert, App, Button, Empty, Input, Spin, Tree, type TreeDataNode } from "antd"
import { Folder, Search, X } from "lucide-react"
import { type ComponentRef, useMemo, useRef, useState } from "react"
import type { Cart, CartFile } from "../../../contracts/http/catalog"
import { selectedFiles } from "../../../contracts/http/data"
import { request } from "../../api/http"
import { count, size } from "../../ui/format"
import { useBox } from "../../ui/useBox"
import type { CartProps } from "./CartBar"
import { InspectionButton } from "./Inspection"
import { refreshSelection } from "./queries"

type Group = Cart["groups"][number]
function status(file: CartFile) {
  if (file.error)
    return (
      <span className="negative truncate" title={file.error}>
        读取失败
      </span>
    )
  if (!file.digest) return <span className="context">待建索引</span>
  if (file.conflict) return <span className="negative">同内容标签冲突</span>
  if (file.duplicateOf)
    return (
      <span className="caution truncate" title={`保存时保留 ${file.duplicateOf}`}>
        重复 → {file.duplicateOf}
      </span>
    )
  return <span className="context">保留</span>
}

export default function CartDetails({
  source,
  onSelect,
  busy,
  showSelected,
}: CartProps & { showSelected: () => void }) {
  const [search, setSearch] = useState("")
  const tree = useRef<ComponentRef<typeof Tree>>(null)
  const { message, modal } = App.useApp()
  const cache = useQueryClient()
  const box = useBox()
  const id = source.id
  const cart = useQuery({
    queryKey: ["selection", id, "cart"],
    queryFn: ({ signal }) => request<Cart>(`sources/${id}/selection/cart`, { signal }),
    staleTime: 0,
    gcTime: 0,
  })
  const removeGroup = useMutation({
    mutationFn: ({ name, membership }: Group) =>
      request(`sources/${id}/selection/query`, {
        method: "POST",
        body: JSON.stringify({ mode: "remove", query: { ...selectedFiles, group: name }, expected: membership }),
      }),
    onSettled: () => refreshSelection(cache, id),
    onError: (error: Error) => void message.error(error.message),
  })
  const summary = cart.data?.summary
  const blocked = busy || removeGroup.isPending || cart.isFetching
  const groups = useMemo(() => {
    const q = search.trim().toLowerCase()
    return (cart.data?.groups ?? [])
      .map((group) => ({
        ...group,
        shown: group.files.filter((f) => {
          return !q || `${f.group}/${f.name} ${f.cellId ?? ""} ${f.digest ?? ""}`.toLowerCase().includes(q)
        }),
      }))
      .filter((g) => g.shown.length)
  }, [cart.data, search])
  const [expanded, setExpanded] = useState<string[]>()
  const keys = groups.map((g) => g.name)
  const allOpen = keys.every((k) => expanded?.includes(k) ?? (keys.length === 1 || !!search || !!summary?.conflicts))
  const nodes: TreeDataNode[] = groups.map((group) => ({
    key: group.name,
    title: (
      <div className="cart-item">
        <Folder size={15} />
        <strong className="truncate" title={group.name}>
          {group.name}
        </strong>
        <span className="context">
          {group.shown.length !== group.files.length && `${count(group.shown.length)} / `}
          {count(group.files.length)} 个文件
        </span>
        <span className="spacer" />
        <button
          type="button"
          className="link"
          disabled={blocked}
          aria-label={`移出 ${group.name} 整个文件夹`}
          onClick={(e) => {
            e.stopPropagation()
            modal.confirm({
              title: `移出 ${group.name} 的所有已选文件？`,
              content: `本次移出 ${count(group.files.length)} 个文件，包括搜索结果以外的文件。原始数据不变。`,
              okText: "移出文件夹",
              cancelText: "取消",
              onOk: () => removeGroup.mutateAsync(group),
            })
          }}
        >
          移出文件夹
        </button>
      </div>
    ),
    children: group.shown.map((f) => ({
      key: `file/${f.id}`,
      title: (
        <div className="cart-file" title={`${f.group}/${f.name} · ${f.digest ?? "待建索引"}`}>
          <span className="truncate">{f.name}</span>
          <span className="context cart-size">{size(f.bytes)}</span>
          <span className="context">{f.cycles === null ? "无真值" : `${count(f.cycles)} 圈`}</span>
          <code className="context cart-digest">{f.digest?.slice(0, 12) ?? "—"}</code>
          {status(f)}
          <button
            type="button"
            disabled={blocked}
            aria-label={`移出 ${f.group}/${f.name}`}
            title="移出购物车"
            onClick={() => onSelect({ ids: [f.id], selected: false })}
          >
            <X size={15} />
          </button>
        </div>
      ),
    })),
  }))
  return (
    <section className="cart-details">
      <div className="cart-tools">
        <Input
          aria-label="搜索购物车"
          prefix={<Search size={14} />}
          value={search}
          onChange={(e) => {
            setSearch(e.target.value)
            setExpanded(undefined)
            tree.current?.scrollTo(0)
          }}
          allowClear
          placeholder="文件夹、文件名、电芯编号或摘要"
        />
        <Button type="text" disabled={!keys.length} onClick={() => setExpanded(allOpen ? [] : keys)}>
          {allOpen ? "全部折叠" : "全部展开"}
        </Button>
        <Button type="text" onClick={showSelected}>
          在目录查看
        </Button>
        {summary && summary.reviewed < summary.count && <InspectionButton id={id} disabled={blocked} />}
      </div>
      {summary && (
        <div className="context cart-note">
          已选 {count(summary.count)} 个文件 · {size(summary.bytes)} · 已索引 {count(summary.reviewed)} · 不同内容{" "}
          {count(summary.contents)} · 重复副本 {count(summary.reviewed - summary.contents)}。按 SHA-256
          去重，优先保留有真值的文件。
        </div>
      )}
      {!!summary?.conflicts && (
        <Alert type="warning" title="同一内容有不同 EOL。请核对标记为“同内容标签冲突”的文件并移出错误副本。" />
      )}
      {cart.error && (
        <Alert
          type="error"
          title={cart.error.message}
          action={<Button onClick={() => void cart.refetch()}>重试</Button>}
        />
      )}
      <div className="cart-folders" ref={box.ref}>
        {cart.isLoading ? (
          <Spin />
        ) : nodes.length ? (
          <Tree
            ref={tree}
            blockNode
            selectable={false}
            height={Math.max(100, box.height)}
            treeData={nodes}
            expandedKeys={expanded ?? (allOpen ? keys : [])}
            onExpand={(keys) => setExpanded(keys.map(String))}
            expandAction="click"
          />
        ) : (
          <Empty description={summary?.count ? "没有匹配的已选文件" : "购物车为空"} />
        )}
      </div>
    </section>
  )
}
