import { Link } from "react-router-dom"
import ExperimentsList from "../features/experiments/experiments-list"

export default function ExperimentsPage() {
  return (
    <ExperimentsList
      federated={false}
      title="实验"
      noun="实验"
      createLabel="新建实验"
      createHref="/experiments/new"
      emptyDescription="创建一个实验，训练后会出现在这里。"
      notice={
        <p className="text-sm text-muted-foreground">
          联邦实验在「联邦学习」中管理。
          <Link to="/federated/experiments" className="ml-1 text-primary hover:underline">
            前往联邦实验
          </Link>
        </p>
      }
    />
  )
}
