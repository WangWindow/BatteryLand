import { useAddress } from "../ui/address"
import { environmentPages } from "./pages"

export const groups = [
  { key: "appearance", label: "外观与布局", category: "工作台", terms: "颜色 主题 浅色 深色 恢复默认布局 侧栏 面板" },
  {
    key: "service",
    label: "服务与存储",
    category: "本机",
    terms: "本机服务 版本 构建 实例 数据源 地址 目录与空间 磁盘 数据库 持久目录 计算目录 上传 导出环境摘要",
  },
  { key: "logs", label: "操作日志", category: "本机", terms: "操作 日志 运行 服务 数据 创建 更新 删除 异常" },
  { key: "system", label: "系统资源", category: "服务器", terms: "硬件 CPU 内存 GPU 显卡 CUDA 负载 利用率 监控" },
  {
    key: "tasks",
    label: "任务调度",
    category: "服务器",
    terms: "队列 历史 任务 取消 索引 运行 最大并行任务数 并发 进程 调度与资源",
  },
  { key: "tools", label: "可选工具", category: "服务器", terms: "Netron ONNX safetensors 模型 预览 安装 离线 卸载" },
  {
    key: "python",
    label: "解释器与软件包",
    category: "Python 环境",
    terms: "venv conda uv pip python 创建 环境 添加 安装 卸载 更新 依赖 包管理",
  },
  { key: "reader", label: "电芯曲线", category: "功能关联", terms: "读取 信号缓存 python polars" },
  { key: "training", label: "模型训练", category: "功能关联", terms: "GPU CUDA 特征缓存 python torch 联邦学习" },
] as const

export type SettingsGroup = (typeof groups)[number]["key"]

export function environmentGroup(key?: SettingsGroup) {
  return environmentPages.some((page) => page === key)
}

export function openSettings(key: SettingsGroup = "appearance") {
  window.location.hash = `#${environmentGroup(key) ? "environment" : "settings"}/${key}`
}

export function useSettingsLocation() {
  const address = useAddress()
  if (address.startsWith("#environment/"))
    return (
      groups.find(({ key }) => environmentGroup(key) && key === address.slice(13).split("/")[0]) ??
      groups.find((g) => g.key === "system")
    )
  if (!address.startsWith("#settings/")) return
  // Preserve bookmarks for settings now shown alongside the corresponding service or queue.
  const name = address.slice(10)
  const target = name === "storage" ? "service" : name === "scheduler" ? "tasks" : name
  return groups.find(({ key }) => key === target) ?? groups[0]
}

export function openPython(id?: string) {
  window.location.hash = `#environment/python${id ? `/${id}` : ""}`
}
