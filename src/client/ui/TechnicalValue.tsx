/** 为复核文件和定位日志保留原值，常规视图不展开长标识。 */
export function TechnicalValue({ value, label = "查看校验值" }: { value: string; label?: string }) {
  return (
    <details className="technical-value">
      <summary className="link">{label}</summary>
      <code>{value}</code>
    </details>
  )
}
