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
    />
  )
}
