import { useEffect, useRef } from "react"

const checkboxClass =
  "size-4 shrink-0 cursor-pointer rounded-sm border border-input accent-primary outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50"

/** Native checkbox that can render the third (indeterminate) state. */
export function IndeterminateCheckbox({
  id,
  label,
  checked,
  indeterminate = false,
  disabled,
  onChange,
}: {
  id?: string
  label: string
  checked: boolean
  indeterminate?: boolean
  disabled?: boolean
  onChange: (checked: boolean) => void
}) {
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate
  }, [indeterminate])
  return (
    <input
      ref={ref}
      id={id}
      type="checkbox"
      aria-label={label}
      checked={checked}
      disabled={disabled}
      onChange={(event) => onChange(event.target.checked)}
      className={checkboxClass}
    />
  )
}
