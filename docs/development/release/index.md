# 检查与交付

在 Linux x86-64 构建机上准备 Bun、uv、Ruff、GNU 命令行工具和 zip。首次构建需要获取依赖与目标平台的运行时。先按[开发环境](../prerequest/index.md)初始化子模块。

```bash
./scripts/check.sh
./scripts/release.sh
```

检查脚本核对脚本语法、锁文件、代码格式、类型和文档链接，在内存中编译工作台。发布脚本默认同时生成两份软件包，也可运行 `./scripts/release.sh windows` 或 `./scripts/release.sh linux` 单独打包。

| 目标 | 交付文件 | 入口 |
| --- | --- | --- |
| Windows x64 | `BatteryLand-0.1.0-windows-x64.zip` | `BatteryLand.exe` |
| Linux x86-64 | `BatteryLand-0.1.0-linux-x64.tar.gz` | `./scripts/run.sh` |

## 在 GitHub 上构建

推送主仓库前，先确认 `src/deeplatform` 锁定的提交已推送到子模块远端。GitHub Actions 会检出这一提交，在合并请求和 `main` 分支更新时运行 **Check**。

在 **Actions → Build → Run workflow** 中选择分支和平台。选择 `all` 可在一次构建中生成两个平台的包。检查通过后，进入该次运行的 **Artifacts** 下载软件包和校验文件，保留期为 14 天。同一开发版本可以反复构建，无需新建标签。

准备正式交付时，确认 `package.json` 和 `src/compute/pyproject.toml` 中的版本一致，再推送对应的 `v主版本.次版本.修订号` 标签，例如 `v0.1.0`。**Release** 会核对版本、构建两个平台并创建发布草稿。在 **Releases** 中检查说明和四个附件，然后手动发布。

## 交付内容

交付压缩包和同名 `.sha256` 文件。版本保持 `0.1.0`，脚本根据代码、文档、脚本和锁文件计算构建标识。产物默认在 `dist/构建标识/`，也可用 `BATTERYLAND_DIST_DIR` 指定目录。同一目录下的同名文件会被替换。

包内有原生服务程序、前端资源、计算源码、deeplatform 的源码与示例划分、推荐依赖清单和锁、原生 uv、许可文件、动态文档和合并手册。用户另行选择 Python 和 CUDA 构建。发布脚本核对 uv 工具包的 SHA-256，升级 uv 时同步更新两个平台的摘要。启动时服务核对 `version.json`、工作台构建标识和依赖文件摘要。

在产物目录执行 `sha256sum -c *.sha256`。Windows 用户可以使用 `Get-FileHash .\BatteryLand-0.1.0-windows-x64.zip -Algorithm SHA256` 核对 ZIP。首次使用前请按[安装与访问](../../usages/start/index.md)在目标机器配置环境。

## 构建和磁盘

暂存文件优先使用 `TMPDIR`，其次使用 `BATTERYLAND_WORK_DIR` 下的 `tmp/`。未配置时使用 `build/`。源码启动时，`./scripts/run.sh` 在 `build/workbench/` 下按构建摘要复用前端与计算源码。配置计算目录后，构建缓存随之转移。清理旧构建前应停止对应的源码实例。保留用户库、计算目录中的 `environments/` 和 `python/`。
