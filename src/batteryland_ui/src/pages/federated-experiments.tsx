import ExperimentsList from "../features/experiments/experiments-list"

export default function FederatedExperimentsPage() {
  return (
    <ExperimentsList
      federated
      title="联邦实验"
      noun="联邦实验"
      description="把基础数据集分给多个客户端，在这一页新建、提交和管理联邦实验。"
      createLabel="新建联邦实验"
      createHref="/experiments/new?task=federated"
      emptyDescription="创建一个联邦实验，保存后在这里管理提交和训练状态。"
    />
  )
}
