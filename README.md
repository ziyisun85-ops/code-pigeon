# 飞鸽传码 · code-pigeon

在飞书里控制这台电脑上的 Claude Code。核心是开源项目 [cc-connect](https://github.com/chenhg5/cc-connect)（固定为 v1.5.5），这里只补充了配置、配对、安全检查和自检脚本。

```
手机飞书 ⇄ 飞书开放平台 ⇄（长连接，无需公网 IP）⇄ cc-connect ⇄ claude.exe ⇄ 你的代码
```

## 首次使用

```powershell
npm install
npm run setup   # 选择工作目录 → 飞书扫码建机器人 → 发消息配对
npm start       # 保持窗口打开；Ctrl+C 停止
```

配对时机器人回复“角色未授权”是正常的，回到终端输入 `y` 即可。

已有飞书应用时，用 `npm run setup -- --app cli_xxx:密钥` 绑定，并按 [飞书接入指南](https://github.com/chenhg5/cc-connect/blob/v1.5.5/docs/feishu.md) 检查权限和事件订阅。

| 命令 | 作用 |
|---|---|
| `npm run setup -- --pair` | 更换授权账号 |
| `npm run setup -- --rebind` | 重新扫码，换一个机器人 |
| `npm run autostart` | 登录 Windows 后在后台自动运行，日志在 `data/logs/` |
| `npm run autostart:off` | 停止后台运行并取消自启 |
| `npm test` | 用模拟的飞书服务做端到端自检，会消耗少量 Claude 额度 |

不要同时使用 `npm start` 和后台自启。

## 在飞书里怎么用

直接发消息就是给 Claude 下任务。需要批准时，点卡片按钮，或回复“允许”“拒绝”。

| 指令 | 作用 |
|---|---|
| `/new`、`/list`、`/switch <id>` | 新建、查看、切换会话 |
| `/dir <路径>` | 切换项目目录 |
| `/stop` | 停止当前任务 |
| `/mode` | 查看或切换权限模式 |
| `/model` | 查看或切换模型 |
| `/help` | 全部指令 |

`/list` 也会列出同一目录下在终端里创建的会话，可以切换过去接着聊。不要在两边同时操作同一个会话。

## 安全

- 能给机器人发消息的授权账号，等于能操作这台电脑。请保护好飞书账号。
- `allow_from` 为空、`*` 或未配对时，`npm start` 会拒绝启动。
- 默认每次敏感操作都要批准，即使 `~/.claude/settings.json` 里设置了 `bypassPermissions`。settings.json 中 `permissions.allow` 已放行的操作仍会直接执行。
- `/shell` 和 `/mode yolo` 会绕过逐项批准，请谨慎使用。
- `config.toml` 含应用密钥，已被 git 忽略，不要分享。
- 任务内容和 Claude 的回复会经过飞书服务器。

## 接入其他软件

钉钉、企业微信、Telegram 的示例在 `config.example.toml` 末尾，复制到 `config.toml` 并填写即可，`allow_from` 必填。只用其他软件时，删掉飞书那一段，并把 `admin_from` 改成你在该平台的用户 ID，或删除这一行。Slack、Discord、个人微信等见 [cc-connect 文档](https://github.com/chenhg5/cc-connect/tree/v1.5.5/docs)。

## 常见问题

- **机器人没反应**：确认电脑没有休眠、`npm start` 正在运行，并在飞书开放平台确认应用已发布、已订阅 `im.message.receive_v1`。
- **点按钮没反应**：在飞书开放平台的“回调配置”中添加 `card.action.trigger` 并重新发布，或直接回复“允许”。
- **移动或重装了 Claude Code**：更新 `config.toml` 中 `cmd` 的路径。
