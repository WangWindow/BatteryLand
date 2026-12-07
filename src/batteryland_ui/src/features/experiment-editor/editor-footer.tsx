import { CheckCircle2, Loader2, TriangleAlert } from "lucide-react"
import { Link } from "react-router-dom"
import { Button } from "../../components/ui/button"
import { cn } from "../../lib/utils"
import { limitationLines, limitationTargets } from "../../lib/validation"
import type { EditorController } from "./use-experiment-editor"

/**
 * The validation summary and the two actions of the save-only flow.  Limitation
 * lines jump to the matching control in the unified outline.
 */
export function EditorFooter({ editor }: { editor: EditorController }) {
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
    fingerprint,
  } = editor
  return (
    <footer className="flex flex-col gap-3 border-t border-border pt-4 sm:flex-row sm:items-center sm:justify-between">
      <div
        className={cn(
          "flex min-w-0 items-start flex-wrap gap-2 text-sm",
          validationLimited ? "text-warning" : validation ? "text-success" : "text-muted-foreground",
        )}
        role="status"
        aria-live="polite"
      >
        {validation
          ? validationLimited && <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          : staleValidation &&
            (limitationLines(staleValidation).length > 0 || !staleValidation.valid ? (
              <TriangleAlert className="mt-0.5 size-4 shrink-0 opacity-60" aria-hidden="true" />
            ) : (
              <CheckCircle2 className="mt-0.5 size-4 shrink-0 opacity-60" aria-hidden="true" />
            ))}
        <div className="flex min-w-0 flex-col gap-1">
          <span className={cn((validation || staleValidation) && "font-medium")}>
            {validationTitle ??
              (staleValidation
                ? staleValidation.valid && staleValidation.execution_supported
                  ? "修改前的校验已通过"
                  : "修改前的校验未通过"
                : validationDetail)}
          </span>
          {validationTitle && validationLimited && validationLines.length > 0 && (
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
          {validationTitle && (!validationLimited || validationLines.length === 0) && (
            <span className="text-xs text-muted-foreground">{validationDetail}</span>
          )}
          {!validationTitle && staleValidation && (
            <span className="text-xs text-muted-foreground">
              {validate.isPending ? "正在按当前配置重新校验…" : "校验完成后会更新这条结果。"}
            </span>
          )}
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          disabled={Boolean(validateBlocked) || busy}
          title={validateBlocked}
          onClick={() =>
            validate.mutate({
              configText: editor.configText,
              splitId: editor.splitId,
              version: editor.selectedSplit?.version ?? 0,
              federatedSplitId: editor.federated ? editor.federatedSplitId : null,
              checkpointId: editor.checkpointId || null,
              fingerprint,
            })
          }
        >
          {validate.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
          校验配置
        </Button>
        <Button disabled={Boolean(saveBlocked) || busy} title={saveBlocked} onClick={() => save.mutate()}>
          {save.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
          保存草稿
        </Button>
      </div>
    </footer>
  )
}
