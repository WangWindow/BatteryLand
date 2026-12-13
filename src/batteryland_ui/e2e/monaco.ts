import { expect, type Locator, type Page } from "@playwright/test"

/** Monaco surfaces under test: the experiment YAML editor and code viewers. */
export function yamlEditor(page: Page): Locator {
  return page.getByRole("textbox", { name: "YAML 配置编辑器" })
}

export function editorLines(page: Page): Locator {
  return page.locator(".code-editor .monaco-editor .view-lines .view-line")
}

export function editorContent(page: Page): Locator {
  return page.locator(".code-editor .monaco-editor .view-lines").first()
}

/** Monaco's line DOM has no newlines; assert one rendered line at a time. */
export async function expectEditorText(page: Page, text: string): Promise<void> {
  await expect(editorContent(page)).toContainText(text)
}

async function waitForEditableEditor(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const api = window.__batterylandMonaco
    return Boolean(
      api?.editor.getEditors().some((editor) => !editor.getOption(api.editor.EditorOption.readOnly)),
    )
  })
}

/**
 * Replaces the whole document through the editor model.  Typing the same block
 * with keystrokes would trigger Monaco's YAML auto-indent line by line; the
 * interesting editing behaviour is still exercised with real keys below.
 */
export async function setYaml(page: Page, text: string): Promise<void> {
  await waitForEditableEditor(page)
  await page.evaluate((value) => {
    const api = window.__batterylandMonaco
    if (!api) throw new Error("Monaco is not loaded")
    const editor = api.editor
      .getEditors()
      .find((candidate) => !candidate.getOption(api.editor.EditorOption.readOnly))
    if (!editor) throw new Error("No editable Monaco editor is mounted")
    editor.setValue(value)
    editor.focus()
  }, text)
}

export function suggestions(page: Page): Locator {
  return page.locator(".suggest-widget.visible")
}

export function suggestionRows(page: Page): Locator {
  return suggestions(page).locator(".monaco-list-row")
}

export function candidatesPanel(page: Page): Locator {
  return page.getByRole("complementary", { name: "此处可填" })
}

export async function editorValue(page: Page): Promise<string> {
  return page.evaluate(() => {
    const api = window.__batterylandMonaco
    const editor = api?.editor
      .getEditors()
      .find((candidate) => !candidate.getOption(api.editor.EditorOption.readOnly))
    return editor?.getValue() ?? ""
  })
}

export async function pickSuggestion(page: Page, text: string | RegExp): Promise<void> {
  const row = suggestionRows(page).filter({ hasText: text }).first()
  await expect(row).toBeVisible()
  await row.click()
}

/** Opens the code-action menu at the current cursor and clicks one action. */
export async function applyCodeAction(page: Page, text: string | RegExp): Promise<void> {
  await page.keyboard.press("Control+.")
  const action = page.locator(".action-widget .monaco-list-row.action").filter({ hasText: text }).first()
  await expect(action).toBeVisible()
  await action.click()
}

/** Moves the pointer onto a rendered line in steps so Monaco starts its hover. */
export async function hoverLine(page: Page, line: Locator, offset = 18): Promise<void> {
  await line.scrollIntoViewIfNeeded()
  const box = await line.boundingBox()
  if (!box) throw new Error("line is not laid out")
  await page.mouse.move(0, 0)
  await page.mouse.move(box.x + 2, box.y + box.height / 2)
  await page.mouse.move(box.x + offset, box.y + box.height / 2, { steps: 5 })
}

export async function hoverRange(page: Page, target: Locator): Promise<void> {
  await target.scrollIntoViewIfNeeded()
  const box = await target.boundingBox()
  if (!box) throw new Error("range is not laid out")
  await page.mouse.move(0, 0)
  await page.mouse.move(box.x + 2, box.y + box.height / 2)
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 5 })
}

export async function expectHoverText(page: Page, text: string | RegExp): Promise<void> {
  await expect(page.locator(".monaco-hover").filter({ hasText: text }).first()).toBeVisible()
}
