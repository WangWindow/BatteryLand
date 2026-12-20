import { useQuery } from "@tanstack/react-query"
import { Alert, Drawer, Spin } from "antd"
import type { Task } from "../../../contracts/http/system"
import type { Analysis } from "../../../contracts/http/transfer"
import { request } from "../../api/http"
import { dateTime } from "../../ui/format"
import { ActiveDiagnosis, ProjectionResults } from "./ProjectionPanel"

export default function DiagnosisDrawer({ task, dark, onClose }: { task: Task; dark: boolean; onClose: () => void }) {
  const { data, error, isLoading, refetch } = useQuery({
    queryKey: ["diagnosis", task.id],
    queryFn: ({ signal }) => request<Analysis>(`transfer/analyses/${task.id}`, { signal }),
    staleTime: 0,
    refetchInterval: (q) => (q.state.data?.state === "queued" || q.state.data?.state === "preparing" ? 1200 : false),
  })
  return (
    <Drawer open title={task.name} size="min(980px,98vw)" onClose={onClose}>
      <p className="fine-print">提交时间 · {dateTime(task.createdAt)}</p>
      {isLoading && <Spin />}
      {error && <Alert type="error" title={error.message} />}
      {data &&
        (data.result ? (
          <ProjectionResults title={task.name} report={data.result} dark={dark} />
        ) : data.state === "queued" || data.state === "preparing" ? (
          <ActiveDiagnosis data={data} refetch={refetch} />
        ) : (
          <Alert type={data.state === "failed" ? "error" : "warning"} title={data.message} />
        ))}
    </Drawer>
  )
}
