export type Device = "cpu" | "auto" | `cuda:${number}`

export interface Gpu {
  index: number
  physical: number
  name: string
  freeMiB: number
  totalMiB: number
  utilization: number | null
}

export interface Devices {
  accelerator: "cuda"
  gpus: Gpu[]
  issue: string | null
  driver?: string
  driverCuda?: string
}

export function driverSummary(devices: Devices) {
  return [
    devices.driver && `驱动 ${devices.driver}`,
    devices.driverCuda && `驱动报告的 CUDA 版本 ${devices.driverCuda}`,
  ]
    .filter(Boolean)
    .join(" · ")
}

export function deviceName(value: Device) {
  if (value === "auto") return "自动选择 GPU"
  return value === "cpu" ? "CPU" : `CUDA ${value.slice(5)}`
}

export function deviceWarning(device?: Device, status?: Devices) {
  if (!device || device === "cpu" || !status) return
  if (!status.gpus.length) return status.issue ?? "训练需要可用的 NVIDIA 显卡，请检查驱动和可见设备。"
  if (device !== "auto" && !status.gpus.some((g) => `cuda:${g.index}` === device))
    return `未发现 ${deviceName(device)}，请选择当前可见的显卡或使用 auto。`
}

export function gpuName(gpu: Gpu) {
  const index = gpu.physical === gpu.index ? "" : `（物理卡 ${gpu.physical}）`
  return `CUDA ${gpu.index}${index} · ${gpu.name}`
}
