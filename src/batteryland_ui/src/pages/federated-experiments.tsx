import ExperimentsList from "../features/experiments/experiments-list"
import { FederatedServerNotice } from "../features/federated-server/notice"

export default function FederatedExperimentsPage() {
  return (
    <ExperimentsList
      federated
      title="联邦实验"
      noun="联邦实验"
      description="创建联邦实验，客户端加入时各自选择数据集；服务端负责协调和聚合。"
      createLabel="新建联邦实验"
      createHref="/experiments/new?task=federated"
      emptyDescription="创建一个联邦实验，启动后由客户端加入并各自选择数据集。"
      notice={<FederatedServerNotice />}
    />
  )
}
