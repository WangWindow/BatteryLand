import { useQueryClient } from "@tanstack/react-query"
import { Button, Dropdown } from "antd"
import { Ellipsis, PencilLine, Trash2 } from "lucide-react"
import type { DatasetVersion, SplitVersion } from "../../../contracts/http/datasets"
import { useRemoval, useRename } from "../../ui/ResourceActions"
import { refreshVersions } from "./queries"

export function usage(split: SplitVersion) {
  return [
    split.experiments && `${split.experiments} 个实验（含历史修订）`,
    split.runs && `${split.runs} 条运行记录`,
    split.analyses && `${split.analyses} 个域诊断`,
  ]
    .filter(Boolean)
    .join("、")
}

export function useManage(version: DatasetVersion, onRemoved: (group: boolean) => void) {
  const cache = useQueryClient()
  const remove = useRemoval()
  const rename = useRename()
  const path = (split?: SplitVersion) => `datasets/${version.id}${split ? `/splits/${split.id}` : ""}`
  return {
    rename: (split?: SplitVersion) =>
      rename(path(split), split ? "划分" : "数据集", split?.name ?? version.name, async () => {
        await refreshVersions(cache, version.id)
        await Promise.all(
          ["dataset", "experiments", "runs", "weights", "transfer"].map((key) =>
            cache.invalidateQueries({ queryKey: [key] }),
          ),
        )
      }),
    remove: (split?: SplitVersion, group = false) =>
      remove({
        path: group ? `datasets/groups/${version.datasetId}` : path(split),
        label: group ? "数据集" : split ? "划分" : "数据集版本",
        onRemoved: async () => {
          onRemoved(group)
          await refreshVersions(cache, version.id, !split)
        },
      }),
  }
}

interface Props {
  version: DatasetVersion
  split?: SplitVersion
  onRemoved: (group: boolean) => void
  disabled?: boolean
  multiple?: boolean
}
export function ManageResource({ version, split, onRemoved, disabled, multiple }: Props) {
  const manage = useManage(version, onRemoved)
  if (split)
    return (
      <>
        <Button
          type="text"
          size="small"
          disabled={disabled}
          title="重命名划分"
          aria-label="重命名划分"
          icon={<PencilLine size={14} />}
          onClick={() => manage.rename(split)}
        />
        <Button
          type="text"
          size="small"
          disabled={disabled}
          danger
          title="删除划分"
          aria-label="删除划分"
          icon={<Trash2 size={14} />}
          onClick={() => void manage.remove(split)}
        />
      </>
    )
  return (
    <Dropdown
      trigger={["click"]}
      menu={{
        items: [
          { key: "rename", label: "重命名数据集", icon: <PencilLine size={15} />, onClick: () => manage.rename() },
          { type: "divider" },
          ...(multiple
            ? [
                {
                  key: "version",
                  label: `删除数据版本 ${version.version}`,
                  icon: <Trash2 size={15} />,
                  danger: true,
                  onClick: () => void manage.remove(),
                },
              ]
            : []),
          {
            key: "all",
            label: multiple ? "删除整个数据集" : "删除数据集",
            icon: <Trash2 size={15} />,
            danger: true,
            onClick: () => void manage.remove(undefined, true),
          },
        ],
      }}
    >
      <Button
        aria-label="管理数据集"
        title="管理数据集"
        disabled={disabled}
        type="text"
        icon={<Ellipsis size={16} />}
      />
    </Dropdown>
  )
}
