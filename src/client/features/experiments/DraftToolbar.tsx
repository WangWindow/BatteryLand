import { Alert, App, Button, Dropdown, Typography } from "antd"
import { Archive, ArchiveRestore, ArrowLeft, Copy, Download, Ellipsis, History, Play, Save, Trash2 } from "lucide-react"
import { useState } from "react"
import { isTransfer } from "../../../contracts/compute/transfer"
import type { Experiment, Partition } from "../../../contracts/http/experiments"
import { isEvaluation, missingInputs } from "../../../contracts/http/experiments"
import { AsyncView } from "../../ui/AsyncView"
import { feature } from "../../ui/feature"
import type { useDraft } from "./useDraft"

const RevisionHistory = feature(() => import("./RevisionHistory"))

interface Props {
  draft: ReturnType<typeof useDraft>
  list: Experiment[]
  part?: Partition
  blocked: boolean
  dark: boolean
  backLabel?: string
}

export function DraftToolbar({ draft, list, part, blocked, dark, backLabel = "返回实验列表" }: Props) {
  const [history, setHistory] = useState(false)
  const { modal } = App.useApp()
  const { item, saved, dirty, busy, canSave, archived, config, problems, saveDraft, converted, old, switchTo } = draft
  if (!item) return null
  const transfer = isTransfer(config)
  const inference = isEvaluation(config)
  const missing = saved && !dirty && missingInputs(saved)
  const restore = () => {
    const latest = list.find((e) => e.id === saved?.id)
    if (latest) switchTo({ name: latest.name, yaml: latest.yaml, saved: latest })
  }

  return (
    <>
      <div className="experiment-row draft-heading">
        <Button
          type="text"
          icon={<ArrowLeft size={16} />}
          aria-label={backLabel}
          title={backLabel}
          onClick={() => switchTo()}
        />
        <Typography.Text
          className="experiment-name"
          title={item.name}
          ellipsis={{ tooltip: item.name }}
          editable={
            archived || busy
              ? false
              : {
                  text: item.name,
                  tooltip: "修改实验名称",
                  maxLength: 80,
                  onChange: (name) => {
                    if (name.trim() && name.trim() !== item.name) draft.rename(name)
                  },
                }
          }
        >
          {item.name || "未命名实验"}
        </Typography.Text>
        <span className="context">
          {dirty
            ? "有未保存修改"
            : archived
              ? "已归档"
              : draft.updated
                ? "组件更新待核对"
                : converted
                  ? "旧配置 · 保存后升级为平台格式"
                  : saved
                    ? `已保存 · 修订 ${saved.revision}`
                    : ""}
        </span>
        {draft.changed ? (
          <Button type="primary" icon={<Download size={15} />} onClick={() => void draft.exportYaml()}>
            导出 YAML
          </Button>
        ) : (
          <>
            {saved && (
              <Button
                className="sub-action"
                title="实验修订历史"
                aria-label="实验修订历史"
                icon={<History size={15} />}
                onClick={() => setHistory(true)}
              >
                <span className="action-label">修订历史</span>
              </Button>
            )}
            {saved && archived ? (
              <Button icon={<ArchiveRestore size={15} />} onClick={() => draft.toggleArchive.mutate(saved)}>
                还原
              </Button>
            ) : (
              <>
                <Button
                  className="sub-action"
                  title="保存"
                  icon={<Save size={15} />}
                  disabled={!canSave || !draft.needsSave || busy}
                  onClick={() => saveDraft.mutate(false)}
                >
                  <span className="action-label">保存</span>
                </Button>
                <Button
                  type="primary"
                  icon={<Play size={15} />}
                  disabled={!canSave || blocked || !part || busy}
                  onClick={() => part && draft.confirm(part)}
                >
                  {draft.federation
                    ? draft.needsSave
                      ? "保存并模拟"
                      : "运行模拟"
                    : transfer
                      ? draft.needsSave
                        ? "保存并微调"
                        : "开始微调"
                      : inference
                        ? draft.needsSave
                          ? "保存并评估"
                          : "运行评估"
                        : draft.needsSave
                          ? "保存并运行"
                          : "运行实验"}
                </Button>
              </>
            )}
            <Dropdown
              trigger={["click"]}
              menu={{
                items: [
                  {
                    key: "copy",
                    icon: <Copy size={15} />,
                    label: archived ? "用此配置新建" : "另存为副本",
                    disabled: !archived && (!!problems.length || !item.name.trim()),
                    onClick: () => (archived ? draft.duplicate(item) : saveDraft.mutate(true)),
                  },
                  {
                    key: "export",
                    icon: <Download size={15} />,
                    label: "导出 YAML",
                    onClick: () => void draft.exportYaml(),
                  },
                  { key: "reload", label: "载入已保存的版本", disabled: !saved, onClick: restore },
                  {
                    key: "archive",
                    icon: <Archive size={15} />,
                    label: "归档实验",
                    disabled: !saved || archived || dirty,
                    onClick: () =>
                      saved &&
                      modal.confirm({
                        title: "归档这份实验？",
                        content: "草稿和修订历史会保留。可在归档列表还原。",
                        okText: "归档",
                        cancelText: "取消",
                        onOk: () => draft.toggleArchive.mutateAsync(saved),
                      }),
                  },
                  { type: "divider" },
                  {
                    key: "delete",
                    label: "删除实验",
                    danger: true,
                    icon: <Trash2 size={15} />,
                    disabled: !saved || dirty,
                    onClick: () => {
                      if (saved) void draft.removeDraft(saved)
                    },
                  },
                ],
              }}
            >
              <Button aria-label="更多实验操作" icon={<Ellipsis size={16} />} />
            </Dropdown>
          </>
        )}
      </div>
      {missing && (
        <p className="context">
          {missing}。{archived ? "还原后可重新选择输入。" : "请重新选择输入。"}
        </p>
      )}
      {old && (
        <Alert
          type="warning"
          title="实验已有其他修订。可另存为副本，或载入最新修订。"
          action={<Button onClick={restore}>载入最新修订</Button>}
        />
      )}

      {history && saved && (
        <AsyncView label="实验修订历史">
          <RevisionHistory
            display={draft.names.display}
            key={saved.id}
            saved={saved}
            dark={dark}
            current={item}
            locked={archived || old || busy}
            onClose={() => setHistory(false)}
            onLoad={(name, yaml, copy) => {
              setHistory(false)
              if (copy) draft.duplicate({ name, yaml })
              else switchTo({ saved, name, yaml })
            }}
          />
        </AsyncView>
      )}
    </>
  )
}
