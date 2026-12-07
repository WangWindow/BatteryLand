/** Trigger one browser download from a Blob, then release its object URL. */
export function downloadBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement("a")
  anchor.href = url
  anchor.download = name
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** Trigger one browser download from generated text. */
export function downloadText(name: string, text: string, type: string): void {
  downloadBlob(new Blob([text], { type }), name)
}
