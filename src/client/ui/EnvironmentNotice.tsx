import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Alert, App, Button } from "antd"
import { deviceWarning } from "../../contracts/http/devices"
import { extraIssue, type Purpose, purposeNames, type TrainingExtra } from "../../contracts/http/environments"
import { environmentQuery, type Status } from "../api/environment"
import { openSettings } from "../workbench/settingsLocation"

interface Requirement {
  purpose: Purpose
  extra?: TrainingExtra
}

function issue(data: Status | undefined, { purpose, extra }: Requirement) {
  if (!data) return "正在读取环境设置…"
  if (data.updating) return "这个 Python 环境正在更新，请等待安装完成。"
  if ("gpus" in data) {
    const warning = deviceWarning("auto", data)
    if (warning) return warning
  }
  if (data.failure) return data.failure
  if (!data.installed) return `请先为${purposeNames[purpose]}选择 Python 环境。`
  if (extra) return extraIssue(extra, data.missing?.[extra])
}

/** Read the current binding before an upload or batch without starting Python. */
export function useEnvironmentNotice(purpose: Purpose, close?: () => void, enabled = true, extra?: TrainingExtra) {
  const { data, error } = useQuery({ ...environmentQuery(purpose), enabled })
  const reason = error?.message || issue(data, { purpose, extra })
  const blocked = enabled && !!reason
  const notice = blocked ? (
    <Alert
      type="warning"
      showIcon
      title={reason}
      action={
        data && (
          <Button
            size="small"
            onClick={() => {
              close?.()
              openSettings(purpose)
            }}
          >
            配置环境
          </Button>
        )
      }
    />
  ) : (
    <span className="context">运行环境 · {data?.name}</span>
  )
  return { blocked, notice }
}

/** Menus can contain many actions. Fetch only when the user actually starts one. */
export function useEnvironmentCheck() {
  const client = useQueryClient()
  const { message, modal } = App.useApp()
  return useMutation({
    mutationFn: async (request: Requirement) => {
      const data = await client.fetchQuery(environmentQuery(request.purpose)).catch((error: Error) => {
        void message.error(error.message)
      })
      if (!data) return
      const reason = issue(data, request)
      if (!reason) return data
      modal.confirm({
        title: `配置${purposeNames[request.purpose]}环境`,
        content: reason,
        okText: "前往环境设置",
        cancelText: "返回",
        onOk: () => openSettings(request.purpose),
      })
    },
  })
}
