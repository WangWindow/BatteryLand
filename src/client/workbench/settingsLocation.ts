import { useAddress } from "../ui/address"
import { environmentPages } from "./pages"

export const groups = [
  { key: "appearance", label: "外观与布局", category: "工作台", terms: "颜色 主题 浅色 深色 恢复默认布局 侧栏 面板" },
  { key: "storage", label: "目录与空间", category: "工作台", terms: "磁盘 数据库 持久目录 计算目录 上传 导出环境摘要" },
  { key: "system", label: "系统资源", category: "硬件", terms: "CPU 内存 GPU 显卡 CUDA 负载 利用率 监控" },
  { key: "tasks", label: "调度与资源", category: "硬件", terms: "队列 历史 任务 取消 索引 运行 并行 GPU" },
  {
    key: "python",
    label: "解释器与软件包",
    category: "Python 环境",
    terms: "venv conda uv pip python 创建 环境 添加 安装 卸载 更新 依赖 包管理",
  },
  { key: "reader", label: "电芯曲线", category: "功能关联", terms: "读取 信号缓存 python polars" },
  { key: "inference", label: "ONNX 推理", category: "功能关联", terms: "CPU 模型 检查 python" },
  { key: "training", label: "模型训练", category: "功能关联", terms: "GPU CUDA 特征缓存 python torch 联邦学习" },
  { key: "scheduler", label: "任务调度", category: "服务", terms: "并行 并发 索引 进程 内存 资源 队列" },
  { key: "logs", label: "操作日志", category: "服务", terms: "操作 日志 运行 服务 数据 创建 更新 删除 异常" },
  { key: "service", label: "本机服务", category: "服务", terms: "版本 构建 实例 数据源 地址 日志" },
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
  return groups.find(({ key }) => key === address.slice(10)) ?? groups[0]
}

export function openPython(id?: string) {
  window.location.hash = `#environment/python${id ? `/${id}` : ""}`
}
