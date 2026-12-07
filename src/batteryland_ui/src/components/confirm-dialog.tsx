import { Loader2 } from "lucide-react"
import { type ReactNode, useId, useState } from "react"
import { ErrorNotice, Modal } from "@/components/common"
import { Button } from "@/components/ui/button"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"

/**
 * Destructive confirmation dialog: title, consequence text, a pending-aware
 * cancel/confirm pair and an inline error surface. `requireText` adds the
 * optional "type the name to confirm" input; the confirm button stays disabled
 * until the typed value matches exactly.
 */
export function ConfirmDialog({
  title,
  description,
  confirmLabel,
  onConfirm,
  onClose,
  pending = false,
  error,
  cancelLabel = "取消",
  requireText,
}: {
  title: string
  description: ReactNode
  confirmLabel: string
  onConfirm: () => void
  onClose: () => void
  pending?: boolean
  error?: unknown
  cancelLabel?: string
  requireText?: { label: string; value: string; placeholder?: string }
}) {
  const inputId = useId()
  const [typed, setTyped] = useState("")
  const confirmed = !requireText || typed === requireText.value

  return (
    <Modal
      title={title}
      onClose={() => {
        if (!pending) onClose()
      }}
      footer={
        <>
          <Button variant="outline" disabled={pending} onClick={onClose}>
            {cancelLabel}
          </Button>
          <Button variant="destructive" disabled={pending || !confirmed} onClick={onConfirm}>
            {pending && <Loader2 className="animate-spin" aria-hidden="true" />}
            {confirmLabel}
          </Button>
        </>
      }
    >
      {description}
      {requireText && (
        <Field>
          <FieldLabel htmlFor={inputId}>{requireText.label}</FieldLabel>
          <Input
            id={inputId}
            autoComplete="off"
            placeholder={requireText.placeholder}
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
          />
        </Field>
      )}
      <ErrorNotice error={error} />
    </Modal>
  )
}
