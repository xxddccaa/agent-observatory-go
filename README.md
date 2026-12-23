# agent-observatory-go (`aobs`)

本地优先、只读、单人无登录的多 coding agent 会话观测台。采用 Go + 纯 Go SQLite（`WAL` 模式 + `zstd` 压缩原始事件）单文件二进制交付，内嵌 Vue 3 SPA。

## 支持的 Agent 数据源（严格只读）

- **Codex**（`~/.codex/sessions`）
- **Claude Code**（`~/.claude/projects`）
- **Gemini CLI**（`~/.gemini/tmp`）
- **Antigravity CLI (`agy`)**（`~/.gemini/antigravity-cli/brain`）
- **XDCode**（`~/.xdcode/sessions`、`~/.xdcode/archived_sessions`）
- **Pi**（`~/.pi/agent/sessions`）
- **DSH**（`~/.dsh/sessions`，流式解压 `session.jsonl.zstd`）
- **Generic JSONL**：通过 `AGENT_OBS_EXTRA_ROOTS="agent:/path"` 追加任意自定义目录

绝不修改、重命名或删除任何原始会话文件。

## 安装

### macOS / Linux

```sh
curl -fsSL https://raw.githubusercontent.com/xxddccaa/agent-observatory-go/main/scripts/install.sh | sh
```

校验 `checksums.txt` SHA-256 后安装 `agent-observatory` 与短命令别名 `aobs` 至 `~/.local/bin`（可通过 `AGENT_OBS_INSTALL_DIR` 或 `--version` 覆盖）。

### Windows (PowerShell)

```powershell
irm https://raw.githubusercontent.com/xxddccaa/agent-observatory-go/main/scripts/install.ps1 | iex
```

校验 SHA-256 后安装 `agent-observatory.exe` 与 `aobs.cmd` 至 `%LocalAppData%\agent-observatory\bin` 并写入用户 `PATH`。

### 升级与卸载

- **升级**：随时重新执行上面的同一条安装命令即可拉取最新 Release 并原子替换二进制文件（如后台正在运行会先优雅停机并在后台重启新版并保留原端口；Linux root 也会自动识别或通过 `--all-users` 指定重启全用户模式；不会删除 SQLite 数据目录 `~/.agent-observatory-go`）。
  ```sh
  # Linux root 全用户模式一键安装/升级（可省略 --port 以自动保留旧进程端口）
  curl -fsSL https://raw.githubusercontent.com/xxddccaa/agent-observatory-go/main/scripts/install.sh | sh -s -- --all-users --port 8125
  ```
- **卸载**：先执行 `aobs stop`，再删除安装的可执行文件及数据目录：
  ```sh
  rm -f ~/.local/bin/agent-observatory ~/.local/bin/aobs
  # 如需同时清除本地索引库（不影响各 agent 原始文件）：rm -rf ~/.agent-observatory-go
  ```

## 常用指令

安装后可直接使用短命令 `aobs`（等价于 `agent-observatory`）：

```sh
aobs                        # 后台单实例启动并自动在浏览器打开 Web UI（默认 127.0.0.1:8125）
aobs --no-open              # 仅后台启动，不自动打开浏览器
aobs --port 9123            # 精确监听 9123，占用即报错
aobs --port 0               # 让内核选择空闲端口
aobs status --json          # 查看实际端口、采集模式、运行账号和 URL
aobs stop                   # 优雅停机
aobs index --once           # 单次全量增量扫描入库并退出
aobs --foreground --no-open # 前台调试运行
aobs version                # 打印当前版本号
```

`--port` 只用于启动，接受十进制 `0..65535`，沿用 `AGENT_OBS_LISTEN` 或 `AGENT_OBS_HOST` 配置的主机。显式同时传 `--listen` 和 `--port` 会以退出码 2 报错。已有同库实例使用其他固定端口时，先 `aobs stop` 再改端口。

省略 `--port` 时，监听地址仍来自 `--listen` 或环境配置。端口被占用会探测 `/api/meta` 和服务响应头，只有数据目录、有效 UID、采集模式匹配的实例才可复用。其他服务占用时，最多向后尝试 20 个端口。

## Linux 全用户采集

**全用户模式无登录，本机其他用户也能访问所有已采集的会话。** 此模式只允许 Linux 有效 UID 0，只监听回环地址。History 的用户筛选只改变查询结果。macOS 和 Windows 使用个人模式。

以下命令假设可执行文件已由管理员安装到 `/usr/local/bin/aobs`。

```sh
sudo /usr/local/bin/aobs --all-users --port 9123 --no-open
sudo /usr/local/bin/aobs status --all-users --json
sudo /usr/local/bin/aobs stop --all-users
sudo /usr/local/bin/aobs index --all-users --once
```

- Linux 个人模式使用有效 UID 对应的账号 home。root 默认只采集 root。显式启用 `--all-users` 后，每个完整周期通过系统 `getent passwd` 重新发现账号，包括非标准 home 和不可登录账号。回退 `/etc/passwd` 时会提示 LDAP、SSSD 等目录服务的账号可能缺失。
- 相同 home 归最低 UID。`AGENT_OBS_EXTRA_ROOTS` 在全用户模式按目录实际所有者归属，无法确认时跳过。账号或目录消失后仍可在 History 查询已入库会话。未知归属显示“未识别”。
- 全用户库位于 root 账号 home 的 `.agent-observatory-go/all-users/observatory.db`。首次启动若默认目标库尚不存在，会从 root 个人库创建含已提交 WAL 数据的只读快照。迁移成功后才安装新库，原个人库可继续独立使用。
- 显式 `--data-dir` 或 `AGENT_OBS_HOME` 使用独立目录。已有库须匹配采集模式和运行 UID，无身份的旧库会被拒绝。Unix 输出目录须由运行账号所有，目录权限为 `0700`，数据库、日志和控制套接字为 `0600`。

## 本地开发与校验

```sh
go vet ./...
go test -race ./...
cd frontend && npm ci && LC_ALL=C.UTF-8 TZ=UTC npm run check && npm run build
```

从仓库根目录运行 `go test -tags=docker -count=1 -run '^TestLinuxAllUsersDocker$' -v ./internal/app` 可复验 Linux 真实账号、WAL 快照、目录拒读、动态发现和原文件哈希。默认镜像为 `ubuntu:24.04`，可用 `AGENT_OBS_LINUX_TEST_IMAGE` 指定本地 Ubuntu 镜像。

macOS 开发后一键重编、安装到 `~/.local/bin/{agent-observatory,aobs}`、重启旧守护进程并打开浏览器：

```sh
./scripts/local-mac.sh
```
