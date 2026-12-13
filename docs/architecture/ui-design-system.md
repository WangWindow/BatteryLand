# BatteryLand UI 设计规范

**一句话规则：所有新页面使用 Tailwind CSS + shadcn/ui + lucide 图标，页面用 `PageShell` 包裹（自带 `ui-root`），只使用本文列出的 token、刻度和组件。**

目标不是改版，而是把现有 GitHub Primer 风格收敛成一套可复用的中性色 + 蓝色强调色界面。迁移页不再引用 Primer，也不再使用 `styles.css` 里的旧 class。

## 目录结构

- `src/pages/` 放路由入口。已重整的 `splits.tsx`、`scheduler.tsx`、`components.tsx`、`domain-shift.tsx` 是薄模块，只从 `src/features/` 再导出页面组件（`pages/splits.tsx` 再导出 `SplitWorkspace`）；这些页面的状态和 JSX 放在对应 feature 目录。
- `src/features/<feature>/` 放一个功能自己的页面、对话框、面板、hooks 和纯逻辑模块；文件名说明职责（如 `wizard-partition-step.tsx`、`selection-basket.tsx`、`job-row.tsx`）。功能之间通过 props 和 `src/lib/` 的共享 hook 通信，不互相导入内部文件。
- `src/components/` 只放跨功能共享的组件：`ui/` 是设计系统原语，根下是 `PageShell`、`Panel`、`Modal`、`ConfirmDialog`、`SearchField` 等通用件，以及 `availability-tag.tsx`、`indeterminate-checkbox.tsx` 这类被多个功能复用的小控件。
- `src/api/client/` 按后端领域拆模块（experiments、datasets、splits、components、scheduler、analysis、federated-server、system），`request.ts` 提供 `request`/`get`/`send`/`file`/`resource()` 与错误类型；`src/api/client.ts` 是组合根，继续导出同一个 `api` 对象和原有类型。
- `src/lib/` 放与 React 无关或跨功能的工具：格式化、查询键、选择模型、下载、校验等；不要在这里放具体页面的组件。

## 布局刻度

页面节奏由共享组件承载（`@/components/layout`），不要手写等效的间距类：

| 项 | 值 | 承载组件 |
| --- | --- | --- |
| 页面区块间距 | 24px（`flex flex-col gap-6`） | `PageShell` |
| 页面标题到内容 | 24px（PageShell 是 PageHeader 的父级） | `PageShell` |
| 区块标题到内容 | 12px（`flex flex-col gap-3`） | `Section` |
| 卡片内边距 | 16px（`p-4`）；统计块和工具栏 12px（`p-3`） | `Panel`、`StatCard` |
| 卡片外观 | `rounded-lg border border-border` | `Panel` |
| 标题带 | `border-b bg-muted/40 px-4 py-3`，只在区块带动作时使用 | `Panel`（传 `title`/`actions`） |
| 填充 | 数据面 `bg-card`；表单和提示条 `bg-muted/20`；不使用 `bg-muted/30`、`bg-muted/50` | — |
| 表单网格 | 16px（`gap-4`） | — |
| 表格与工具栏 | 列表页的搜索行用 `Toolbar`（`flex flex-wrap items-center gap-3`） | `Toolbar` |

组件职责：

- `PageShell`：页面根节点，唯一允许的 24px 纵向节奏；不要再写 `mb-6`/`gap-8` 之类的区块间距。
- `PageHeader`：标题（h1）、说明、右侧动作；`back: { label, to?, onClick? }` 在标题上方渲染共享的返回链接，`meta` 在标题下方渲染一排 12px 状态信息。页面标题同时写入 `document.title`。
- `BackLink`：`← 返回…`，必须有明确目标（`to` 路由或 `onClick` 回到页内视图），不做 `navigate(-1)`。
- `Section`：无卡片的区块；无标题时就是一个 12px 内容簇（列表页的工具栏 + 表格 + 翻页）。
- `Panel`：唯一的卡片；`title`/`actions` 生成标题带，正文统一 16px 内边距。
- `Toolbar`：一行搜索、筛选和计数。

外层固定：左侧栏 `218px`，内容区自适应；宽度 `< 768px` 时侧栏收为 `64px` 图标栏。内容区最大宽度 `1500px`，水平内边距桌面 `40px`、平板 `24px`、手机 `16px`。侧栏导航按 数据 · 实验 · 联邦学习 · 分析 · 系统 分组，底部是 使用指南 · 外观。

详情类页面可用两栏 `minmax(0,1fr) + 360px`，`< 1024px` 变单栏。表格过宽时允许横向滚动，不压缩列宽。使用指南为内容 + 目录两栏：正文最大 `760px`，目录 `220px`；`< 1280px` 隐藏目录。

## 颜色

颜色只写 Tailwind token，不写十六进制和 `dark:` 颜色覆盖。主要角色：

| Token | 用途 |
| --- | --- |
| `background` / `foreground` | 页面底色与正文 |
| `card` / `popover` | 数据面卡片；菜单、弹窗 |
| `muted` / `muted-foreground` | 次级底色（标题带 `muted/40`、表单/提示条 `muted/20`）；说明文字、表头、占位符 |
| `primary` / `primary-foreground` | 主操作按钮、链接、焦点 |
| `secondary` | 次一级灰底 |
| `accent` / `accent-foreground` | 悬停、选中、当前导航项 |
| `destructive` | 错误文字、删除操作 |
| `border` / `input` / `ring` | 分隔线、输入框边框、焦点环 |
| `overlay` | 弹窗遮罩 |
| `success` / `success-muted` | 已完成、在线 |
| `warning` / `warning-muted` | 排队、待检查、需要关注 |
| `info` / `info-muted` | 运行中、处理中 |
| `sidebar-*` | 侧栏背景、边框、当前项 |

状态组合固定：成功 `border-success/30 bg-success/10 text-success`；警告、运行中同理；失败用 `destructive`。状态只用 `StateTag`，不要自造彩色圆点或彩色行背景。

## 字体与间距

- 字体：Geist（拉丁）+ 系统中文字体回退；代码、ID、文件名用 `font-mono`。
- 根字号 `16px`；正文 `text-sm`（14px / 1.55）。帮助文字一律 12px：`FieldDescription` 默认 `text-xs`，页面不要再覆盖字号；指南正文例外，`text-[15px] leading-[1.7]` 且用完整 `foreground`。
- 标题刻度：h1 `24px / 1.2 / 600`（`text-2xl leading-[1.2] font-semibold`），h2 `16px / 1.4 / 600`（`Section`、`Panel` 内置），h3 `14px / 1.4 / 600`（`text-sm leading-[1.4] font-semibold`）。
- 统计数值 24px：用 `StatCard`（12px 标签在上，`text-2xl font-semibold tabular-nums` 在下，可选单位 12px）。
- 长编号 `font-mono text-[11px] break-all`，不要截断到无法识别。
- 表格唯一密度：表头 `h-9 px-3 text-xs bg-muted/40`，单元格 `px-3 py-2.5 text-sm`；数字列加 `numeric` 标记（`TableHead numeric` / `TableCell numeric`，右对齐 + `tabular-nums`）。
- 间距以 4px 为单位；区块以上的间距全部交给 `PageShell` / `Section` / `Panel`，页面里不再手写。
- 圆角统一 `rounded-lg`（6px），徽标用 `rounded-full`。不要混用 4px、10px、16px。

## 组件选择

| 场景 | 组件 |
| --- | --- |
| 页面骨架 | `PageShell` + `PageHeader`（+ `back` / `meta`）；返回用 `BackLink` |
| 区块 | 带动作的卡片 `Panel`，普通区块 `Section`，控件行 `Toolbar` |
| 统计 | `StatCard`；不要自己拼 24px 数字块 |
| 主操作 | `Button` 默认 variant（蓝色） |
| 次操作、取消 | `Button variant="outline"` |
| 工具栏图标按钮 | `Button variant="ghost" size="icon-sm"` |
| 删除确认 | `Button variant="destructive"` |
| 单行输入、搜索 | `Input`；搜索框内左侧放 lucide 图标 |
| 多行输入 | `Textarea` |
| 下拉选项 | `NativeSelect`（原生 select，保留键盘与测试行为） |
| 复选框 | `Checkbox`（原生 input，`accent-primary`） |
| 表单一行 | `Field` + `FieldLabel` + `FieldDescription`；错误用 `FieldError` |
| 表格 | `Table` 系列（`ui/table.tsx` 自带唯一密度）；外层 `rounded-lg border` |
| 行操作 | `DropdownMenu` + `DropdownMenuTrigger`（`aria-label` 描述对象） |
| 弹窗 | `Modal`（内建 `Dialog`）；宽弹窗用 `wide`，超大预览用 `extraWide` |
| 提示条 | `ErrorNotice`（错误）或 `Alert`（其他提示） |
| 悬停说明 | `Tooltip`；根节点已提供 `TooltipProvider` |
| 状态 | `StateTag`；不要直接写状态颜色 |
| 页签 | `Tabs`；当前页的二级视图用 `TabsList variant="line"` |
| 可展开区域 | `Collapsible` |
| 分隔 | `Separator` |
| 加载占位 | `Skeleton`；整页加载用 `Loading` |
| 空状态 | `Empty`（带标题，可选说明和一个主操作） |

不要用 `Card` 包裹整页；页面本身就是容器。不要为了“更丰富”给表格加图标、副标题或重复统计。

## 表单

- 每个输入都要有可见 `Label` 或 `aria-label`；搜索、筛选必须写 `aria-label`。
- 下拉一律 `NativeSelect`，不要用 Radix Select；复选框一律原生 `Checkbox`，不要用 Radix Checkbox。这样 `selectOption`、`check` 和 jsdom 都稳定。
- 校验失败时给控件 `aria-invalid`，错误文字放控件下方，不要用弹窗报单字段错误。
- 提交按钮放表单右下或页头右侧；禁用时写明原因（`title` 或旁边的说明），不要只把按钮变灰。
- 删除、终止等不可逆操作必须二次确认；确认文案说明后果，动词与按钮一致（如“删除实验”）。

## 菜单与弹窗

- 行操作菜单只放与当前行有关的动作，顺序：查看、编辑、终止、删除；删除放最后并用 `variant="destructive"`。
- 菜单触发器必须带 `aria-label`，例如 `实验操作：<名称>`；菜单项文字用动词短语，不加句号。
- `Modal` 负责标题、关闭、滚动和底部操作区。需要底部按钮时传 `footer`；确认弹窗的取消在左、确认在右。
- 弹窗内只放一项任务；长内容用滚动区，不嵌套第二个弹窗。
- 关闭方式：`Esc`、点击遮罩、显式按钮。无底部操作区时显示右上角关闭（可访问名“关闭”）；有底部操作区时由底部按钮承担关闭，避免重复。

## 状态与反馈

- 页面首次加载：`Loading`；局部刷新保留旧内容（`keepPreviousData`），不要整页闪白。
- 空列表：`Empty` 说明为什么为空，并给一个可执行的下一步；没有下一步时不要放按钮。
- 查询失败：内容上方 `ErrorNotice`；操作失败：按钮附近或弹窗内 `ErrorNotice`。
- 成功反馈用状态变化或页面跳转，不堆 toast；同一信息只出现一次。
- 所有异步按钮在请求期间显示 `Loader2` 并禁用，按钮文字保持不变，避免布局跳动。

## 深色模式

- 使用 `AppThemeProvider`；`useTheme()` 返回 `{ colorMode, resolvedMode, followsSystem, setColorMode }`。
- `colorMode` 运行时为 `day` / `night`；`resolvedMode` 为 `light` / `dark`；`followsSystem` 表示尚未显式选择主题。切换会写 `localStorage["batteryland.color-mode"]`，外观菜单提供 跟随系统 / 浅色主题 / 深色主题 三项，选中项打勾。
- 根节点加 `dark` class 并设置 `data-color-mode`；组件只用 token，不写 `dark:bg-...` 之类的颜色分支。
- 图表和代码编辑器读取 `resolvedMode` 选择主题，不直接读 `localStorage`。

## 图标

- 统一 `lucide-react`，不要引入第二套图标库。
- 按钮、导航、菜单内 `size-4`；品牌 `size-[22px]`；12px 只用于外链、内联状态。
- 装饰图标加 `aria-hidden="true"`；只有图标的按钮必须有 `aria-label` 或 `sr-only` 文本。
- 同一动作只用一个图标，不在文字两侧重复。

## 响应式断点

- `sm 640px`：页头操作换行；表格仍可横向滚动。
- `md 768px`：侧栏从图标栏恢复为完整导航。
- `lg 1024px`：内容区恢复 40px 内边距；两栏详情开始生效。
- `xl 1280px`：使用指南显示右侧目录。
- 手机端优先保证表单和主操作可见；次要列可以隐藏，但不要隐藏状态和名称。

## 使用指南

使用指南按章节分页：`src/content/guide/` 下每页一个 markdown 文件，`manifest.ts` 登记 slug、标题、摘要、章节和文件名。路由为 `/guide`（重定向到第一页）和 `/guide/:slug`，旧锚点 `/guide#电池与数据集` 映射到 `/guide/data`。

- 布局：≥1280px 三栏 `200px | minmax(0,760px) | 200px`——左栏按章节列出页面（当前页 `aria-current="page"`），右栏是当前页的 h2/h3 目录；1024–1280px 去掉右栏目录；<1024px 左栏换成「指南页面」下拉。底部翻页在所有宽度显示，按钮上是目标页标题，中间是「第 n / 11 页」。
- 正文：15px / 1.7、完整 `foreground`（`.guide-prose`）；markdown 由 `guide-markdown.ts` 在构建期渲染成 HTML 模块，作者只写 markdown——标题自动生成锚点 id，表格带横向滚动，截图点击打开原图。
- 截图存 `public/guide/*.webp`，宽 760px（页面里的显示尺寸）；截图必须来自当前构建的 UI，UI 变了就要重拍。
- 写作：每页只讲一个任务，开头一句定位加截图说明；环境相关说法（「当前环境只有…」）不写；同一件事只在最相关的页面详述（队列的暂停/取消/清理只在「调度与资源」页），其他页面链接过去；能防止误操作或说明非显而易见前提的注意项保留；术语与导航一致（调度与资源、域差异分析、多模型对比、Cycle）。

## 迁移与自查

- 新页面直接由 `PageShell` + `PageHeader` 起步；空状态只用 `Empty`，统计只用 `StatCard`。
- `Modal` 负责标题、关闭、滚动和底部操作区；`footer` 只传按钮本身，不要再包布局 `div`。
- 自查浅色、深色、700px 宽三种状态；跑 `bun run typecheck`、`bun run check`、`bun run test`。
- 只改与手头任务有关的文案；按钮和字段的可访问名保持稳定，避免破坏现有测试。
