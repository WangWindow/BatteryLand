import "monaco-editor/nls/lang/zh-cn"
import * as monaco from "monaco-editor"
import EditorWorker from "monaco-editor/editor/editor.worker?worker"
import CssWorker from "monaco-editor/language/css/css.worker?worker"
import HtmlWorker from "monaco-editor/language/html/html.worker?worker"
import JsonWorker from "monaco-editor/language/json/json.worker?worker"
import TsWorker from "monaco-editor/language/typescript/ts.worker?worker"

globalThis.MonacoEnvironment = {
  getWorker(_, label) {
    switch (label) {
      case "json":
        return new JsonWorker()
      case "javascript":
      case "typescript":
        return new TsWorker()
      case "css":
      case "scss":
      case "less":
        return new CssWorker()
      case "html":
      case "handlebars":
      case "razor":
        return new HtmlWorker()
      default:
        return new EditorWorker()
    }
  },
}

// A local document must never trigger a request to a remote schema URL.
monaco.json.jsonDefaults.setDiagnosticsOptions({ validate: true, allowComments: false, enableSchemaRequest: false })

export { monaco }

/** Monaco scopes standalone actions to this editor, including in split views. */
export function bindSave(editor: monaco.editor.IStandaloneCodeEditor, run: () => void) {
  return editor.addAction({
    id: "batteryland.save",
    label: "保存当前文档",
    keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS],
    keybindingContext: "editorTextFocus",
    run,
  })
}
