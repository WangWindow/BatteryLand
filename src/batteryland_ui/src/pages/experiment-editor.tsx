import { PageHeader, PageShell } from "@/components/layout"
import { useFederatedExperimentHighlight } from "../app/shell"
import { ErrorNotice, Modal } from "../components/common"
import { Button } from "../components/ui/button"
import { useExperimentEditor } from "../features/experiment-editor/use-experiment-editor"
import { YamlWorkspace } from "../features/experiment-editor/yaml-workspace"

export default function ExperimentEditorPage() {
  const editor = useExperimentEditor()
  useFederatedExperimentHighlight(editor.federated)
  const { blocker } = editor
  const title = editor.federated
    ? editor.editId
      ? "编辑联邦实验"
      : "新建联邦实验"
    : editor.editId
      ? "编辑实验配置"
      : "新建实验"
  const back = editor.federated
    ? { to: "/federated/experiments", label: "返回联邦实验" }
    : { to: "/experiments", label: "返回实验列表" }
  return (
    <PageShell>
      <PageHeader back={back} title={title} />
      <ErrorNotice error={editor.queries.existingQuery.error} />
      {editor.editId && editor.queries.existingQuery.isError ? null : <YamlWorkspace editor={editor} />}

      {editor.pendingBinding && (
        <Modal
          title="替换数据划分绑定？"
          onClose={editor.cancelPendingBinding}
          footer={
            <>
              <Button variant="outline" onClick={editor.cancelPendingBinding}>
                保留当前绑定
              </Button>
              <Button variant="destructive" onClick={editor.confirmPendingBinding}>
                替换绑定
              </Button>
            </>
          }
        >
          <p>
            选择「{editor.pendingBinding.split.name} · v{editor.pendingBinding.split.version}
            」会移除现有 batteryland.federated_split，并写入 batteryland.split.id 与 version。 其他 YAML
            内容保持不变。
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
