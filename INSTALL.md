# 安装说明：远程工作区（WSL 与 SSH）

本文是**给别人安装**用的说明。装好后，「添加工作区」对话框会多出 `本地目录 / WSL 子系统 / SSH 远程` 三个标签页，并新增 `remote_exec`、`remote_workspace` 两个工具。

- 仓库：<https://github.com/baozinihao/dsh-remote-workspaces>
- 插件包名：`dsh-remote-workspaces`

---

## 1. 环境要求

| 项目 | 要求 |
| --- | --- |
| DeepSeek Harness | 0.2.2-rc.5 及以上（`<0.4.0`，已适配 0.3.0-rc.1 及之后的 0.3.x），Desktop 或 Web 均可 |
| 操作系统 | Windows（WSL 与 OpenSSH 都是系统组件）；macOS/Linux 上插件可安装，但 WSL 标签页无内容 |
| WSL 工作区 | 已安装 WSL，且至少有一个发行版（`wsl -l -q` 能列出） |
| SSH 工作区 | 系统自带 `ssh.exe`；用密钥或 ssh-agent 免交互登录（不会弹密码框） |
| SSH 工作区的文件读写 | 本机已有该远程目录的挂载点（sshfs-win 盘符 / WSL 内 sshfs / 共享盘）。没有挂载点时仍可用 `remote_exec` 在远端操作，但应用内文件树看不到远程内容 |

---

## 2. 安装

### 方式 A：从 GitHub 仓库安装（最快拿到最新代码）

**设置 → 插件 → 添加插件**，填入仓库地址：

```
https://github.com/baozinihao/dsh-remote-workspaces
```

安装完成后确认插件为**已启用**。该方式由客户端的包管理器直接从 GitHub 拉取仓库内容。

> 需要目标机器能访问 GitHub；访问不到时用方式 B/C。

### 方式 B：安装 tgz 包（离线/内网分发推荐）

1. 从仓库的 **Releases** 下载 `dsh-remote-workspaces-<版本>.tgz`（或用方式 E 自行打包），
   拷到目标机器任意位置，例如 `C:\Users\<你>\Downloads\`。
2. **设置 → 插件 → 添加插件**，填 tgz 的绝对路径：

   ```
   C:\Users\<你>\Downloads\dsh-remote-workspaces-1.0.1.tgz
   ```

   若界面不接受纯路径，可加 `file:` 前缀：

   ```
   file:C:\Users\<你>\Downloads\dsh-remote-workspaces-1.0.1.tgz
   ```

3. 确认安装并启用。

### 方式 C：安装本地目录（适合拿到源码、需要改代码的人）

1. 把整个仓库目录拷到目标机器，例如 `D:\plugins\dsh-remote-workspaces`。
2. **设置 → 插件 → 添加插件**，填该目录的绝对路径：

   ```
   D:\plugins\dsh-remote-workspaces
   ```

3. 安装并启用。

> 目录安装是软链接：之后修改目录里的文件立即生效，适合开发调试；分发给别人请用方式 A 或 B。

### 方式 D：让客户端里的 agent 安装

在 DSH 会话里对 agent 说：

> 从 `https://github.com/baozinihao/dsh-remote-workspaces` 安装并启用插件

agent 会调用 `plugin_manager` 的 `install_bundle` 完成安装（也可把该命令的 target 换成上文的 tgz 路径或目录路径）。

### 方式 E：自行打包

```powershell
git clone https://github.com/baozinihao/dsh-remote-workspaces
cd dsh-remote-workspaces
npm pack --pack-destination dist   # 产物：dist/dsh-remote-workspaces-<版本>.tgz
```

---

## 3. 确认安装成功

1. **设置 → 插件** 列表里出现「**远程工作区（WSL 与 SSH）**」，状态为已启用。
2. 侧栏「工作区」右侧点 **+**，或按 **Ctrl+O**，弹出「添加工作区」对话框，顶部有三个标签页：`本地目录`、`WSL 子系统`、`SSH 远程`。
3. 会话里问 agent「列出可用的远程目标」，应返回 WSL 发行版与 `~/.ssh/config` 里的主机列表（说明 `remote_workspace` 工具已就绪）。

> 如果仍看到出厂的「选择工作区目录」浏览对话框，先确认插件已启用，再重启客户端（客户端插件在页面加载时装配）。

---

## 4. 第一次使用

### WSL 工作区

1. **+** → `WSL 子系统` → 选择发行版（如 `Ubuntu`）；
2. 目录列表从发行版的用户主目录开始，逐级进入项目目录；
3. 点「添加此目录」。

登记出来的工作区路径形如：

```
\\wsl.localhost\Ubuntu\home\alex\my-project
```

它是真实存在的本机目录，文件树、`read`/`write`/`edit`/`glob`/`grep` 全部照常。**运行 Linux 命令请让 agent 使用 `remote_exec`**（Windows 的 `pwsh` 跑不了 Linux 工具链）：

```
remote_exec({ command: "npm test" })
```

### SSH 工作区

1. **+** → `SSH 远程`；
2. 从下拉里选 `~/.ssh/config` 的主机（例如 `build-box`），或手输 `user@host:port`；状态行会显示「连接正常（Linux）」或具体失败原因；
3. 浏览远程目录，确认项目位置；
4. 在「本地挂载点（可选）」里填本机已挂载该远程目录的路径（如 `Z:\`），点「添加此目录」。

没有挂载时，对话框会提示先挂载，并给出两种做法：

- Windows：安装 [sshfs-win](https://github.com/winfsp/sshfs-win)（需先装 WinFsp），把 `user@host:/path` 映射成盘符；
- WSL：在发行版里 `sudo apt-get install -y sshfs`，把远程目录挂到 `/mnt/...`，然后在对话框里填 `\\wsl.localhost\<发行版>\mnt\...`。

挂载完成后，工作区与普通本地目录一样读写；插件会把「挂载点 → SSH 目标 + 远程路径」记在 `$DSH_HOME\remote-workspaces\state.json`，`remote_exec` 会自动用正确的远程根目录。

---

## 5. 卸载与还原

**设置 → 插件 → 远程工作区（WSL 与 SSH）→ 卸载**（或禁用）。

- 禁用：对话框还原为出厂的目录选择流程，`remote_exec` / `remote_workspace` 工具消失；
- 已登记的 `\\wsl.localhost\…` 工作区**仍然有效**（它们是普通工作区，不依赖本插件）；
- 卸载不会卸载外部挂载点，也不会删除工作区登记；需要时在侧栏工作区上右键删除；
- `$DSH_HOME\remote-workspaces\state.json` 可手工删除，只影响 SSH 挂载映射。

---

## 6. 常见问题

**Q：对话框没有 WSL 标签页内容 / 提示没有发行版**
`wsl -l -q` 在 PowerShell 里应能列出名字。没装 WSL 时该页保持空列表，本地目录与 SSH 不受影响。

**Q：SSH 连接失败**
插件用 `ssh.exe` 且带 `BatchMode=yes`（不会提示输入密码）。请先在本机验证：

```
ssh -o BatchMode=yes <目标> "uname -s"
```

能返回 `Linux` 才会被插件接受。失败常见原因：未放公钥、私钥有口令但未启动 ssh-agent、首次连接的 known_hosts 确认（插件已允许自动接受新主机）。

**Q：SSH 页能浏览，但添加时报「没有本地挂载点」**
这是设计上的保护：DSH 的工作区必须是本机可读的目录，插件不会登记一个看不见文件的工作区。按上一节挂载后再添加。

**Q：直接访问 `http://127.0.0.1:<端口>/remote-workspaces/state` 返回 401/403**
正常。该路由只接受页面自身的浏览器会话（Connection 校验 Host/Origin 与会话凭证），不对外网开放。

**Q：WSL 工作区里 agent 直接跑 `npm test` 报错**
命令落在 Windows 侧。请让 agent 用 `remote_exec`，或明确要求「在 WSL 里执行」。

**Q：公司电脑不能连外网**
方式 B/C/E 都不需要外网；只有方式 A（GitHub）需要。插件运行时不访问网络，只调用本机 `wsl.exe` / `ssh.exe`。

---

## 7. 给维护者

发布新版本：

```powershell
# 1. 改 package.json 的 version
# 2. 打包并核对内容
npm pack --pack-destination dist
tar -tf dist/dsh-remote-workspaces-<版本>.tgz
# 3. 把 tgz 上传到 GitHub Releases，并把 sha256 写进 Release 说明
Get-FileHash dist/dsh-remote-workspaces-<版本>.tgz -Algorithm SHA256
```

包内应包含：`package.json`、`cordis.patch.yml`、`index.js`、`client.js`、`lib/*.js`、`locale/{zh,en}.json`、`icon.svg`、`README.md`、`INSTALL.md`。
包名与 `client.js` 里 `window.__ModuleLoader__.load({ id })` 必须一致，否则客户端模块不会被装配。
