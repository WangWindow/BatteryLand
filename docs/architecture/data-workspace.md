# 电池与数据集划分工作台

## 背景

原来的“电池目录”和“数据划分”两个页面都在做电池选择：前者负责浏览物理目录、保存选择集，
后者负责再次选择电池并生成训练/验证/测试分组。用户需要在两个页面之间跳转，而“选择集”和
“数据划分”又都是命名后的电池集合，概念和操作重复。

合并后只保留一个入口：`/data`（`/batteries`、`/splits` 继续作为兼容地址）。页面分为
“电池”和“数据集划分”两个视图，共享同一份选择状态。

## 数据模型

```text
DataSource（物理目录）
  └── Battery（电池文件身份）
        └── Dataset（SplitRow，版本化数据集划分）
              ├── DatasetMember（train / val / test + ordinal）
              ├── DatasetStatistics（按版本保存的统计摘要）
              └── DatasetSource（成员来源目录 + 目录版本）
```

- **DataSource**：由 `BATTERYLAND_SOURCE_ROOTS` 配置并自动索引，只读。
- **Battery**：目录中的电池文件身份，同名文件在不同目录中仍是不同记录。
- **数据集划分（Dataset）**：用户真正创建的对象，对应现有的 `splits` 表和 `split` 文档版本。
  每次编辑生成新版本，旧版本成员和统计保持不变；实验固定引用具体版本。
- **旧的保存选择集**：保留在 `logical_datasets` 表，用于兼容旧数据和旧 API。
  新页面不再把它作为必经步骤；新建数据集划分直接从当前选择生成 Dataset。

## 创建流程

```text
选择数据源
  → 勾选电池（跨页、整目录）
  → 创建数据集划分
  → 设置比例或手动指定 train/val/test
  → 后端预览实际数量
  → 保存为 Dataset v1
  → 实验引用该版本
```

从已经保存的旧选择集创建时，Dataset 仍会记录 `logical_dataset_id`。该字段现在持久化在
`splits` 表上，而不是只存在于文档 JSON 中，因此可以按选择集查询数据集划分。

## 合并数据集划分

已有数据集划分可以按版本作为来源，把各自的 train/val/test 成员合并成一个新的数据集划分，而不是重新
选择电池文件再划分：

- 请求只需来源数据集划分 id；版本省略时取最新版本，指定版本时读取该历史版本。
- 同一块电池（同一个 Battery 记录）如果出现在多个分组，结果中归入 train，并在预览的
  `conflicts` 中列出文件名、电池来源以及每个来源的数据集划分、版本和原分组。同一分组在多个来源
  重复出现时只保留一次，不算冲突。
- 预览不写库；创建后的数据集划分是普通的 v1 版本，可继续编辑，并沿用现有的 readiness 规则。
  两份不同电池文件同名时，合并仍会保存，但 `execution_ready` 为 false 并给出
  `duplicate_member` 问题，由用户处理。
- 来源写入新数据集划分文档的 `merged_from`（`{id, version, name}`），详情接口原样返回；审计日志
  记为「合并数据集」。

## 关键接口

- `POST /api/v1/selections/preview`：解析来源/电池选择，返回真实成员；数据集划分的创建和手动分组
  共用这一语义。
- `GET /api/v1/splits?logical_dataset_id=...`：按选择集筛选数据集划分。
- `GET /api/v1/data-sources`：新增 `dataset_count`，用于在来源卡片上显示数据集划分数量。
- `GET /api/v1/splits/{id}/members`：读取指定版本的分区成员。
- `POST /api/v1/splits`、`POST /api/v1/splits/preview`：沿用现有版本化数据集划分接口。
- `POST /api/v1/splits/merge/preview`、`POST /api/v1/splits/merge`：按来源数据集划分的现有分组
  合并，前者只预览数量、冲突和 readiness，后者创建新的数据集划分。

## 迁移与演进

- `0013_split_dataset_link` 增加 `splits.logical_dataset_id`，并从历史文档回填。
- 旧选择集 API 暂时保留，保证旧客户端和已有记录仍可读取；新页面不依赖它。
- 后续如确认无外部调用，可再移除旧选择集表和接口，届时只需迁移已有引用。
