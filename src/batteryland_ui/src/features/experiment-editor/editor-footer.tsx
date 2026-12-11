import { CheckCircle2, Loader2, TriangleAlert } from "lucide-react"
import { Link } from "react-router-dom"
import { Button } from "../../components/ui/button"
import { cn } from "../../lib/utils"
import { limitationTargets } from "../../lib/validation"
import type { EditorController } from "./use-experiment-editor"

/**
 * The validation summary and the two actions of the save-only flow. Limitation
 * lines jump to the matching key in the YAML editor.
 */
export function EditorFooter({
  editor,
  localErrors = 0,
}: {
  editor: EditorController
  /** Error-level diagnostics of the local rule check for the current YAML. */
  localErrors?: number
}) {
  const {
    validation,
    staleValidation,
    validationLimited,
    validationTitle,
    validationLines,
    validationDetail,
    validateBlocked,
    saveBlocked,
    busy,
    validate,
    save,
  } = editor
  const requestIsCurrent = validate.variables?.fingerprint === editor.fingerprint
  const validatingCurrent = requestIsCurrent && validate.isPending
  const failedCurrent = requestIsCurrent && validate.isError
  const status = validatingCurrent
    ? "校验中"
    : failedCurrent
      ? "校验失败"
      : validation !== null
        ? validation.valid
          ? "通过"
          : `有 ${Math.max(1, validationLines.length)} 处问题`
        : "已修改待校验"
  // The server result decides whether a draft can be saved; the local rule
  // check only advises.  Never show an unqualified green pass while that
  // check still marks errors in the current YAML.
  const localIssues = status === "通过" && localErrors > 0
  const validateReason =
    validateBlocked ??
    (save.isPending ? "草稿正在保存，请稍候" : validate.isPending ? "校验正在进行，请稍候" : undefined)
  const saveReason =
    saveBlocked === validationTitle
      ? undefined
      : (saveBlocked ??
        (save.isPending ? "草稿正在保存，请稍候" : validate.isPending ? "校验完成后可保存" : undefined))
  return (
    <footer
      data-testid="editor-actions"
      className="sticky bottom-0 z-20 -mx-4 -mb-4 mt-3 flex flex-col gap-3 rounded-b-lg border-t border-border bg-background/95 px-4 py-3 shadow-[0_-8px_24px_-18px_var(--border)] backdrop-blur sm:flex-row sm:items-center sm:justify-between"
    >
      <div
        className={cn(
          "flex min-w-0 items-start gap-2 text-sm",
          validationLimited || localIssues
            ? "text-warning"
            : validation
              ? "text-success"
              : "text-muted-foreground",
        )}
        role="status"
        aria-live="polite"
      >
        {status === "校验中" ? (
          <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin" aria-hidden="true" />
        ) : status === "通过" && !localIssues ? (
          <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        ) : (
          <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        )}
        <div className="flex min-w-0 flex-col gap-1">
          <span className="font-medium">校验状态：{status}</span>
          <span>
            {validatingCurrent
              ? "正在校验当前 YAML；完成后会更新结果。"
              : failedCurrent
                ? "本次校验未成功，请查看页面提示后重试。"
                : (validationTitle ??
                  (staleValidation
                    ? staleValidation.valid && staleValidation.execution_supported
                      ? "修改前的校验已通过"
                      : "修改前的校验未通过"
                    : validationDetail))}
          </span>
          {localIssues && (
            <span className="text-xs font-normal">本地检查发现 {localErrors} 处问题，保存前建议处理。</span>
          )}
          {!validatingCurrent &&
            !failedCurrent &&
            validationTitle &&
            validationLimited &&
            validationLines.length > 0 && (
              <ul className="flex flex-col gap-0.5 text-xs font-normal text-muted-foreground">
                {validationLines.map((line) => {
                  const target = limitationTargets([line.code])[0]
                  return (
                    <li key={`${line.code}:${line.text}`}>
                      {target ? (
                        <button
                          type="button"
                          className="text-left underline decoration-dotted underline-offset-2 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                          title="点击定位到相关设置"
                          onClick={() => editor.jumpToTarget(target)}
                        >
                          {line.text}
                        </button>
                      ) : (
                        <span>{line.text}</span>
                      )}
                      {line.componentAction && (
                        <>
                          {" "}
                          <Link to="/components" className="text-primary hover:underline">
                            前往组件库{line.componentAction}
                          </Link>
                        </>
                      )}
                      {line.scope && (
                        <>
                          {" "}
                          <button
                            type="button"
                            className="text-primary underline decoration-dotted underline-offset-2 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                            onClick={() => {
                              if (line.scope) editor.jumpToScope(line.scope)
                            }}
                          >
                            在配置中定位
                          </button>
                        </>
                      )}
                    </li>
                  )
                })}
              </ul>
            )}
          {!validatingCurrent &&
            !failedCurrent &&
            validationTitle &&
            (!validationLimited || validationLines.length === 0) && (
              <span className="text-xs text-muted-foreground">{validationDetail}</span>
            )}
          {!validationTitle && staleValidation && (
            <span className="text-xs text-muted-foreground">
              {validate.variables?.fingerprint === editor.fingerprint && validate.isPending
                ? "正在按当前配置重新校验…"
                : "当前配置尚未校验；上次结果仅供参考。"}
            </span>
          )}
        </div>
      </div>
      <div className="flex min-w-0 flex-col gap-2 sm:items-end">
        {(validateReason || saveReason) && (
          <ul
            aria-label="操作不可用原因"
            className="flex min-w-0 flex-col gap-0.5 text-xs text-muted-foreground sm:max-w-[28rem] sm:text-right"
          >
            {validateReason && <li>校验不可用：{validateReason}</li>}
            {saveReason && <li>保存不可用：{saveReason}</li>}
          </ul>
        )}
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            disabled={Boolean(validateBlocked) || busy}
            title={validateBlocked}
            onClick={editor.validateCurrent}
          >
            {validate.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
            校验配置
          </Button>
          <Button disabled={Boolean(saveBlocked) || busy} title={saveBlocked} onClick={() => save.mutate()}>
            {save.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
            保存草稿
          </Button>
        </div>
      </div>
    </footer>
  )
}
