import { ArrowRight, BrainCircuit, Waves } from "lucide-react"
import { PageHeader } from "@/components/layout"
import { Button } from "@/components/ui/button"

export type FeatureSpace = "physical" | "model"

export function FeatureChoice({ onSelect }: { onSelect: (space: FeatureSpace) => void }) {
  return (
    <>
      <PageHeader title="域差异分析" description="选择物理特征或模型特征开始分析。" />
      <section className="grid max-w-4xl gap-4 md:grid-cols-2" aria-label="选择特征类型">
        <article className="flex flex-col gap-4 rounded-lg border border-border bg-card p-4">
          <div className="flex items-center gap-2.5">
            <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
              <Waves className="size-5" aria-hidden="true" />
            </span>
            <h2 className="text-base font-semibold">物理特征分析</h2>
          </div>
          <p className="flex-1 text-sm leading-relaxed text-muted-foreground">
            比较源域和目标域的电压、温度、倍率、曲线形状等统计与物理机理特征。
          </p>
          <Button className="self-start" onClick={() => onSelect("physical")}>
            物理特征
            <ArrowRight aria-hidden="true" />
          </Button>
        </article>
        <article className="flex flex-col gap-4 rounded-lg border border-border bg-card p-5">
          <div className="flex items-center gap-2.5">
            <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
              <BrainCircuit className="size-5" aria-hidden="true" />
            </span>
            <h2 className="text-base font-semibold">模型特征分析</h2>
          </div>
          <p className="flex-1 text-sm leading-relaxed text-muted-foreground">
            选择已完成实验权重，比较模型提取的特征，查看特征可视化与电池匹配。
          </p>
          <Button className="self-start" onClick={() => onSelect("model")}>
            模型特征
            <ArrowRight aria-hidden="true" />
          </Button>
        </article>
      </section>
    </>
  )
}
