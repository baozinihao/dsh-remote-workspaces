# 远程工作区（WSL 与 SSH）

给「添加工作区」补上远程目录：WSL 子系统里的 Linux 项目，以及 SSH 主机上的项目。插件同时提供一个能在发行版内或通过 SSH 执行命令的工具，让会话在远程项目里真正跑得动。

> 安装、启用、卸载与常见问题见 [INSTALL.md](INSTALL.md)。可直接用仓库地址安装：`https://github.com/baozinihao/dsh-remote-workspaces`，也可从 Releases 下载 tgz。

## 界面入口

侧栏「工作区」右侧的「+」按钮、空白会话里的工作区选择器、`Ctrl+O`（`workspace.add` 快捷键）都会打开同一个「添加工作区」对话框，现在它有三个标签页：

| 标签页 | 做什么 |
| --- | --- |
| 本地目录 | 浏览本机目录，或用「选择本机目录…」调用系统目录选择器 |
| WSL 子系统 | 选择发行版，直接浏览并进入 Linux 目录（`/home/<用户>/项目`） |
| SSH 远程 | 从 `~/.ssh/config` 选主机（也可手输 `user@host:port`），连接成功后浏览远程目录 |

## WSL 工作区

选中的 Linux 目录会以 Windows 规范路径登记成**普通工作区**：

```
\\wsl.localhost\Ubuntu\home\alex\my-project
```

它就是一个真实存在的本机目录，因此文件树、`read`/`write`/`edit`/`glob`/`grep` 全部照常工作，会话也按普通工作区挂载、改名、删除。区别只在命令：Windows 的 `pwsh` 跑不了 Linux 工具链，所以这类工作区里应当用 `remote_exec` 把命令交给发行版执行。

## SSH 工作区

SSH 目录本身没有本机路径。插件做两件事：

1. 通过 SSH 浏览远程目录，确认目标存在、可访问；
2. 登记工作区时使用**本机已有的挂载点**（`sshfs-win` 映射出来的盘符、WSL 里的 `sshfs` 挂载、或任何共享盘），并把「挂载点 → SSH 目标 + 远程路径」记下来（`$DSH_HOME/remote-workspaces/state.json`），供 `remote_exec` 反查远程根目录。

没有挂载点时不会登记一个空壳工作区，而是提示「先挂载再添加」；远程目录本身仍然可以用 `remote_exec` 直接操作。

## 工具

### `remote_exec`

在 WSL 发行版或 SSH 主机上执行 POSIX 命令，工作目录默认为当前会话目录所映射到的远程根目录。

- `\\wsl.localhost\…` 工作区里自动识别发行版：`remote_exec({ command: "npm test" })`。
- SSH 场景显式给目标：`remote_exec({ command: "make", target: "ssh:build-box" })`。
- 目标写法：`wsl`、`wsl:<发行版>`、`ssh`、`ssh:<别名或 user@host>`；省略时按会话目录推断。
- 输出带退出码；`wsl.exe` 自身的主机告警（例如 localhost 代理提示）会被过滤。

### `remote_workspace`

- `targets`：列出 WSL 发行版、`~/.ssh/config` 里的目标、已登记的挂载映射。
- `browse`：列出一个远程目录。
- `add`：登记一个远程工作区，与对话框走同一套 Host 逻辑。

## 要求与限制

- WSL 工作区需要 WSL 已安装并至少有一个发行版；登记与浏览时发行版要处于可启动状态。
- SSH 需要 Windows 自带的 `ssh.exe`，并使用密钥或 `ssh-agent` 免交互登录（命令以 `BatchMode=yes` 运行，不会弹密码提示）。
- SSH 工作区的文件读写依赖本机挂载；没有挂载点时只能用 `remote_exec` 在远端操作，应用内的文件树不会显示远程内容。
- 删除工作区不会卸载或清理外部挂载点，插件不保存密码或私钥。
- 浏览与挂载映射只走本机回环：插件的 HTTP 路由先经 Connection 的 Host/Origin 与浏览器会话校验，非本机会话返回 401/403。

## 关闭插件后

对话框恢复为出厂的单目录选择流程，`remote_exec` / `remote_workspace` 工具消失；已登记的工作区（包括 `\\wsl.localhost\…` 工作区）仍然有效，因为它们是普通工作区，不依赖本插件。
