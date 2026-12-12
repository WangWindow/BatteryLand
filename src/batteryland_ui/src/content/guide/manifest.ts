export type GuideChapter = "开始" | "数据" | "实验与资产" | "运行时" | "分析"

/** One entry per guide page; `file` is resolved against `src/content/guide/`. */
export type GuidePageMeta = {
  slug: string
  title: string
  summary: string
  chapter: GuideChapter
  file: string
}

export const guideChapters: GuideChapter[] = ["开始", "数据", "实验与资产", "运行时", "分析"]

export const guidePages: GuidePageMeta[] = [
  {
    slug: "start",
    title: "快速开始",
    summary: "最短路径、首次启动、导航地图与外观设置。",
    chapter: "开始",
    file: "start.md",
  },
  {
    slug: "data",
    title: "电池与数据集",
    summary: "浏览电池文件、选择篮与数据根目录描述文件。",
    chapter: "数据",
    file: "data.md",
  },
  {
    slug: "datasets",
    title: "数据集划分",
    summary: "三步创建版本化划分，导入 JSON，了解联邦训练。",
    chapter: "数据",
    file: "datasets.md",
  },
  {
    slug: "battery",
    title: "电池详情",
    summary: "概要、容量轨迹、Cycle 采样与测试条件。",
    chapter: "数据",
    file: "battery.md",
  },
  {
    slug: "overview",
    title: "数据概览",
    summary: "分析索引、汇总、退化轨迹与数据核验。",
    chapter: "数据",
    file: "overview.md",
  },
  {
    slug: "trends",
    title: "多曲线对比",
    summary: "跨来源比较放电容量随 Cycle 的退化。",
    chapter: "数据",
    file: "trends.md",
  },
  {
    slug: "experiment-create",
    title: "创建实验",
    summary: "名称、任务与数据绑定，配置编辑与校验。",
    chapter: "实验与资产",
    file: "experiment-create.md",
  },
  {
    slug: "experiment-run",
    title: "运行与查看实验",
    summary: "提交、终止、日志、结果与导出模型。",
    chapter: "实验与资产",
    file: "experiment-run.md",
  },
  {
    slug: "assets",
    title: "模型权重与组件库",
    summary: "权重上传与 scaler，组件分类、源码与启停。",
    chapter: "实验与资产",
    file: "assets.md",
  },
  {
    slug: "runtime",
    title: "调度与资源 · 操作日志",
    summary: "任务队列、节点资源和操作日志。",
    chapter: "运行时",
    file: "runtime.md",
  },
  {
    slug: "analysis",
    title: "分析工具",
    summary: "分析记录、域差异、单模型与多模型对比。",
    chapter: "分析",
    file: "analysis.md",
  },
]

/** Ordered slugs; index n is page n of the guide. */
export const guideSlugs: string[] = guidePages.map((page) => page.slug)

/** Resolve a slug to its manifest entry, or undefined for unknown slugs. */
export function guidePageBySlug(slug: string | undefined): GuidePageMeta | undefined {
  return guidePages.find((page) => page.slug === slug)
}

/** Legacy in-app deep links pointed at anchors of the single-page guide. */
export const guideAnchorRedirects: Record<string, string> = {
  电池与数据集: "data",
}

/** Map an old `/guide#anchor` hash to the new page slug. */
export function guideSlugForAnchor(anchor: string): string | undefined {
  return guideAnchorRedirects[anchor]
}
