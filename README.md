# Concorde（协和）

Concorde 是按项目组织的桌面工作台。选择文件夹，在同一项目下创建多个独立主会话，各自选择主模型、执行器模型和访问模式。

## Windows 桌面

1. 运行 `dist/desktop/Concorde-win-x64-<版本>.exe` 安装桌面应用。安装包已包含同版本的本机 Core。
2. 选择项目文件夹，在「设置」→「提供商」中连接模型服务。使用「自定义模型提供商」时，填写服务的 API 协议、含版本路径的基础地址和模型 ID，每行一个。
3. 为项目创建会话，选择主模型和访问模式。「执行器模型」可以选「与主模型相同」，也可以指定另一模型。同一项目下的每个主会话都能单独设置。

在桌面应用菜单中打开「帮助」→「Concorde 文档」，可离线查阅本指南。独立 Core 压缩包的根目录也附有 `README.md`。

- **主 Agent** 可以读文件、在线搜索、派发、跟进、中断及检查直属执行器。检查记录包含工具参数、输出、错误和附件。支持图像输入的模型可以看到原始截图。
- **工作区修改** 允许执行器读写所选文件夹、操作独立浏览器。每次运行命令，用户先看到命令并批准，再由 Core 在操作系统隔离环境中执行。Windows 使用 MXC，Linux 使用命名空间隔离。
- **完全访问执行器** 使用 Core 所在系统账户的权限，命令直接运行。两种执行器均没有专用在线搜索工具，也无法继续派生 Agent。浏览器可以正常联网。Windows 使用已安装的 Edge 或 Chromium，可通过 `CONCORDE_BROWSER_EXECUTABLE` 指定路径。
- **设置** 支持 Chat Completions、Responses、Messages 与 generateContent 协议，可指定自定义地址、模型 ID 和凭据。搜索可选受支持模型的原生搜索、独立搜索服务、自建 SearXNG（需开启 JSON 输出）。添加 stdio 或远端 HTTP MCP 后，可逐工具指定角色和权限。远端 MCP 服务在它自己的主机上运行。
- 连接另一台机器上的 Core 后，项目选择器浏览远端文件夹。项目文件、命令、浏览器、模型凭据与会话历史均位于 Core 主机。

在会话顶部选择 **执行轨迹**，可以同时查看主会话及其直属执行器的记录，也可以按会话筛选。顶部三行色带分别表示输入、模型和工具。默认按事件先后排列，切换到 **实际用时** 后，共用时间刻度可显示调用重叠和等待间隔。没有结束记录的调用只标出起点。点击色带或事件行可查看消息、工具参数、结果、错误和记录时间；搜索框也能查找已加载的参数与结果。长会话可加载更早事件，列表支持方向键切换。

## 独立 Core 与 API

解压 `dist/core/Concorde-core-windows-x64-<版本>.zip`，保持 `concorde.exe` 和 `sandbox` 同目录。在解压目录中运行：

```powershell
.\concorde.exe serve --hostname 127.0.0.1 --port 4096
```

默认构建的 Windows Core 内置浏览器界面。启动后在浏览器打开 `http://127.0.0.1:4096/` 即可连接。

启动时若未设置密码，Core 会显示自动生成的密码。在第二个 PowerShell 终端输入该密码，再连接服务。

```powershell
$secret = Read-Host 'Core 密码' -AsSecureString
$env:CONCORDE_PASSWORD = [Net.NetworkCredential]::new('', $secret).Password
.\concorde.exe api --server http://127.0.0.1:4096 GET /api/info
.\concorde.exe api --server http://127.0.0.1:4096 GET /api/session
```

这里的**接口是 Web API**。桌面、CLI 和其他程序通过 TCP 连接 Core，用 HTTP 收发 JSON。`/openapi.json` 列出操作和数据结构，`GET /api/event` 使用 SSE 持续推送事件。API 无需浏览器窗口。

例如，`POST /api/session` 接受 `{"title":"实现","location":{"directory":"C:\\Projects\\example"}}`。目录须在 Core 主机上存在。省略会话配置时使用工作区模式。显式设置时，`concorde` 同时接受 `access` 和 `workerModel`，后者形如 `{"providerID":"local","id":"worker"}`。

从响应的 `data.id` 取出会话 ID，调用 `POST /api/session/{id}/prompt`，请求体为 `{"text":"检查项目并分派任务"}`。该请求在消息入队时返回。订阅事件可跟踪执行进度，再用 `GET /api/session/{id}/message` 读取对话记录。

更新会话时，`PATCH /api/session/{id}` 中的 `concorde` 会整体替换原设置。省略 `workerModel` 会让执行器恢复跟随主模型。

**跨机器使用**时，在 Core 和管理 CLI 的环境中设置 `CONCORDE_PASSWORD`。可使用 SSH 转发（如 `ssh -L 54096:127.0.0.1:4096 user@core-host`），或在 Core 前配置 HTTPS 反向代理。HTTP Basic 管理用户名为 `opencode`。每台配对设备持有独立凭据。

```powershell
.\concorde.exe pair --server http://127.0.0.1:4096 --url https://core.example.org
.\concorde.exe pair --server http://127.0.0.1:4096 --list
$clientId = Read-Host '要撤销的设备 ID'
.\concorde.exe pair --server http://127.0.0.1:4096 --revoke $clientId
```

将链接粘贴到另一台设备的连接界面。链接可使用一次，有效期为 5 分钟。使用上面的 SSH 转发时，保持隧道开启，并将 `--url` 设为客户端能够访问的 `http://127.0.0.1:54096`。反向代理则填写代理的 HTTPS 地址。

配对后设备凭据有效期为 30 天。`--list` 返回已配对设备的 ID，将要移除的 ID 传给 `--revoke` 即可撤销访问，活动的 SSE 订阅也会结束。凭据到期，或更换管理员密码、Core 监听地址、端口或状态目录后，需重新配对。

## Linux Core 与 Docker

Linux x64 的 Actions 制品包含 `concorde-server` 和 `concorde-desktop` 的 DEB、RPM。Debian 使用 `sudo apt install ./concorde-server_*.deb ./concorde-desktop_*.deb`，Fedora 使用 `sudo dnf install ./concorde-server-*.rpm ./concorde-desktop-*.rpm`。只运行服务时，可单独安装服务包。升级桌面时，将同版本的两个包交给包管理器完成同一事务。

管理员用 `sudo systemctl enable --now concorde` 启用服务。Core 默认监听 `127.0.0.1:4096`，以专用 `concorde` 账户运行。项目应位于该账户可访问的目录下。服务配置和管理员凭据位于 `/etc/concorde/`，状态和默认项目目录位于 `/var/lib/concorde/`。用以下命令签发一次性配对链接，再在桌面连接界面粘贴链接。

```sh
sudo sh -c 'set -a; . /etc/concorde/server.env; exec concorde pair --server http://127.0.0.1:4096'
```

在仓库根目录执行。示例使用独立容器卷，工作目录为 `/projects`。

```sh
version=$(cat packaging/VERSION)
docker build -t "concorde-core:$version" .
docker run --rm --name concorde --cap-drop=ALL --security-opt=no-new-privileges \
  --security-opt=seccomp=./packaging/linux/seccomp.json \
  -p 127.0.0.1:4096:4096 -e CONCORDE_PASSWORD \
  -v concorde-projects:/projects -v concorde-home:/home/concorde "concorde-core:$version"
```

容器使用 UID 10001，内置 Chromium。随附的 seccomp 配置允许工作区隔离和浏览器沙箱所需的系统调用。宿主内核需支持非特权用户命名空间。绑定宿主目录时，须让 UID 10001 能访问项目目录，并能写入映射到 `/home/concorde` 的数据目录。

Linux x64 的独立压缩包位于 `dist/core/Concorde-core-linux-x64-<版本>.tar.gz`。解压后保留 `concorde` 与 `sandbox/` 的相对位置，运行 `./concorde serve --hostname 127.0.0.1 --port 4096`。Debian 12 工作区 Shell 需要 `bubblewrap` 和 `libssl3`，后者提供 `libssl.so.3` 和 `libcrypto.so.3`。完整运行环境还需要 Chromium、Git、ripgrep 和系统 CA。使用以下命令直接导出压缩包。

```sh
bun run build:product linux
```

## 从源码构建

Windows 使用 Bun 1.4.4、Node.js 和 Python 3。从仓库根目录运行以下命令，一次编译生成同版本的独立 Core ZIP 和桌面安装包。

```powershell
bun run build:product windows
```

如需纯 API Core，运行 `bun run build:product windows --skip-web-ui`。该选项同时适用于 ZIP 内和桌面安装包内的 Core。同版本、同目标的产物由最后一次成功构建更新，其他版本可以并存。

默认目标为 x64。可用 `OPENCODE_TARGET=windows-arm64` 或 `linux-arm64` 指定对应目标。默认版本来自 `packaging/VERSION`。用 `OPENCODE_VERSION` 覆盖一键构建版本，直接构建镜像时传入 `--build-arg OPENCODE_VERSION=<版本>`。一键构建兼容旧变量 `CONCORDE_CORE_VERSION` 和 `CONCORDE_DESKTOP_VERSION`，同时设置的版本值必须一致。

产品包写入 `dist/core/` 和 `dist/desktop/`。`bun run pack` 将工作区 npm 包和 CLI 归档分别写入 `dist/npm/` 和 `dist/archives/`，运行前需用相同的 `OPENCODE_VERSION` 编译要打包的 CLI 目标。构建成功后会清理本轮中间文件。构建失败时会打印 `.cache/build/` 下的诊断目录，并保留之前的交付物。

本项目从 MIT 许可的上游 v2.4.3 源码演进，基线提交为 `4e517ca4987fd57daffef1b47dd16c31c165b114`。版权说明见 `LICENSE`，依赖保留各自许可证。
