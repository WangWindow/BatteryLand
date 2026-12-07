import { ArrowLeft, FileCode2, LayoutList, TriangleAlert, Upload } from "lucide-react"
import { useRef } from "react"
import { useNavigate } from "react-router-dom"
import type { TrainingTask } from "../api/types"
import { CheckpointPicker } from "../components/checkpoint-picker"
import { ErrorNotice, Loading, Modal, PageHeader } from "../components/common"
import { Alert, AlertDescription } from "../components/ui/alert"
import { Button } from "../components/ui/button"
import { DataSection, NameSection, TaskSection } from "../features/experiment-editor/bindings"
import { ConfigOutline } from "../features/experiment-editor/config-outline"
import { EditorFooter } from "../features/experiment-editor/editor-footer"
import { useExperimentEditor } from "../features/experiment-editor/use-experiment-editor"
import { YamlPane } from "../features/experiment-editor/yaml-pane"
import { type TaskOption, taskShape } from "../lib/task-support"

function switchDescription(type: string, tasks?: TrainingTask[]): string {
  if (taskShape(type, tasks) === "evaluate") {
    return "会保留名称、数据集、种子、设备、模型与数据工厂参数；评估不使用的优化器、调度、损失和早停会被移除。"
  }
  return "会保留名称、数据集、种子、设备、模型与数据工厂参数；任务类型与任务级参数会重置。"
}

/**
 * 新建/编辑实验：整页只有一张配置卡。结构化视图里基本信息、任务、数据与全部
 * YAML 组件分类共用一个配置大纲；YAML 视图把参数替换为带提示和检查的代码编辑器。
 */
export default function ExperimentEditorPage() {
  const editor = useExperimentEditor()
  const navigate = useNavigate()
  const fileRef = useRef<HTMLInputElement>(null)
  const { blocker } = editor
  const yamlView = editor.showYaml || Boolean(editor.yamlError)
  const structuredView = !yamlView

  return (
    <div className="ui-root">
      <PageHeader
        title={editor.editId ? "编辑实验配置" : "新建实验"}
        description={
          editor.editId
            ? "修改后重新校验，再保存或提交。"
            : "名称、任务、数据与全部参数在同一张配置卡里完成；保存后在实验详情页提交训练。"
        }
        actions={
          <Button variant="outline" onClick={() => navigate(-1)}>
            <ArrowLeft aria-hidden="true" />
            返回
          </Button>
        }
      />
      <ErrorNotice error={editor.queries.existingQuery.error} />
      {editor.editId && editor.queries.existingQuery.isPending ? (
        <Loading />
      ) : editor.editId && editor.queries.existingQuery.isError ? null : (
        <div className="flex flex-col gap-6">
          <section
            aria-label="实验配置"
            className="flex flex-col gap-4 rounded-lg border border-border bg-muted/20 p-4"
          >
            <div className="flex flex-wrap items-center gap-3">
              <h2 className="text-base font-semibold">实验配置</h2>
              <div className="ml-auto flex flex-wrap items-center gap-2">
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
                <fieldset
                  aria-label="配置视图"
                  className="m-0 flex overflow-hidden rounded-lg border border-border p-0"
                >
                  <Button
                    type="button"
                    size="sm"
                    variant={structuredView ? "secondary" : "ghost"}
                    aria-pressed={structuredView}
                    disabled={Boolean(editor.yamlError)}
                    title={editor.yamlError ? "请先在 YAML 视图修复语法错误" : undefined}
                    onClick={() => editor.setShowYaml(false)}
                  >
                    <LayoutList aria-hidden="true" />
                    结构化
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={yamlView ? "secondary" : "ghost"}
                    aria-pressed={yamlView}
                    onClick={() => editor.setShowYaml(true)}
                  >
                    <FileCode2 aria-hidden="true" />
                    {editor.yamlError && structuredView ? "修复 YAML" : "YAML"}
                  </Button>
                </fieldset>
              </div>
            </div>

            {editor.queries.componentsQuery.error && (
              <Alert>
                <AlertDescription className="flex flex-col gap-2">
                  <span>组件目录暂不可用；当前配置仍可查看和编辑。</span>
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
                  导入 {editor.importPreview.name}？将替换当前配置并保留 YAML 原文。
                  {editor.importPreview.taskType && `任务类型设为 ${editor.importPreview.taskType}。`}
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
                <TriangleAlert aria-hidden="true" />
                <AlertDescription className="flex flex-col gap-1">
                  <span className="break-all">YAML 解析失败：{editor.yamlError.message}</span>
                  <span className="text-xs opacity-80">
                    {editor.showYaml
                      ? "请在下方编辑器修正缩进或语法；修正后自动恢复。"
                      : "已切换到 YAML 视图，修正后结构化编辑自动恢复。"}
                  </span>
                </AlertDescription>
              </Alert>
            )}

            {yamlView ? (
              <div className="flex flex-col gap-4">
                <p className="text-xs text-muted-foreground">
                  实验名称、任务与数据集/源模型绑定保存在实验记录里，不包含在 YAML
                  文本中；下面的编辑器负责其余全部参数。
                </p>
                <div className="grid gap-6 xl:grid-cols-3">
                  <NameSection editor={editor} />
                  <TaskSection editor={editor} />
                  <DataSection editor={editor} />
                </div>
                <YamlPane
                  value={editor.configText}
                  onChange={editor.updateConfig}
                  components={editor.components}
                  tasks={editor.tasks}
                  datasetNames={editor.datasetNames}
                  height="min(65vh, 680px)"
                  minHeight="470px"
                  ariaLabel="YAML 配置编辑器"
                />
              </div>
            ) : (
              <ConfigOutline
                text={editor.configText}
                components={editor.components}
                devices={editor.devices}
                devicesLoading={editor.queries.resourcesQuery.isPending}
                devicesError={editor.queries.resourcesQuery.error}
                onRefreshDevices={() => editor.queries.resourcesQuery.refetch()}
                datasetNames={editor.datasetNames}
                sections={{
                  meta: <NameSection editor={editor} />,
                  task: <TaskSection editor={editor} />,
                  data: <DataSection editor={editor} />,
                }}
                revealRequest={editor.revealRequest}
                onChange={editor.updateConfig}
              />
            )}
          </section>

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
      {editor.pendingTask && (
        <Modal
          title="切换任务类型"
          onClose={() => editor.setPendingTask(null)}
          footer={
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="outline" onClick={() => editor.setPendingTask(null)}>
                取消
              </Button>
              <Button
                variant="destructive"
                onClick={() => editor.applyTaskType(editor.pendingTask as TaskOption)}
              >
                切换为{(editor.pendingTask as TaskOption).label}
              </Button>
            </div>
          }
        >
          <p>当前配置有尚未保存的修改。{switchDescription(editor.pendingTask.type, editor.tasks)}</p>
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
            <div className="flex flex-wrap justify-end gap-2">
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
            </div>
          }
        >
          <p>当前配置还没有保存。离开这一页后，未保存的修改会丢失；先保存草稿可以保留它们。</p>
        </Modal>
      )}
    </div>
  )
}
