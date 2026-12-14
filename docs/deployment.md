# 部署与配置

安装步骤见 [快速开始](../README.md#快速开始)。以下命令在仓库根目录运行。

## 启动

| 命令 | 用途 |
| --- | --- |
| `./scripts/run.sh` | 按需构建前端，在同一端口提供界面和 API |
| `./scripts/run.sh --dev` | 另启前端开发服务，默认端口 `5173` |
| `./scripts/run.sh --no-build` | 复用现有构建 |
| `./scripts/run.sh --rebuild` | 强制重新构建 |
| `./scripts/run.sh --services-only` | 只启动后端；已有构建时也提供界面 |
| `./scripts/run.sh --auto-port` | 端口被占用时换用空闲端口 |
| `./scripts/run.sh --doctor` | 检查配置和依赖；会初始化数据库并应用待执行的迁移 |

本机打开 <http://localhost:8000/>，用 `curl -fsS http://localhost:8000/health` 检查服务。
`.env.example` 监听 `0.0.0.0`，同一网络可访问，工作台没有登录验证。
只允许本机访问时，设置 `BATTERYLAND_BACKEND_HOST=127.0.0.1` 和 `BATTERYLAND_UI_HOST=127.0.0.1`。

同时运行第二个实例时，必须使用独立数据目录。两个实例都演示联邦学习时，聚合端口也要分开：

```bash
BATTERYLAND_DATA_DIR=var-demo BATTERYLAND_FEDERATED_SERVER_PORT=8318 ./scripts/run.sh --auto-port
```

## 配置

环境变量优先于 `.env`，其次是程序默认值。首次启动从 [`.env.example`](../.env.example) 创建 `.env`。
每行写一个 `KEY=VALUE`，不展开变量。可用 `BATTERYLAND_ENV_FILE` 指定其他配置文件。

| 变量 | 示例配置 | 说明 |
| --- | --- | --- |
| `BATTERYLAND_DATASET_ROOTS` | `/data/BatteryLife_Processed` | 只读电池目录；多个目录用逗号分隔 |
| `BATTERYLAND_DATA_DIR` | `var` | 工作台可写目录 |
| `BATTERYLAND_BACKEND_HOST` / `BATTERYLAND_BACKEND_PORT` | `0.0.0.0` / `8000` | 工作台和 API |
| `BATTERYLAND_FEDERATED_SERVER_HOST` / `BATTERYLAND_FEDERATED_SERVER_PORT` | `127.0.0.1` / `8317` | 平台管理的聚合服务 |
| `BATTERYLAND_PROVIDER_ROOT` | `src/deeplatform` | DeepPlatform 子模块 |
| `BATTERYLAND_TRAINING_PYTHON` | `.venv-training/bin/python` | 训练解释器 |
| `BATTERYLAND_MAX_JOBS_PER_GPU` | `1` | 每块 GPU 的并发训练数 |
| `BATTERYLAND_MIN_FREE_GPU_BYTES` | `2147483648` | 分配任务前至少需要 2 GiB 空闲显存 |
| `BATTERYLAND_ANALYSIS_WORKERS` | `4` | 分析进程数，范围 1–16 |
| `BATTERYLAND_AUTO_INDEX_CATALOG` | `1` | 自动扫描电池目录 |

需要固定数据源别名时，使用 `BATTERYLAND_SOURCE_ROOTS={"battery_life":"/实际路径"}`。
标签和内置划分可通过根目录下的 [`batteryland.datasets.json`](examples/batteryland.datasets.json) 指定。
目录扫描只登记文件；要批量读取曲线，在「数据概览」点「建立分析索引」。

## 启动排查

| 现象 | 处理 |
| --- | --- |
| `Can't locate revision` 或 `Database revision … is missing` | 数据库使用了当前代码缺少的迁移。恢复对应代码及原始迁移文件，再启动。不要手改 `alembic_version` 或校验表。 |
| `Migration … changed after it was applied` | 恢复数据库首次应用时的迁移文件。新的结构变更另建迁移。 |
| `Training provider content … differs` | 用 `git submodule update --init --recursive` 同步项目指定的版本，然后执行下方的清单检查。 |
| 服务正常但无法训练 | 检查训练解释器、GPU 空闲显存和「调度与资源」中的队列。 |
| 联邦实验一直等待客户端 | 在实验详情查看已加入数量。若演示页提前关闭，可手动加入缺少的客户端。 |

**已有 `0030_client_datasets` 的数据库**可直接用本版本启动。由 `0029` 升级时，若旧联邦划分表或引用仍有数据，迁移会停止。保留原目录，用独立的 `BATTERYLAND_DATA_DIR` 运行演示。

## 日志与存储

| 默认位置 | 内容 |
| --- | --- |
| `var/logs/backend.log` | 后端日志，每份 10 MiB，默认保留 5 份历史文件 |
| `var/logs/federated-server.log` | 聚合服务日志 |
| `var/platform.sqlite`、`var/backups/` | 数据库及升级前快照 |
| `var/experiments/<id>/` | 配置、进程回执、客户端记录和训练结果 |
| `var/checkpoints/` | 模型权重和归一化参数 |
| `var/workspaces/` | 按划分版本复用的只读数据工作区 |
| `var/exports/` | 导出缓存，默认保留 7 天、总量上限 2 GiB |

终端按级别显示彩色日志。`NO_COLOR=1 ./scripts/run.sh` 关闭颜色。重定向输出和日志文件使用纯文本；访问日志只写到标准错误。

查看占用、缺失文件和清理建议，两个命令都只读，可加 `--json`：

```bash
.venv/bin/python -m batteryland.app.main storage report
.venv/bin/python -m batteryland.app.main storage migrate --dry-run
```

## 升级与备份

**DeepPlatform**：检查子模块与内容清单是否匹配。只有主动升级训练框架时才用 `--update` 重新生成清单，并与子模块版本一起保存。

```bash
.venv/bin/python -m batteryland.providers.deeplatform.provider_manifest --check
```

**数据库**：升级前自动保存一致快照，保留最新两份。备份失败会中止升级。要先在副本上演练，指定一个空目录：

```bash
./scripts/rehearse-migration.sh /path/to/var /tmp/opencode/bl-migration-rehearsal
```

恢复时先停服务，另存整个数据目录。用匹配快照版本的代码，在独立目录中恢复 `platform.sqlite`，不要混用旧的 `-wal` 或 `-shm` 文件。数据库快照不含实验产物和权重。
