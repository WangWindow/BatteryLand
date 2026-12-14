import { Play } from "lucide-react"
import { Link } from "react-router-dom"
import { Button } from "@/components/ui/button"
import ExperimentsList from "../features/experiments/experiments-list"
import { FederatedServerNotice } from "../features/federated-server/notice"

export default function FederatedExperimentsPage() {
  return (
    <ExperimentsList
      federated
      title="联邦实验"
      noun="联邦实验"
      createLabel="新建联邦实验"
      createHref="/experiments/new?task=federated"
      extraAction={
        <Button variant="outline" asChild>
          <Link to="/federated/experiments/demo">
            <Play aria-hidden="true" />
            双客户端演示
          </Link>
        </Button>
      }
      emptyDescription="创建一个联邦实验，启动后由客户端加入并各自选择数据集。"
      notice={<FederatedServerNotice demoAvailable />}
    />
  )
}
