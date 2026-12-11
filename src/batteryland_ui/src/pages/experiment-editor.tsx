import { Upload } from "lucide-react"
import { useRef, useState } from "react"
import { PageHeader, PageShell, Panel } from "@/components/layout"
import { CheckpointPicker } from "../components/checkpoint-picker"
import { ErrorNotice, Loading, Modal } from "../components/common"
import { Alert, AlertDescription } from "../components/ui/alert"
import { Button } from "../components/ui/button"
import { EditorFooter } from "../features/experiment-editor/editor-footer"
import { useExperimentEditor } from "../features/experiment-editor/use-experiment-editor"
import { YamlWorkspace } from "../features/experiment-editor/yaml-workspace"
import { taskLabel } from "../lib/task-support"

export default function ExperimentEditorPage() {
  const editor = useExperimentEditor()
  const { blocker } = editor
  const fileRef = useRef<HTMLInputElement>(null)
  const [cursorPosition, setCursorPosition] = useState(0)

  return (
    <PageShell>
      <PageHeader
        back={{ to: "/experiments", label: "返回实验列表" }}
        title={editor.editId ? "编辑实验配置" : "新建实验"}
        description="实验名称、数据划分、源模型和训练参数都写在 YAML 中；校验通过后保存为草稿。"
      />
      <ErrorNotice error={editor.queries.existingQuery.error} />
      {editor.editId && editor.queries.existingQuery.isPending ? (
        <Loading />
      ) : editor.editId && editor.queries.existingQuery.isError ? null : (
        <div className="flex flex-col gap-6">
          <Panel
            title="实验配置 YAML"
            className="bg-muted/20"
            bodyClassName="flex flex-col gap-4"
            actions={
              <div className="flex items-center gap-2">
                <input
                  ref={fileRef}
                  className="sr-only"
                  type="file"
                  accept=".yaml,.yml"
                  aria-label="导入 YAML 配置"
                  onChange={(event) => {
                    const file = event.target.files?.[0]
                    if (file) void editor.chooseImport(file)
                    event.target.value = ""
                  }}
                />
                <Button variant="outline" onClick={() => fileRef.current?.click()}>
                  <Upload aria-hidden="true" />
                  导入 YAML
                </Button>
              </div>
            }
          >
            {editor.queries.componentsQuery.error && (
              <Alert>
                <AlertDescription className="flex flex-col gap-2">
                  <span>组件目录暂不可用；当前 YAML 仍可查看和编辑。</span>
                  <Button
                    variant="outline"
                    size="sm"
                    className="self-start"
                    onClick={() => editor.queries.componentsQuery.refetch()}
                  >
                    重试
                  </Button>
                </AlertDescription>
              </Alert>
            )}
            {editor.importPreview && (
              <Alert>
                <AlertDescription>
                  <div className="font-medium">导入 {editor.importPreview.name}？</div>
                  {editor.importPreview.includesMetadata ? (
                    <p className="mt-1 text-xs">
                      将使用文件中的 BatteryLand 信息：名称「{editor.importPreview.metadata.name || "未填写"}
                      」
                      {editor.importPreview.metadata.split
                        ? ` · 数据划分 ${editor.importPreview.metadata.split.id} v${editor.importPreview.metadata.split.version}`
                        : editor.importPreview.metadata.federatedSplit
                          ? ` · 联邦划分 ${editor.importPreview.metadata.federatedSplit}`
                          : " · 尚未设置数据划分"}
                      {editor.importPreview.metadata.checkpoint
                        ? ` · 源模型 ${editor.importPreview.metadata.checkpoint}`
                        : ""}
                    </p>
                  ) : (
                    <p className="mt-1 text-xs">
                      此文件没有 batteryland 信息；导入时会保留当前 YAML 中的名称、数据划分和源模型引用。
                      如果当前也没有这些信息，请在 YAML 或右侧候选中补齐。
                    </p>
                  )}
                  {editor.importPreview.taskType && (
                    <p className="mt-1 text-xs">文件中的任务类型：{editor.importPreview.taskType}</p>
                  )}
                  <span className="mt-2 flex flex-wrap gap-2">
                    <Button size="sm" onClick={editor.applyImport}>
                      应用
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => editor.setImportPreview(null)}>
                      取消
                    </Button>
                  </span>
                </AlertDescription>
              </Alert>
            )}
            <ErrorNotice error={editor.importError} />

            {editor.yamlError && (
              <Alert variant="destructive" role="alert">
                <AlertDescription className="flex flex-col gap-1">
                  <span className="break-all">YAML 解析失败：{editor.yamlError.message}</span>
                  <span className="text-xs opacity-80">
                    请在下方 YAML 编辑器修正缩进或语法；修正后检查会自动恢复。
                  </span>
                </AlertDescription>
              </Alert>
            )}

            <YamlWorkspace
              editor={editor}
              cursorPosition={cursorPosition}
              onCursorChange={setCursorPosition}
            />
          </Panel>

          <EditorFooter editor={editor} />
          <ErrorNotice error={editor.validate.error ?? editor.save.error} />
        </div>
      )}
      {editor.pickerOpen && (
        <CheckpointPicker
          selectedId={editor.checkpointId}
          onSelect={editor.selectCheckpoint}
          onClose={() => editor.setPickerOpen(false)}
        />
      )}
      {editor.pendingTaskTemplate && (
        <Modal
          title="生成任务 YAML 模板？"
          onClose={() => editor.setPendingTaskTemplate(null)}
          footer={
            <>
              <Button variant="outline" onClick={() => editor.setPendingTaskTemplate(null)}>
                继续编辑
              </Button>
              <Button onClick={editor.applyPendingTaskTemplate}>生成模板</Button>
            </>
          }
        >
          <p>
            当前 YAML 有未保存修改。切换为「{taskLabel(editor.pendingTaskTemplate)}
            」模板会重建任务专用组件和任务参数； 实验名称、数据划分、设备、模型及其他通用配置值会保留，但 YAML
            会重新排版，原有注释可能丢失。
          </p>
        </Modal>
      )}
      {editor.guardOpen && blocker.state === "blocked" && (
        <Modal
          title="离开实验编辑？"
          onClose={() => {
            editor.setGuardOpen(false)
            blocker.reset()
          }}
          footer={
            <>
              <Button
                variant="outline"
                onClick={() => {
                  editor.setGuardOpen(false)
                  blocker.reset()
                }}
              >
                继续编辑
              </Button>
              <Button
                variant="destructive"
                onClick={() => {
                  editor.allowLeave.current = true
                  editor.setGuardOpen(false)
                  blocker.proceed()
                }}
              >
                放弃修改并离开
              </Button>
            </>
          }
        >
          <p>当前配置还没有保存。离开这一页后，未保存的 YAML 修改会丢失；先保存草稿可以保留它们。</p>
        </Modal>
      )}
    </PageShell>
  )
}
