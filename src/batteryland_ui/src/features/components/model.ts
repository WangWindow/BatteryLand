const order = [
  "task",
  "model",
  "datafactory",
  "optimizers",
  "schedulers",
  "loss",
  "metric",
  "hook",
  "validate",
  "runtime",
  "others",
]

const originLabels: Record<string, string> = {
  provider: "DeepPlatform",
  uploaded: "已上传",
  builtin: "内置",
}

export function orderScopes(scopes: string[]): string[] {
  return [...scopes].sort((a, b) => {
    const ai = order.indexOf(a)
    const bi = order.indexOf(b)
    return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi) || a.localeCompare(b)
  })
}

export function originLabel(origin: string): string {
  return originLabels[origin] ?? origin
}
