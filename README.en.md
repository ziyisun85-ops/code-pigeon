<div align="center">

# code-pigeon

**飞鸽传码**

Send a message in Feishu and put Claude Code to work on your computer.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js 18.11+](https://img.shields.io/badge/Node.js-18.11%2B-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org)
[![cc-connect v1.5.5](https://img.shields.io/badge/cc--connect-v1.5.5-orange)](https://github.com/chenhg5/cc-connect)

[简体中文](README.md) | English

</div>

---

The Chinese name is a play on 飞鸽传书, "sending letters by carrier pigeon": 飞 is also the first character of Feishu (飞书), and 码 means "code".

The core is the open-source project [cc-connect](https://github.com/chenhg5/cc-connect), pinned to v1.5.5. This repository adds scripts for configuration, pairing, safety checks, and self-testing.

```mermaid
flowchart LR
    A[Feishu on your phone] <--> B[Feishu Open Platform]
    B <-->|persistent connection| C
    subgraph PC [Your computer]
        C[cc-connect] <--> D[Claude Code] <--> E[Your code]
        C <--> F[Claude windows already open] <--> E
    end
```

## Features

- **No public IP needed**: your computer connects out to Feishu, so there is no port forwarding to set up.
- **Scan to set up**: scan a QR code with Feishu to create the bot, then send it one message to pair.
- **Asks before sensitive actions**: by default, Claude waits for your approval in the chat.
- **Only listens to you**: it refuses to start until an authorized account is set.
- **Control any window**: keep working from Feishu in any Claude Code window already open on your computer.
- **Pick up where you left off**: switch to sessions you started in the terminal in the same directory.

## Quick start

**Requirements**

- A Windows computer (other systems are untested, and the autostart script only supports Windows)
- [Node.js](https://nodejs.org) 18.11 or later
- [Claude Code](https://claude.com/claude-code), installed and logged in
- A Feishu account and the Feishu mobile app

**Install and run**

```powershell
git clone https://github.com/ziyisun85-ops/code-pigeon.git
cd code-pigeon
npm install
npm run setup   # choose a working directory → scan to create the bot → send a message to pair
npm start       # keep this window open; press Ctrl+C to stop
```

> [!NOTE]
> The setup script's prompts are in Chinese. During pairing, the bot replies "角色未授权" ("role not authorized"). This is expected. Go back to the terminal, confirm that the message came from you, and enter `y`.

**Switch the bot to English**

The bot replies in Chinese by default. After setup, change this line in `config.toml`, then restart:

```toml
language = "en"
```

<details>
<summary><b>Already have a Feishu app?</b></summary>

<br>

Bind it with the command below, then check its permissions and event subscriptions against the [Feishu guide](https://github.com/chenhg5/cc-connect/blob/v1.5.5/docs/feishu.md).

```powershell
npm run setup -- --app cli_xxx:your_app_secret
```

</details>

## Using it in Feishu

Any message you send is a task for Claude. When it needs approval, tap a button on the card, or reply `allow` or `deny`.

| Command | What it does |
|---|---|
| `/new` | Start a new session |
| `/list` | List sessions |
| `/switch <id>` | Switch to another session |
| `/dir <path>` | Change the project directory |
| `/stop` | Stop the current task |
| `/mode` | View or change the permission mode |
| `/model` | View or change the model |
| `/help` | Show all commands |

`/list` also shows sessions you started in the terminal in the same directory. Do not use the same session from both places at once.

### Control windows already open on your computer

Send `窗口` ("window") or `/win` in Feishu to list every open Claude Code window, in any directory. Replies are in Chinese.

| Send | What it does |
|---|---|
| `/win` | List windows and their status |
| `/win 2` | Control window 2; your messages now go to it |
| `/win screen` | Show what is on the window's screen |
| `/win key down enter` | Press keys, for menus |
| `/win stop` | Interrupt what the window is doing |
| `/win exit` | Go back to the bot's own session; the window keeps running |

- When a window needs approval, you get its screen. Reply with an option number, `allow`, or `deny`.
- Tasks longer than 30 seconds are sent to you when they finish. While you control a window, tasks started at the computer are reported too.
- `/new` and `/switch` do not affect the window you control; send `/win exit` first. Scheduled tasks that fire meanwhile also go to the window.
- Only Claude Code in a Windows terminal is supported, not IDE extension panels. Windows running as administrator cannot be controlled.
- With `/win`, cc-connect first says that it is forwarding an unknown command. This is expected; `窗口` avoids it.
- Upgrading: run `npm run setup` once, then restart `npm start`.

## Scripts

| Command | What it does |
|---|---|
| `npm start` | Run in the current window |
| `npm run setup -- --pair` | Change the authorized account |
| `npm run setup -- --rebind` | Scan again to use a different bot |
| `npm run autostart` | Run in the background whenever you log in to Windows; logs are in `data/logs/` |
| `npm run autostart:off` | Stop the background process and turn off autostart |
| `npm test` | Run an end-to-end self-test against a mock Feishu server; uses a small amount of your Claude quota |

Do not use `npm start` and autostart at the same time.

## Security

> [!WARNING]
> An authorized account that can message the bot can control this computer. Keep your Feishu account secure.

- `npm start` refuses to run if `allow_from` is empty, set to `*`, or not yet paired.
- Every sensitive action needs approval by default, even if `~/.claude/settings.json` sets `bypassPermissions`. Actions already allowed by `permissions.allow` in that file still run without asking.
- A window you control keeps its own permission mode. If it runs in `bypassPermissions`, tasks sent from Feishu do not ask for approval either. Only users in `admin_from` can control windows.
- `/shell` and `/mode yolo` bypass per-action approval. Use them with care.
- `config.toml` contains your app secret. Git ignores it; do not share it.
- Your tasks and Claude's replies pass through Feishu's servers.

## Other chat apps

There are examples for DingTalk, WeCom, and Telegram at the end of [`config.example.toml`](config.example.toml). Copy one into `config.toml` and fill it in. `allow_from` is required.

If you are not using Feishu at all, delete the Feishu section and either set `admin_from` to your user ID on the other platform or remove that line (which disables window control). For Slack, Discord, personal WeChat, and others, see the [cc-connect docs](https://github.com/chenhg5/cc-connect/tree/v1.5.5/docs).

## Troubleshooting

<details>
<summary><b>The bot does not respond</b></summary>

<br>

Make sure the computer is awake and `npm start` is running. In the Feishu Open Platform, check that the app is published and subscribed to `im.message.receive_v1`.

</details>

<details>
<summary><b>The card buttons do nothing</b></summary>

<br>

In the Feishu Open Platform, add `card.action.trigger` under the callback settings ("回调配置") and publish the app again. You can also just reply `allow`.

</details>

<details>
<summary><b>You moved or reinstalled Claude Code</b></summary>

<br>

Update the path in `cmd` in `config.toml`.

</details>

## Credits and license

Thanks to [cc-connect](https://github.com/chenhg5/cc-connect) for the core functionality. This project is released under the [MIT License](LICENSE).
