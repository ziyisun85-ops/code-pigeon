<div align="center">

# 飞鸽传码

**code-pigeon**

在飞书里发句话，让电脑上的 Claude Code 开始干活。

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js 18.11+](https://img.shields.io/badge/Node.js-18.11%2B-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org)
[![cc-connect v1.5.5](https://img.shields.io/badge/cc--connect-v1.5.5-orange)](https://github.com/chenhg5/cc-connect)

简体中文 | [English](README.en.md)

</div>

---

核心是开源项目 [cc-connect](https://github.com/chenhg5/cc-connect)（固定为 v1.5.5），这里补充了配置、配对、安全检查和自检脚本。

```mermaid
flowchart LR
    A[手机飞书] <--> B[飞书开放平台]
    B <-->|长连接| C
    subgraph PC [你的电脑]
        C[cc-connect] <--> D[Claude Code] <--> E[你的代码]
        C <--> F[已经打开的 Claude 窗口] <--> E
    end
```

## 特点

- **不需要公网 IP**：电脑主动连接飞书，不用配置端口转发。
- **扫码就能用**：用飞书扫码创建机器人，再发一条消息完成配对。
- **敏感操作先问你**：默认在聊天里等你批准，再执行。
- **只听你的**：没有设置授权账号时，程序会拒绝启动。
- **控制任意窗口**：电脑上已经打开的 Claude Code 窗口，都可以在飞书里接着操作。
- **接着聊**：可以切换到同一目录下在终端里创建的会话。

## 快速开始

**准备工作**

- Windows 电脑（其他系统未经测试，开机自启脚本只支持 Windows）
- [Node.js](https://nodejs.org) 18.11 或更高版本
- 已安装并登录的 [Claude Code](https://claude.com/claude-code)
- 飞书账号和飞书手机 App

**安装并启动**

```powershell
git clone https://github.com/ziyisun85-ops/code-pigeon.git
cd code-pigeon
npm install
npm run setup   # 选择工作目录 → 飞书扫码建机器人 → 发消息配对
npm start       # 保持窗口打开；Ctrl+C 停止
```

> [!NOTE]
> 配对时机器人回复“角色未授权”是正常的，回到终端确认是你本人发的消息，输入 `y` 即可。

<details>
<summary><b>已经有飞书应用？</b></summary>

<br>

用下面的命令绑定，并按 [飞书接入指南](https://github.com/chenhg5/cc-connect/blob/v1.5.5/docs/feishu.md) 检查权限和事件订阅。

```powershell
npm run setup -- --app cli_xxx:密钥
```

</details>

## 在飞书里怎么用

直接发消息就是给 Claude 下任务。需要批准时，点卡片按钮，或回复“允许”“拒绝”。

| 指令 | 作用 |
|---|---|
| `/new` | 新建会话 |
| `/list` | 查看会话 |
| `/switch <id>` | 切换会话 |
| `/dir <路径>` | 切换项目目录 |
| `/stop` | 停止当前任务 |
| `/mode` | 查看或切换权限模式 |
| `/model` | 查看或切换模型 |
| `/help` | 查看全部指令 |

`/list` 也会列出同一目录下在终端里创建的会话。不要在两边同时操作同一个会话。

### 控制电脑上已经打开的窗口

在飞书里发送 `窗口`，会列出电脑上所有打开的 Claude Code 窗口，不限目录。

| 发送 | 作用 |
|---|---|
| `窗口` | 列出窗口和状态 |
| `窗口 2` | 开始控制 2 号窗口，之后的消息都发给它 |
| `窗口 屏幕` | 查看窗口当前画面 |
| `窗口 按键 下 回车` | 发送按键，用来操作菜单 |
| `窗口 停止` | 中断窗口正在做的事 |
| `窗口 退出` | 回到机器人自己的会话，窗口继续运行 |

- 窗口需要批准时，会把画面发给你，回复选项数字，或“允许”“拒绝”。
- 超过 30 秒的任务，完成后会自动发给你。控制期间，在电脑上发起的任务完成后也会通知。
- `/new`、`/switch` 不影响正在控制的窗口，要先发送 `窗口 退出`。控制期间触发的定时任务也会发给窗口。
- 只支持 Windows 终端里的 Claude Code，不支持 IDE 扩展面板。以管理员身份运行的窗口无法控制。
- 从旧版本升级：运行一次 `npm run setup`，再重启 `npm start`。

## 常用命令

| 命令 | 作用 |
|---|---|
| `npm start` | 在当前窗口运行 |
| `npm run setup -- --pair` | 更换授权账号 |
| `npm run setup -- --rebind` | 重新扫码，换一个机器人 |
| `npm run autostart` | 登录 Windows 后在后台自动运行，日志在 `data/logs/` |
| `npm run autostart:off` | 停止后台运行并取消自启 |
| `npm test` | 用模拟的飞书服务做端到端自检，会消耗少量 Claude 额度 |

不要同时使用 `npm start` 和后台自启。

## 安全

> [!WARNING]
> 能给机器人发消息的授权账号，等于能操作这台电脑。请保护好飞书账号。

- `allow_from` 为空、`*` 或未配对时，`npm start` 会拒绝启动。
- 默认每次敏感操作都要批准，即使 `~/.claude/settings.json` 里设置了 `bypassPermissions`。settings.json 中 `permissions.allow` 已放行的操作仍会直接执行。
- 控制窗口时，沿用窗口自己的权限模式。窗口如果是 `bypassPermissions`，从飞书发去的任务也不会请求批准。只有 `admin_from` 中的用户可以控制窗口。
- `/shell` 和 `/mode yolo` 会绕过逐项批准，请谨慎使用。
- `config.toml` 含应用密钥，已被 git 忽略，不要分享。
- 任务内容和 Claude 的回复会经过飞书服务器。

## 接入其他软件

钉钉、企业微信、Telegram 的示例在 [`config.example.toml`](config.example.toml) 末尾，复制到 `config.toml` 并填写即可，`allow_from` 必填。

只用其他软件时，删掉飞书那一段，并把 `admin_from` 改成你在该平台的用户 ID，或删除这一行（删除后不能控制窗口）。Slack、Discord、个人微信等见 [cc-connect 文档](https://github.com/chenhg5/cc-connect/tree/v1.5.5/docs)。

## 常见问题

<details>
<summary><b>机器人没反应</b></summary>

<br>

确认电脑没有休眠、`npm start` 正在运行，并在飞书开放平台确认应用已发布、已订阅 `im.message.receive_v1`。

</details>

<details>
<summary><b>点按钮没反应</b></summary>

<br>

在飞书开放平台的“回调配置”中添加 `card.action.trigger` 并重新发布，或直接回复“允许”。

</details>

<details>
<summary><b>移动或重装了 Claude Code</b></summary>

<br>

更新 `config.toml` 中 `cmd` 的路径。

</details>

## 致谢与许可

感谢 [cc-connect](https://github.com/chenhg5/cc-connect) 提供核心能力。本项目使用 [MIT 许可证](LICENSE)。
