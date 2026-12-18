# 架构与数据流

| 位置 | 主要职责 | 阅读起点 |
| --- | --- | --- |
| `src/client/` | React 工作台、图表、Monaco 和文档 | `workbench/Workbench.tsx` |
| `src/contracts/http/` | 请求参数、返回类型和 JSON Schema | `data.ts`、`datasets.ts`、`experiments.ts` |
| `src/server/` | Bun 服务、Hono 路由、调度和持久数据 | `main.ts`、`http.ts` |
| `src/contracts/compute/` | 信号、计算输入和结果约定 | 按任务查找对应类型 |
| `src/compute/batteryland_compute/` | 解析、科学计算和训练 | `__main__.py` |
| `src/docs/` | 文档目录、正文编译及离线手册 | `build.ts` |

## 从浏览电芯到获取信号

1. `src/client/features/data/` 负责文件查询和预览。统一的 API 客户端位于 `src/client/api/http.ts`。
2. `src/server/data/routes.ts` 校验输入。`files.ts` 负责分页、跨页选择和分析索引范围。批量操作会在开始前核对内容清单。
3. `src/server/data/signals.ts` 管理信号读取和缓存。Python 解析文件并生成分析结果。前端按需请求特定循环的信号。

## 从划分到执行

实验配置和修订在 `src/server/experiments/` 处理。调度器位于 `src/server/runs/scheduler.ts`，排队逻辑位于 `queue.ts`。子进程实现集中在 `src/server/runtime/`。任务通过各自的临时目录交换输入和产物，已完成的运行归档保存在持久目录。

数据库定义和升级步骤位于 `src/server/storage/migrations/`。升级前备份持久库。不要修改已交付的历史迁移来更改现有数据库。
