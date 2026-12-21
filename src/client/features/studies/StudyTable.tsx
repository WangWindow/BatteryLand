import { Input, Table, type TableProps, type TableRef } from "antd"
import { Search } from "lucide-react"
import { useEffect, useRef } from "react"
import { useBox } from "../../ui/useBox"

export function StudySearch({
  label,
  value,
  onChange,
}: {
  label: string
  value: string
  onChange: (value: string) => void
}) {
  return (
    <Input
      className="study-search"
      allowClear
      aria-label={label}
      placeholder={label}
      prefix={<Search size={14} />}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  )
}

type Props<T extends object> = TableProps<T> & { minWidth: number; filter?: string }

/** Keep the heading visible and avoid mounting thousands of group pairs or cell matches. */
export function StudyTable<T extends object>({ minWidth, filter, ...props }: Props<T>) {
  const table = useRef<TableRef>(null)
  const box = useBox()
  const virtual = (props.dataSource?.length ?? 0) > 300
  useEffect(() => {
    if (filter !== undefined) table.current?.scrollTo({ top: 0 })
  }, [filter])
  return (
    <div ref={box.ref} className={virtual ? "study-table-large" : undefined}>
      <Table<T>
        {...props}
        ref={table}
        size="small"
        pagination={false}
        virtual={virtual}
        scroll={{ x: minWidth, y: virtual ? Math.max(150, box.height - 40) : "clamp(190px, 43dvh, 520px)" }}
      />
    </div>
  )
}
