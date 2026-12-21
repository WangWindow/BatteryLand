# 安装与访问

把与你的操作系统对应的发行包完整解压到新目录。工作台自带运行程序、计算代码、手册和 uv 包管理工具。打开界面无需预装 Python、Bun、Git 或编辑器。

## 启动工作台

| 系统 | 发行包 | 在解压后的 BatteryLand 目录中操作 |
| --- | --- | --- |
| Windows x64 | `BatteryLand-0.1.0-windows-x64.zip` | 双击 `BatteryLand.exe`，默认浏览器会打开工作台 |
| Linux x86-64（glibc） | `BatteryLand-0.1.0-linux-x64.tar.gz` | 用普通账户执行 `./scripts/run.sh`，打开终端显示的地址 |

默认地址为 `http://127.0.0.1:8000/`。请以启动窗口里的完整地址为准。进入工作台后，打开“设置 → 服务与存储”，可以看到版本和实际使用的目录。系统盘空间有限时，建议先[把计算目录放到数据盘](../settings/index.md#把中间文件放到数据盘)，再创建 Python 环境。

端口被占用时，请先核对是否已经启动了工作台。Linux 上可以用 `BATTERYLAND_PORT=0 ./scripts/run.sh` 自动选择空闲端口。同一个持久目录一次只能由一个服务使用。

## 从另一台电脑访问

如果 BatteryLand 在 Linux 服务器上运行，保持服务器上的启动终端打开。在自己的电脑上另开终端，将下方的 `user@server` 换成 SSH 登录地址。

```bash
ssh -N -L 8000:127.0.0.1:8000 user@server
```

保持 SSH 连接，在自己的浏览器打开 `http://127.0.0.1:8000/`。第一个 `8000` 是本机端口，第二个是服务器启动窗口显示的端口。

## 通过 HTTPS 反向代理访问

在服务器上让 frp 或其他受信任的代理转发到 `127.0.0.1:8000`，保留浏览器的原始 `Host`、`Origin` 和 `Authorization`。公网入口必须使用 HTTPS。若代理设置 `X-Forwarded-Proto`，值应为 `https`。

启动时指定自己的访问域名。以下示例允许 `https://demo.example.com`。

```bash
./scripts/run.sh --allow demo.example.com
```

Windows 在 PowerShell 中执行 `.\BatteryLand.exe --allow demo.example.com`。浏览器提示登录时，输入启动终端显示的用户名和临时密码。本机访问也需要登录。密码每次启动都会改变，请勿公开终端截图或启动输出。

- 非标准端口要写完整，例如 `--allow demo.example.com:8443`。
- 优先填写实际域名。域名变化时，可用 `--allow 'frp*.com'` 匹配 `frp01.com`、`frp-demo.com` 等。星号仅匹配最左一段，无法跨过点号。
- 可以重复使用 `--allow`。未传参数时，工作台读取环境变量 `BATTERYLAND_ALLOWED_ORIGINS`，多个入口用逗号分隔。两者都未设置时仅允许本机访问。

工作台面向单用户使用。登录后可以访问数据、修改环境和启动计算，只向可信人员提供凭据。

## 准备计算环境

打开工作台后，就可以浏览文件清单和已有结果。查看电芯信号或训练模型之前，先在**运行服务的电脑上**[配置 Python 环境](../environments/index.mdx)。

- 查看曲线、建立索引和分析物理特征，需要“电芯曲线”环境。
- 训练模型时，先在“环境 → 系统资源”核对可见的 NVIDIA 显卡。服务器上的 `nvidia-smi` 可以帮助检查驱动。详见[计算设备与并行任务](../experiments/devices/index.md)。
- Windows 上如需使用 ONNX，请先确认已安装 [Visual C++ x64 运行库](https://learn.microsoft.com/zh-cn/cpp/windows/latest-supported-vc-redist)。

计划离线使用时，提前在目标电脑上准备好解释器、依赖、可信数据和所需模型。在相应功能页点击“检查环境”。断网后可以继续使用已配置好的环境。

## 停止或更新

关闭浏览器后，服务和运行中的计算仍会继续。停止前保存未提交的编辑，等需要的任务完成，再回到启动终端按 `Ctrl+C`。

更新前先停止旧服务并[备份用户库](../settings/index.md)。如果同一地址上的服务换了数据目录、程序构建或计算版本，已打开的页面会暂停提交。先另存本机文件并复制尚未保存的 YAML，再点击“重新载入”。
