import { useId } from "react"
import { Checkbox } from "../../components/ui/checkbox"
import { Field, FieldDescription, FieldLabel } from "../../components/ui/field"
import { Input } from "../../components/ui/input"
import { NativeSelect, NativeSelectOption } from "../../components/ui/native-select"
import { annotationInfo } from "./annotations"
import { JsonFieldEditor } from "./json-field"

/**
 * One structured parameter field: the catalog default as placeholder, a one
 * line annotation description, a select for Literal annotations, a datalist
 * with reference and dataset candidates, and an inline invalid state.
 */
export function FieldEditor({
  label,
  value,
  annotation,
  placeholder,
  hint,
  readOnly = false,
  invalid = false,
  datalist,
  onChange,
}: {
  label: string
  value: unknown
  annotation?: unknown
  placeholder?: string
  /** One line under the field; wins over the annotation description. */
  hint?: string
  readOnly?: boolean
  invalid?: boolean
  /** Candidate values offered by the browser for text input. */
  datalist?: string[]
  onChange: (value: unknown) => void
}) {
  const id = useId()
  const info = annotationInfo(annotation, value)
  const listId = datalist && datalist.length > 0 && info.kind === "text" ? `${id}-options` : undefined
  const description = hint ?? info.description
  return (
    <Field data-invalid={invalid || undefined}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      {info.kind === "boolean" ? (
        <Checkbox
          id={id}
          aria-label={label}
          checked={Boolean(value)}
          disabled={readOnly}
          aria-invalid={invalid || undefined}
          onChange={(event) => onChange(event.target.checked)}
        />
      ) : info.kind === "number" ? (
        <Input
          id={id}
          aria-label={label}
          type="number"
          placeholder={placeholder}
          disabled={readOnly}
          aria-invalid={invalid || undefined}
          value={value == null ? "" : String(value)}
          onChange={(event) => onChange(event.target.value === "" ? undefined : Number(event.target.value))}
        />
      ) : info.kind === "json" ? (
        <JsonFieldEditor ariaLabel={label} value={value} onChange={onChange} />
      ) : info.literals.length > 0 ? (
        <NativeSelect
          id={id}
          aria-label={label}
          disabled={readOnly}
          aria-invalid={invalid || undefined}
          value={value == null ? "" : String(value)}
          onChange={(event) => onChange(event.target.value === "" ? undefined : event.target.value)}
        >
          {value == null && <NativeSelectOption value="">未设置</NativeSelectOption>}
          {value != null && String(value) !== "" && !info.literals.includes(String(value)) && (
            <NativeSelectOption value={String(value)}>{String(value)}（当前值）</NativeSelectOption>
          )}
          {info.literals.map((literal) => (
            <NativeSelectOption key={literal} value={literal}>
              {literal}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      ) : (
        <>
          <Input
            id={id}
            aria-label={label}
            placeholder={placeholder}
            disabled={readOnly}
            aria-invalid={invalid || undefined}
            list={listId}
            value={value == null ? "" : String(value)}
            onChange={(event) => onChange(event.target.value)}
          />
          {listId && (
            <datalist id={listId}>
              {datalist?.map((item) => (
                <option key={item} value={item} />
              ))}
            </datalist>
          )}
        </>
      )}
      {invalid && (
        <FieldDescription className="text-destructive" role="alert">
          这个值当前不满足校验，请检查。
        </FieldDescription>
      )}
      {description && <FieldDescription>{description}</FieldDescription>}
    </Field>
  )
}
