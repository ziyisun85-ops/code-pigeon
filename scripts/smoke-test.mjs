// 端到端自检：用本地模拟的飞书服务驱动真实的 cc-connect 和 Claude Code。
// 不需要飞书账号，不读取 config.toml；会消耗少量 Claude 额度。
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import {
  accessProblems, adminEnv, BINARY, cleanEnv, DATA_DIR, findClaude, renderConfig, requireBinary, setTomlString,
} from "./lib.mjs";
import { callConsole, listWindows } from "./windows.mjs";
import { parse } from "smol-toml";

requireBinary();
const OWNER = "ou_owner";
const STRANGER = "ou_stranger";
const encryptKey = crypto.randomBytes(16).toString("hex");
const dir = path.join(DATA_DIR, `smoke-${process.pid}`);
const workDir = path.join(dir, "work");
fs.mkdirSync(workDir, { recursive: true });

const sent = [];
const feishu = http.createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", () => {
    if (req.url.includes("/im/v1/messages") && !req.url.includes("/reactions") && req.method !== "GET") sent.push(body);
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({
      code: 0, msg: "ok", expire: 7200, tenant_access_token: "t-mock", app_access_token: "a-mock",
      bot: { open_id: "ou_bot", app_name: "mock" },
      data: {
        message_id: `om_${crypto.randomUUID()}`, reaction_id: "r1", card_id: "c1",
        // cc-connect 会回查原消息，items 为空会被当成“已撤回”并中断任务。
        items: [{ message_id: req.url.split("?")[0].split("/").pop(), msg_type: "text", deleted: false, body: { content: '{"text":"mock"}' } }],
      },
    }));
  });
});
await new Promise((resolve) => feishu.listen(0, "127.0.0.1", resolve));

const webhookPort = await new Promise((resolve) => {
  const probe = net.createServer().listen(0, () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  });
});

let text = renderConfig({ workDir, claudeCmd: findClaude(), dataDir: dir });
for (const [key, value] of [["app_id", "cli_mock"], ["app_secret", "mock"], ["allow_from", OWNER], ["admin_from", OWNER], ["level", "debug"]]) {
  text = setTomlString(text, key, value);
}
text = text.replace('progress_style = "compact"', `progress_style = "compact"
domain = "http://127.0.0.1:${feishu.address().port}"
encrypt_key = "${encryptKey}"
port = "${webhookPort}"`);
const configFile = path.join(dir, "config.toml");
fs.writeFileSync(configFile, text);

let log = "";
const bridge = spawn(BINARY, ["--config", configFile], {
  cwd: dir, env: { ...cleanEnv(), CODE_PIGEON_ADMINS: adminEnv(parse(text)) }, stdio: ["ignore", "pipe", "pipe"],
});
bridge.stdout.on("data", (chunk) => (log += chunk));
bridge.stderr.on("data", (chunk) => (log += chunk));

async function waitFor(what, condition, seconds) {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    const value = condition();
    if (value) return value;
    if (bridge.exitCode !== null) throw new Error(`cc-connect 意外退出（等待：${what}）`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`超时：${what}`);
}

async function say(user, content) {
  const event = {
    schema: "2.0",
    header: {
      event_id: crypto.randomUUID(), event_type: "im.message.receive_v1", create_time: String(Date.now()),
      token: "", app_id: "cli_mock", tenant_key: "t",
    },
    event: {
      sender: { sender_id: { open_id: user }, sender_type: "user", tenant_key: "t" },
      message: {
        message_id: `om_${crypto.randomUUID()}`, create_time: String(Date.now()), chat_id: `oc_${user}`,
        chat_type: "p2p", message_type: "text", content: JSON.stringify({ text: content }),
      },
    },
  };
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv("aes-256-cbc", crypto.createHash("sha256").update(encryptKey).digest(), iv);
  const encrypted = Buffer.concat([iv, cipher.update(JSON.stringify(event)), cipher.final()]).toString("base64");
  const body = JSON.stringify({ encrypt: encrypted });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = crypto.randomUUID();
  const signature = crypto.createHash("sha256").update(timestamp + nonce + encryptKey + body).digest("hex");
  const from = sent.length;
  const response = await fetch(`http://127.0.0.1:${webhookPort}/feishu/webhook`, {
    method: "POST", body,
    headers: {
      "Content-Type": "application/json", "X-Lark-Request-Timestamp": timestamp,
      "X-Lark-Request-Nonce": nonce, "X-Lark-Signature": signature,
    },
  });
  if (!response.ok) throw new Error(`模拟消息被拒绝：HTTP ${response.status} ${await response.text()}`);
  return (pattern) => sent.slice(from).find((message) => pattern.test(message));
}

const passed = [];
async function check(name, run) {
  await run();
  passed.push(name);
  console.log(`✔ ${name}`);
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const windowName = `自动测试-请勿操作-${process.pid}`;
const findTestWindow = () => listWindows().find((window) => window.name === windowName);

function openWindow() {
  // start 的第一个带引号的参数是窗口标题，省略时会把程序路径当成标题。
  const command = `start "${windowName}" /D "${workDir}" "${findClaude()}" --name ${windowName} --permission-mode manual`;
  spawn("cmd.exe", ["/d", "/c", command], { env: cleanEnv(), stdio: "ignore", windowsVerbatimArguments: true, windowsHide: true });
}

let failed = false;
try {
  await check("空白、* 和未配对的白名单会被启动检查拦下", () => {
    for (const value of ["", "*", "UNPAIRED", "ou_a,*"]) {
      assert(accessProblems(parse(setTomlString(text, "allow_from", value))).length === 1, `未拦截 allow_from="${value}"`);
    }
    assert(accessProblems(parse(text)).length === 0, "正常配置被误拦");
  });

  await waitFor("cc-connect 启动", () => /webhook server listening/.test(log), 60);

  await check("陌生人的消息被拒绝，且不会启动 Claude", async () => {
    const reply = await say(STRANGER, "你好");
    await waitFor("拒绝提示", () => reply(/角色未授权/), 20);
    assert(new RegExp(`message from unauthorized user" user=${STRANGER}`).test(log), "日志里没有发送者 ID，配对功能会失效");
    assert(!/claudeSession: starting/.test(log), "陌生人的消息启动了 Claude");
  });

  await check("本人发消息，Claude Code 能回复", async () => {
    const reply = await say(OWNER, "计算 1234+4321，只回复数字，不要使用工具");
    await waitFor("Claude 的回答", () => reply(/5555/), 180);
  });

  if (process.platform === "win32") {
    await check("能控制一个已经打开的窗口，退出后回到机器人自己的会话", async () => {
      openWindow();
      await waitFor("测试窗口打开", findTestWindow, 30);
      await new Promise((resolve) => setTimeout(resolve, 3000));
      // 新窗口可能先弹出 Claude Code 的公告或设置，Esc 只关闭它，不改设置。
      if (findTestWindow().status === "waiting") await callConsole(findTestWindow(), "keys", { keys: ["esc"] });

      let reply = await say(OWNER, "窗口");
      const list = await waitFor("窗口列表", () => reply(new RegExp(windowName)), 30);
      const number = list.match(new RegExp(`(\\d+)\\. \\*\\*${windowName}`))?.[1];
      assert(number, "列表里没有测试窗口的编号");
      reply = await say(OWNER, `窗口 ${number}`);
      await waitFor("开始控制", () => reply(/已开始控制/), 30);

      reply = await say(OWNER, "计算 1111+2222，只回复数字，不要使用工具");
      const answer = await waitFor("窗口的回答", () => reply(/3333/), 180);
      assert(answer.includes(windowName), "回答不是来自测试窗口");

      reply = await say(OWNER, "窗口 退出");
      await waitFor("退出控制", () => reply(/已退出/), 30);
      reply = await say(OWNER, "计算 4000+444，只回复数字，不要使用工具");
      const own = await waitFor("机器人自己的回答", () => reply(/4444/), 180);
      assert(!own.includes(windowName), "退出后消息仍然发给了窗口");
    });
  }

  const target = path.join(workDir, "approved.txt");
  const request = "请用 Write 工具在当前目录创建 approved.txt，内容为 ok。被拒绝时不要重试，也不要换别的方式。";

  await check("写文件前先请求批准，拒绝后不执行", async () => {
    const reply = await say(OWNER, request);
    await waitFor("权限请求", () => reply(/允许/), 180);
    assert(!fs.existsSync(target), "批准之前文件就已写入");
    const mark = log.length;
    await say(OWNER, "拒绝");
    await waitFor("拒绝后本轮结束", () => /msg="turn complete"/.test(log.slice(mark)), 180);
    assert(!fs.existsSync(target), "拒绝之后文件仍被写入");
  });

  await check("批准后才执行", async () => {
    const reply = await say(OWNER, `我现在同意了，再试一次：${request}`);
    await waitFor("权限请求", () => reply(/允许/), 180);
    assert(!fs.existsSync(target), "批准之前文件就已写入");
    await say(OWNER, "允许");
    await waitFor("文件写入", () => fs.existsSync(target), 180);
  });
} catch (error) {
  failed = true;
  console.error(`✘ ${error.message}`);
  console.error(`--- 最近发往飞书的消息 ---\n${sent.slice(-5).map((message) => message.slice(0, 600)).join("\n")}`);
  console.error(`--- cc-connect 日志末尾 ---\n${log.split(/\r?\n/).slice(-40).join("\n")}`);
} finally {
  const testWindow = findTestWindow();
  if (testWindow) process.kill(testWindow.pid);
  if (bridge.exitCode === null) {
    const exited = new Promise((resolve) => bridge.once("exit", resolve));
    if (process.platform === "win32") {
      spawn("taskkill", ["/PID", String(bridge.pid), "/T", "/F"], { stdio: "ignore" });
    } else {
      bridge.kill();
    }
    await exited;
  }
  feishu.closeAllConnections();
  feishu.close();
  if (process.env.KEEP_LOG) fs.writeFileSync(path.join(DATA_DIR, "smoke.log"), `${log}\n--- sent ---\n${sent.join("\n")}`);
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
console.log(failed ? "\n自检失败" : `\n全部通过（${passed.length} 项）`);
process.exit(failed ? 1 : 0);
