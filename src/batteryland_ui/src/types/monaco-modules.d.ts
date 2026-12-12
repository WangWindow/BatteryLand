/**
 * Monaco's ESM package exposes editor contributions and the JSON tokenizer as
 * plain JavaScript modules without declaration files.  Those imports exist
 * only for their registration side effects.
 */
declare module "monaco-editor/editor/contrib/*"
declare module "monaco-editor/languages/features/json/tokenization.js" {
  export function createTokenizationSupport(
    supportComments: boolean,
  ): import("monaco-editor/editor/editor.api").languages.TokensProvider
}

interface Window {
  /** Dev-only handle used by browser automation to set a whole document. */
  __batterylandMonaco?: typeof import("monaco-editor/editor/editor.api")
}
