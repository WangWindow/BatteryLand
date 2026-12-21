import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Alert, App, Button } from "antd"
import { type Device, deviceWarning } from "../../contracts/http/devices"
import { type Purpose, purposeNames } from "../../contracts/http/environments"
import { environmentQuery, type Status } from "../api/environment"
import { openSettings } from "../workbench/settingsLocation"

interface Requirement {
  purpose: Purpose
  device?: Device
}

function issue(data: Status | undefined, { purpose, device = "auto" }: Requirement) {
  if (!data) return "正在读取环境设置…"
  if (data.updating) return "这个 Python 环境正在更新，请等待安装完成。"
  if ("gpus" in data) {
    const warning = deviceWarning(device, data)
    if (warning) return warning
  }
  if (data.failure && device !== "cpu") return data.failure
  if (!data.installed) return `请先为${purposeNames[purpose]}选择 Python 环境。`
  if (data.missing?.length) return `训练环境缺少 ${data.missing.join("、")}。请安装推荐依赖后重新检查。`
}

/** Read the current binding before an upload or batch without starting Python. */
export function useEnvironmentNotice(purpose: Purpose, close?: () => void, enabled = true) {
  const { data, error } = useQuery({ ...environmentQuery(purpose), enabled })
  const reason = error?.message || issue(data, { purpose })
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
