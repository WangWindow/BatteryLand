import type { DatasetMember, MemberState, Role, SplitReason } from "../../../contracts/http/datasets"

export const roleLabels = { train: "训练", validation: "验证", test: "测试", excluded: "排除" } satisfies Record<
  Role,
  string
>
export const reasons = {
  inference: "仅推理",
  random: "按比例",
  pinned: "手动指定",
  duplicate: "内容副本",
  identity: "已选关联文件",
  missingLabel: "标签未匹配",
  invalidLabel: "无效标签",
  missingSignal: "缺少可用信号",
  conflict: "关联文件冲突",
  unassigned: "尚未分配",
} satisfies Record<SplitReason, string>

export const states = {
  current: "与索引一致",
  removed: "未在索引中找到",
  unverified: "内容待核对",
  changed: "文件内容已变",
  relabelled: "EOL 已变",
} satisfies Record<MemberState, string>

export const relativePath = (file: DatasetMember) => `${file.group}/${file.name}`
export function available(file: DatasetMember, inference = false) {
  return (inference || file.cycles !== null) && !file.unreadableSignal
}
