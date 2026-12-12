import * as monaco from "monaco-editor/editor/editor.api"
import EditorWorker from "monaco-editor/editor/editor.worker?worker"
import "monaco-editor/editor/browser/coreCommands.js"
import "monaco-editor/editor/contrib/bracketMatching/browser/bracketMatching.js"
import "monaco-editor/editor/contrib/clipboard/browser/clipboard.js"
import "monaco-editor/editor/contrib/codeAction/browser/codeActionContributions.js"
import "monaco-editor/editor/contrib/comment/browser/comment.js"
import "monaco-editor/editor/contrib/contextmenu/browser/contextmenu.js"
import "monaco-editor/editor/contrib/cursorUndo/browser/cursorUndo.js"
import "monaco-editor/editor/contrib/dnd/browser/dnd.js"
import "monaco-editor/editor/contrib/find/browser/findController.js"
import "monaco-editor/editor/contrib/folding/browser/folding.js"
import "monaco-editor/editor/contrib/gotoError/browser/gotoError.js"
import "monaco-editor/editor/contrib/hover/browser/hoverContribution.js"
import "monaco-editor/editor/contrib/indentation/browser/indentation.js"
import "monaco-editor/editor/contrib/insertFinalNewLine/browser/insertFinalNewLine.js"
import "monaco-editor/editor/contrib/lineSelection/browser/lineSelection.js"
import "monaco-editor/editor/contrib/linesOperations/browser/linesOperations.js"
import "monaco-editor/editor/contrib/readOnlyMessage/browser/contribution.js"
import "monaco-editor/editor/contrib/smartSelect/browser/smartSelect.js"
import "monaco-editor/editor/contrib/suggest/browser/suggestController.js"
import "monaco-editor/editor/contrib/toggleTabFocusMode/browser/toggleTabFocusMode.js"
import "monaco-editor/editor/contrib/tokenization/browser/tokenization.js"
import "monaco-editor/editor/contrib/wordHighlighter/browser/wordHighlighter.js"
import "monaco-editor/editor/contrib/wordOperations/browser/wordOperations.js"
import "monaco-editor/editor/contrib/wordPartOperations/browser/wordPartOperations.js"
import "monaco-editor/languages/definitions/python/register.js"
import "monaco-editor/languages/definitions/yaml/register.js"
import { createTokenizationSupport } from "monaco-editor/languages/features/json/tokenization.js"
import { MONACO_THEME_DARK, MONACO_THEME_LIGHT } from "./config"
import "./monaco.css"

/** The editor worker is served from our own build, never from a CDN. */
globalThis.MonacoEnvironment = {
  getWorker: () => new EditorWorker(),
}

export type Monaco = typeof monaco

function registerJson(): void {
  monaco.languages.register({
    id: "json",
    extensions: [".json"],
    aliases: ["JSON", "json"],
    mimetypes: ["application/json"],
  })
  // Tokenization only: the JSON language service (and its worker) is not used.
  monaco.languages.setTokensProvider("json", createTokenizationSupport(true))
  monaco.languages.setLanguageConfiguration("json", {
    comments: { lineComment: "//", blockComment: ["/*", "*/"] },
    brackets: [
      ["{", "}"],
      ["[", "]"],
    ],
    autoClosingPairs: [
      { open: "{", close: "}" },
      { open: "[", close: "]" },
      { open: '"', close: '"' },
    ],
    surroundingPairs: [
      { open: "{", close: "}" },
      { open: "[", close: "]" },
      { open: '"', close: '"' },
    ],
    indentationRules: {
      increaseIndentPattern: /^.*\{[^}"']*$/,
      decreaseIndentPattern: /^\s*\}/,
    },
  })
}

function defineThemes(): void {
  monaco.editor.defineTheme(MONACO_THEME_LIGHT, {
    base: "vs",
    inherit: true,
    rules: [],
    colors: {
      "editor.background": "#ffffff",
      "editor.foreground": "#1f2328",
      "editorGutter.background": "#ffffff",
      "editorLineNumber.foreground": "#8c959f",
      "editorLineNumber.activeForeground": "#1f2328",
      "editor.lineHighlightBackground": "#f6f8fa",
      "editor.lineHighlightBorder": "#00000000",
      "editor.selectionBackground": "#0969da33",
      "editor.inactiveSelectionBackground": "#0969da1f",
      "editor.selectionHighlightBackground": "#0969da1f",
      "editorCursor.foreground": "#1f2328",
      "editorIndentGuide.background1": "#eaeef2",
      "editorIndentGuide.activeBackground1": "#d1d9e0",
      "editorWidget.background": "#ffffff",
      "editorWidget.foreground": "#1f2328",
      "editorWidget.border": "#d1d9e0",
      "editorSuggestWidget.background": "#ffffff",
      "editorSuggestWidget.border": "#d1d9e0",
      "editorSuggestWidget.foreground": "#1f2328",
      "editorSuggestWidget.selectedBackground": "#eef2f6",
      "editorSuggestWidget.selectedForeground": "#1f2328",
      "editorSuggestWidget.selectedIconForeground": "#0969da",
      "editorSuggestWidget.focusHighlightForeground": "#0969da",
      "editorSuggestWidget.highlightForeground": "#0969da",
      "editorHoverWidget.background": "#ffffff",
      "editorHoverWidget.foreground": "#1f2328",
      "editorHoverWidget.border": "#d1d9e0",
      "editorError.foreground": "#cf222e",
      "editorWarning.foreground": "#9a6700",
      "editorInfo.foreground": "#0969da",
      "editorLink.activeForeground": "#0969da",
      "editorBracketMatch.background": "#0969da1f",
      "editorBracketMatch.border": "#0969da66",
      editorFindMatchBackground: "#ffdf5d66",
      editorFindMatchBorder: "#9a670066",
      "editor.findMatchHighlightBackground": "#ffdf5d40",
      focusBorder: "#0969da",
      "menu.background": "#ffffff",
      "menu.foreground": "#1f2328",
      "menu.border": "#d1d9e0",
      "menu.selectionBackground": "#eef2f6",
      "menu.selectionForeground": "#1f2328",
      "scrollbar.shadow": "#00000000",
      "scrollbarSlider.background": "#59636e33",
      "scrollbarSlider.hoverBackground": "#59636e55",
      "scrollbarSlider.activeBackground": "#59636e77",
    },
  })

  monaco.editor.defineTheme(MONACO_THEME_DARK, {
    base: "vs-dark",
    inherit: true,
    rules: [],
    colors: {
      "editor.background": "#0d1117",
      "editor.foreground": "#f0f6fc",
      "editorGutter.background": "#0d1117",
      "editorLineNumber.foreground": "#6e7681",
      "editorLineNumber.activeForeground": "#f0f6fc",
      "editor.lineHighlightBackground": "#161b22",
      "editor.lineHighlightBorder": "#00000000",
      "editor.selectionBackground": "#1f6feb59",
      "editor.inactiveSelectionBackground": "#1f6feb30",
      "editor.selectionHighlightBackground": "#1f6feb30",
      "editorCursor.foreground": "#f0f6fc",
      "editorIndentGuide.background1": "#21262d",
      "editorIndentGuide.activeBackground1": "#3d444d",
      "editorWidget.background": "#151b23",
      "editorWidget.foreground": "#f0f6fc",
      "editorWidget.border": "#3d444d",
      "editorSuggestWidget.background": "#151b23",
      "editorSuggestWidget.border": "#3d444d",
      "editorSuggestWidget.foreground": "#f0f6fc",
      "editorSuggestWidget.selectedBackground": "#212830",
      "editorSuggestWidget.selectedForeground": "#f0f6fc",
      "editorSuggestWidget.selectedIconForeground": "#4493f8",
      "editorSuggestWidget.focusHighlightForeground": "#4493f8",
      "editorSuggestWidget.highlightForeground": "#4493f8",
      "editorHoverWidget.background": "#151b23",
      "editorHoverWidget.foreground": "#f0f6fc",
      "editorHoverWidget.border": "#3d444d",
      "editorError.foreground": "#f85149",
      "editorWarning.foreground": "#d29922",
      "editorInfo.foreground": "#4493f8",
      "editorLink.activeForeground": "#4493f8",
      "editorBracketMatch.background": "#1f6feb30",
      "editorBracketMatch.border": "#1f6feb80",
      editorFindMatchBackground: "#9e6a0366",
      editorFindMatchBorder: "#d2992266",
      "editor.findMatchHighlightBackground": "#9e6a0340",
      focusBorder: "#1f6feb",
      "menu.background": "#151b23",
      "menu.foreground": "#f0f6fc",
      "menu.border": "#3d444d",
      "menu.selectionBackground": "#212830",
      "menu.selectionForeground": "#f0f6fc",
      "scrollbar.shadow": "#00000000",
      "scrollbarSlider.background": "#6e768166",
      "scrollbarSlider.hoverBackground": "#6e768188",
      "scrollbarSlider.activeBackground": "#6e7681aa",
    },
  })
}

registerJson()
defineThemes()

if (import.meta.env.DEV) {
  // Whole-document setup for browser automation; production bundles drop this.
  window.__batterylandMonaco = monaco
}

/** Dynamic entry point: importing this module creates the lazy Monaco chunk. */
export function loadMonaco(): Promise<Monaco> {
  return Promise.resolve(monaco)
}
