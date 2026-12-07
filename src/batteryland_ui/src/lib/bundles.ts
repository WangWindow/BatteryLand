import type { BundleManifest, BundleVerification } from "@/features/bundles/api"

export const kindLabels: Record<string, string> = {
  capability: "能力",
  pack: "扩展包",
}

export const originLabels: Record<string, string> = {
  registered: "已登记",
  on_disk: "磁盘",
}

export const activationLabels: Record<string, string> = {
  hot: "刷新页面即可",
  reload: "需要重启后端",
  build: "需要重新构建",
}

/** Map a verification result onto the shared StateTag vocabulary. */
export function verificationState(
  verification: BundleVerification,
): "verified" | "verification_warning" | "verification_failed" {
  if (verification.findings.some((finding) => finding.severity === "error")) {
    return "verification_failed"
  }
  if (verification.findings.length) return "verification_warning"
  return "verified"
}

export function verificationSummary(verification: BundleVerification): string {
  const errors = verification.findings.filter((finding) => finding.severity === "error").length
  if (errors) return `${errors} 个错误`
  const warnings = verification.findings.filter((finding) => finding.severity === "warning").length
  return warnings ? `${warnings} 个警告` : "通过"
}

/** Chinese permission summary; empty capabilities stay explicit rather than hidden. */
export function permissionRows(manifest: BundleManifest): Record<string, string> {
  const permissions = manifest.permissions
  return {
    数据根: permissions.data_roots.length ? "只读" : "不访问",
    网络: permissions.network.length ? permissions.network.join("、") : "不联网",
    GPU: permissions.gpu ? "需要" : "不需要",
    子进程: permissions.subprocess ? "允许" : "不允许",
    私有存储: `${permissions.storage_mb} MiB`,
    界面插槽: permissions.ui_slots.length ? permissions.ui_slots.join("、") : "无",
  }
}

export function manifestRows(manifest: BundleManifest): Record<string, string> {
  return {
    "宿主 API": manifest.host.api,
    Python: manifest.host.python,
    界面协议: manifest.host.ui ?? "不适用",
    生效方式: activationLabels[manifest.activation] ?? manifest.activation,
    校验清单: manifest.checksums ?? "未提供",
    签名: manifest.signature ?? "未提供",
  }
}
