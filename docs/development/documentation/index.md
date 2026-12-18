# 编写文档

文档放在 `docs/` 下。每个页面对应一个文件夹，首页用 `index.md` 或 `index.mdx`，二者选一个。一级标题作为页面名称。没有首页的空目录不会显示。

## 用父页编排章节

下面是一个父页的写法。目录链接放在顶层列表项开头。交换两个列表项的位置即可更改阅读顺序，文件夹名称保持不变。

```markdown
# 使用指南

1. [快速开始](./quickstart/index.mdx)
2. [数据接入与分析](./data/index.md)
3. [数据集与划分](./datasets/index.md)
```

也可以直接链接子目录，例如 `[快速开始](./quickstart/)`。如果子页会在 Markdown 和 MDX 间切换，这样写就能保留原链接。列表可以使用数字或短横线，顺序取决于各项的书写位置。

侧栏、上一页和下一页、下载手册按父页列表的顺序逐层展开。正文中的交叉链接不参与排序。没有列入列表的子页按目录名排在后面。新建文档时，建议同时补上父页链接。

## 写正文

普通页面可使用标题、表格、代码块、相对链接和本地图片。将图片放在当前页面的目录里，使用相对路径引用。工作台内的章节链接留在文档视图里，外部 HTTPS 链接在新标签页打开。

需要直接跳转到工作台功能时使用 MDX。下面的组件会打开文件目录，尚未登记数据源时会先显示登记入口。

```mdx
# 第一次查看曲线

<OpenPage page="files">打开文件目录</OpenPage>
```

可用页面有 `overview`、`files`、`datasets`、`studies`、`experiments`、`runs`、`models` 和 `components`。环境页面使用 `environment/python`、`environment/reader`、`environment/inference`、`environment/training`、`environment/system` 或 `environment/tasks`。离线 Markdown 手册保留按钮文案。动态 MDX 仅支持上述固定控件，不执行表达式或模块导入。

## 预览与发布

在文档视图退出搜索后，目录约每四秒刷新一次，变更章节按需重新解析。源码版读取项目的 `docs/`，发行版读取程序旁的 `docs/`。`./scripts/check.sh` 核对父页、章节链接、标题锚点和页面名。重新打包会同时更新发行包内的章节和 `README.md`。
