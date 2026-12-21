# 开发环境

在 Linux x86-64 上使用带有子模块的源码。在 Windows 上使用发行包时，请参阅[安装与访问](../../usages/start/index.md)。若只有主仓库，在项目根目录运行 `git submodule update --init -- src/deeplatform`。启动和打包时要读取 DeepPlatform 的组件注册实现。

源码使用 `package.json` 指定版本的 Bun。构建工作台时用 `python3` 从 DeepPlatform 生成组件清单，建议使用 Python 3.12 至 3.14。这个步骤只用标准库。初次启动需要访问依赖仓库或准备好缓存。仍从项目根目录运行 `./scripts/run.sh`，它会按锁文件准备依赖并构建界面。

```bash
python3 --version
bun --version
uv --version
ruff --version
./scripts/run.sh
```

Ruff 用于代码检查。运行独立发行包时不需要开发工具。浏览器打开终端显示的地址，底部显示“本机已连接”后即可操作。

源码版通过 PATH 查找 uv。发行包提供原生 uv 工具。两者都由用户在[环境管理](../../usages/environments/index.mdx)中登记解释器或明确发起安装。使用发行包启动服务、打开目录和浏览文档无需安装 Python。开发工具使用 `src/compute/.python-version`，用户环境支持 64 位 CPython 3.12 到 3.14。

## 独立使用一个开发数据库

如果日常库已经在运行，可在容量足够的位置创建独立持久目录。先核实路径和写入权限。

```bash
mkdir -p "$HOME/.local/share/batteryland-dev"
BATTERYLAND_PORT=0 BATTERYLAND_DATA_DIR="$HOME/.local/share/batteryland-dev" ./scripts/run.sh
```

外部数据源可以只读登记到多个独立库。实验、选择和索引跟随各自的持久目录。较大的中间文件可按[存储设置](../../usages/settings/index.md)单独放到数据盘。
