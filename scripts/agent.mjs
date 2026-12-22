// 位于 cc-connect 和 Claude Code 之间，由 config.toml 的 cmd 启动。
// 平时原样转发；用户在聊天里选中某个窗口后，消息改为输入到那个窗口，并把窗口的回复发回聊天。
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR } from "./lib.mjs";
import { callConsole, cleanText, listWindows, sameWindow, TranscriptFollower, trimScreen } from "./windows.mjs";

const POLL_MS = 500;
// cc-connect 在一轮结束前会让后续消息排队，所以长任务要先结束这一轮，完成后再主动推送。
const HOLD_MS = Number(process.env.CODE_PIGEON_HOLD_MS) || 30000;
const QUIET_MS = 8000;

const [claudeCmd, ...claudeArgs] = process.argv.slice(2);
const sessionKey = process.env.CC_SESSION_KEY ?? "";
const stateFile = path.join(
  process.env.CC_DATA_DIR || DATA_DIR, "windows",
  `${crypto.createHash("sha256").update(`${process.env.CC_PROJECT}\n${sessionKey}`).digest("hex").slice(0, 16)}.json`,
);

const KEY_NAMES = {
  回车: "enter", 确认: "enter", 取消: "esc", 上: "up", 下: "down", 左: "left", 右: "right", 空格: "space",
  enter: "enter", esc: "esc", tab: "tab", space: "space", up: "up", down: "down", left: "left", right: "right",
};
const STATUS = { busy: "运行中", idle: "空闲", waiting: "等你处理" };
const HELP = [
  "`窗口`：列出电脑上打开的 Claude 窗口",
  "`窗口 2`：开始控制 2 号窗口，之后的消息都会发给它",
  "`窗口 屏幕`：查看窗口当前画面",
  "`窗口 按键 下 回车`：发送按键（上下左右、回车、esc、tab、空格、数字或字母）",
  "`窗口 停止`：中断窗口正在做的事",
  "`窗口 退出`：不再控制窗口，回到机器人自己的会话",
].join("\n");

// ---- 转发给真正的 Claude ----

let claude;
let pendingSettings;

function writeLine(line) {
  process.stdout.write(line);
  process.stdout.write("\n");
}

function startClaude() {
  claude = spawn(claudeCmd, claudeArgs, { stdio: ["pipe", "pipe", "inherit"], windowsHide: true });
  let rest = Buffer.alloc(0);
  // 按整行转发，避免和窗口消息混在同一行。
  claude.stdout.on("data", (chunk) => {
    const data = Buffer.concat([rest, chunk]);
    const end = data.lastIndexOf(10) + 1;
    rest = data.subarray(end);
    if (end > 0) process.stdout.write(data.subarray(0, end));
  });
  claude.stdin.on("error", () => {});
  claude.on("error", (error) => {
    console.error(`无法启动 Claude Code：${error.message}`);
    process.exit(1);
  });
  claude.on("close", (code) => process.exit(code ?? 1));
  if (pendingSettings) claude.stdin.write(`${pendingSettings}\n`);
}

function forward(line) {
  if (!claude) startClaude();
  claude.stdin.write(`${line}\n`);
}

function reply(text, subtype = "success") {
  writeLine(JSON.stringify({ type: "result", subtype, is_error: false, result: text }));
}

// ---- 窗口控制 ----

function loadState() {
  try {
    return JSON.parse(fs.readFileSync(stateFile, "utf8"));
  } catch {
    return {};
  }
}

const state = loadState();
let follower;
let turn;
let reportedAt = 0;

function saveState() {
  fs.mkdirSync(path.dirname(stateFile), { recursive: true });
  fs.writeFileSync(stateFile, JSON.stringify(state));
}

const reference = ({ pid, procStart, name }) => ({ pid, procStart, name });
const title = (window) => `🖥 **${window.name ?? path.basename(window.cwd)}**`;
const findAttached = () => state.attached && listWindows().find((window) => sameWindow(window, state.attached));

function detach() {
  delete state.attached;
  follower = undefined;
  turn = undefined;
  saveState();
}

function isAdmin() {
  let admins = {};
  try {
    admins = JSON.parse(process.env.CODE_PIGEON_ADMINS ?? "{}");
  } catch {}
  const user = sessionKey.split(":").pop();
  return Boolean(user) && (admins[process.env.CC_PROJECT] ?? "").split(",").map((id) => id.trim()).includes(user);
}

async function screenBlock(window) {
  const { screen } = await callConsole(window, "screen");
  return `\`\`\`\n${trimScreen(screen)}\n\`\`\``;
}

async function waitingMessage(window) {
  reportedAt = window.statusUpdatedAt;
  const hint = window.waitingFor === "permission prompt"
    ? "窗口在等你批准。回复选项数字，或回复“允许”“拒绝”。"
    : "窗口在等你选择。回复选项数字，或用 `窗口 按键 下 回车` 操作，`窗口 按键 esc` 取消。";
  return `${await screenBlock(window)}\n${hint}`;
}

function beginTurn(remote) {
  turn = { remote, since: Date.now(), texts: [], busy: false, settling: false };
}

function listMessage() {
  const windows = listWindows();
  state.listed = windows.map(reference);
  saveState();
  if (windows.length === 0) return "电脑上没有打开的 Claude 窗口。";
  const lines = windows.map((window, index) => {
    const current = state.attached && sameWindow(window, state.attached) ? "（正在控制）" : "";
    return `${index + 1}. **${window.name ?? path.basename(window.cwd)}**${current}\n   ${STATUS[window.status] ?? window.status ?? "未知"} · \`${window.cwd}\``;
  });
  return `${lines.join("\n")}\n\n回复 \`窗口 1\` 这样的编号开始控制。`;
}

async function attach(number) {
  // 编号以用户最后看到的列表为准：期间有窗口关闭时，重新编号会选错窗口。
  const listed = state.listed ?? listWindows().map(reference);
  const wanted = listed[number - 1];
  if (!wanted) return `没有 ${number} 号窗口。\n\n${listMessage()}`;
  const window = listWindows().find((candidate) => sameWindow(candidate, wanted));
  if (!window) return `${number} 号窗口已经关闭。\n\n${listMessage()}`;

  const preview = window.status === "waiting" ? await waitingMessage(window) : await screenBlock(window);
  state.attached = reference(window);
  saveState();
  follower = new TranscriptFollower(window.sessionId);
  turn = undefined;
  return `${title(window)}\n已开始控制，接下来的消息会直接发给这个窗口。发送 \`窗口 退出\` 结束。\n\n${preview}`;
}

function parseCommand(text) {
  const match = text.trim().match(/^(\/win(?=\s|$)|窗口)\s*([\s\S]*)$/i);
  if (!match) return undefined;
  const argument = match[2].trim();
  if (/^(列表|list)?$/i.test(argument)) return { name: "list" };
  if (/^\d{1,3}$/.test(argument)) return { name: "attach", number: Number(argument) };
  if (/^(退出|exit|off)$/i.test(argument)) return { name: "exit" };
  if (/^(屏幕|screen)$/i.test(argument)) return { name: "screen" };
  if (/^(停止|stop)$/i.test(argument)) return { name: "stop" };
  if (/^(帮助|help)$/i.test(argument)) return { name: "help" };
  const keys = argument.match(/^(?:按键|keys?)\s+(.+)$/i)?.[1].split(/\s+/)
    .map((key) => KEY_NAMES[key.toLowerCase()] ?? (/^[\x21-\x7e]$/.test(key) ? key : undefined));
  if (keys) return keys.includes(undefined) ? { name: "help" } : { name: "keys", keys };
  // “窗口太小了怎么办”这样的句子是普通消息，不是命令。
  return match[1] === "窗口" ? undefined : { name: "help" };
}

async function runCommand(command) {
  if (process.platform !== "win32") return reply("控制窗口目前只支持 Windows。");
  if (!isAdmin()) return reply("只有 config.toml 中 `admin_from` 指定的用户可以控制窗口。");
  if (command.name === "help") return reply(HELP);
  if (command.name === "list") return reply(listMessage());
  if (command.name === "attach") return reply(await attach(command.number));
  if (command.name === "exit") {
    const message = state.attached ? `已退出 **${state.attached.name}**，窗口会继续运行。` : "当前没有控制任何窗口。";
    detach();
    return reply(message);
  }

  const window = findAttached();
  if (!window) {
    detach();
    return reply("当前没有控制任何窗口。发送 `窗口` 查看列表。");
  }
  if (command.name === "screen") return reply(`${title(window)}\n${await screenBlock(window)}`);
  if (command.name === "stop") {
    await callConsole(window, "keys", { keys: ["esc"] });
    return reply(`${title(window)}\n已发送中断。`);
  }
  await press(window, command.keys);
}

async function press(window, keys) {
  beginTurn(true);
  await callConsole(window, "keys", { keys });
}

async function sendToWindow(text) {
  const window = findAttached();
  if (!window) {
    const { name } = state.attached;
    detach();
    return reply(`窗口 **${name}** 已经关闭，这条消息没有发送。再发一次会交给机器人自己的会话，或发送 \`窗口\` 选择其他窗口。`);
  }
  follower ??= new TranscriptFollower(window.sessionId);

  if (window.status === "waiting") {
    const answer = text.trim();
    const permission = window.waitingFor === "permission prompt";
    if (/^\d$/.test(answer)) return press(window, [answer]);
    if (permission && /^(允许|同意|allow|yes|y)$/i.test(answer)) return press(window, ["1"]);
    if (permission && /^(拒绝|不允许|deny|no|n)$/i.test(answer)) return press(window, ["esc"]);
    return reply(`${title(window)}\n这条消息没有发送，因为窗口正停在一个选择上。\n\n${await waitingMessage(window)}`);
  }

  const cleaned = cleanText(text).trim();
  if (!cleaned) return reply("消息里没有可以发送的文字。");
  beginTurn(true);
  await callConsole(window, "submit", { text: cleaned });
}

async function finishTurn(window) {
  const { remote, texts } = turn;
  turn = undefined;
  const parts = [...texts];
  if (window.status === "waiting") parts.push(await waitingMessage(window));
  // 在电脑上执行的本地命令没有回复内容，不需要打扰手机。
  if (parts.length === 0 && !remote) return;
  if (parts.length === 0) parts.push(await screenBlock(window));
  reply(`${title(window)}\n${parts.join("\n\n")}`);
}

async function checkWindow() {
  if (!state.attached) return;
  const window = findAttached();
  if (!window) {
    const { name } = state.attached;
    detach();
    return reply(`窗口 **${name}** 已经关闭。`);
  }

  follower ??= new TranscriptFollower(window.sessionId);
  const entries = follower.read(window.sessionId);
  if (!turn && (window.status === "busy" || (window.status === "waiting" && window.statusUpdatedAt > reportedAt))) {
    beginTurn(false);
  }
  if (!turn) return;

  for (const { type, message } of entries) {
    const blocks = Array.isArray(message.content) ? message.content : [];
    if (type === "assistant") {
      turn.texts.push(...blocks.filter((block) => block.type === "text" && block.text.trim()).map((block) => block.text.trim()));
    }
    const progress = blocks.filter((block) => block.type === (type === "assistant" ? "tool_use" : "tool_result"));
    if (turn.remote && progress.length > 0) {
      writeLine(JSON.stringify({ type, message: { role: message.role, content: progress } }));
    }
  }

  const elapsed = Date.now() - turn.since;
  if (window.status === "busy") {
    turn.busy = true;
    turn.settling = false;
    if (turn.remote && elapsed > HOLD_MS) {
      turn.remote = false;
      reply(`${title(window)}\n⏳ 还在进行，完成后会自动发给你。\`窗口 屏幕\` 查看进度，\`窗口 停止\` 中断。`);
    }
    return;
  }
  // /model 之类的命令不会让窗口进入运行状态，等一会儿后直接返回画面。
  if (!turn.busy && window.statusUpdatedAt <= turn.since && elapsed < QUIET_MS) return;
  // 状态可能比会话记录先更新，多等一次轮询再收尾。
  if (!turn.settling) {
    turn.settling = true;
    return;
  }
  await finishTurn(window);
}

// ---- 主循环 ----

let queue = Promise.resolve();
function enqueue(task, background = false) {
  queue = queue.then(task).catch((error) => {
    const remote = turn?.remote ?? !background;
    turn = undefined;
    console.error(error);
    if (remote) reply(`操作窗口失败：${error.message}`);
  });
  return queue;
}

function messageText(message) {
  if (typeof message?.content === "string") return message.content;
  return (message?.content ?? []).filter((block) => block.type === "text").map((block) => block.text).join("\n");
}

async function handleLine(line) {
  let input;
  try {
    input = JSON.parse(line);
  } catch {
    return forward(line);
  }

  if (input.type === "user") {
    const text = messageText(input.message);
    const command = parseCommand(text);
    if (command) return runCommand(command);
    if (state.attached && isAdmin()) return sendToWindow(text);
    return forward(line);
  }

  if (input.type === "control_request" && input.request?.subtype === "interrupt" && turn?.remote) {
    const window = findAttached();
    turn = undefined;
    if (window) await callConsole(window, "keys", { keys: ["esc"] });
    writeLine(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: input.request_id, response: {} } }));
    return reply("", "error_during_execution");
  }

  // cc-connect 一启动就会查询设置；只控制窗口时不必为此启动 Claude。
  if (input.type === "control_request" && !claude) {
    if (input.request?.subtype === "get_settings") pendingSettings = line;
    return;
  }
  forward(line);
}

let buffered = Buffer.alloc(0);
process.stdin.on("data", (chunk) => {
  const data = Buffer.concat([buffered, chunk]);
  const end = data.lastIndexOf(10) + 1;
  buffered = data.subarray(end);
  for (const line of data.subarray(0, end).toString("utf8").split("\n")) {
    if (line.trim()) enqueue(() => handleLine(line));
  }
});
process.stdin.on("end", () => {
  enqueue(() => {
    if (claude) claude.stdin.end();
    else process.exit(0);
  });
});

let checking = false;
setInterval(() => {
  if (checking || !state.attached) return;
  checking = true;
  enqueue(checkWindow, true).finally(() => { checking = false; });
}, POLL_MS);
