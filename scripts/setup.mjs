import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { parseArgs } from "node:util";
import {
  addAgent, BINARY, cleanEnv, CONFIG, DATA_DIR, fail, findClaude, findFeishu, loadConfig, renderConfig, requireBinary, ROOT,
  setTomlString, UNPAIRED,
} from "./lib.mjs";

const { values: args } = parseArgs({
  options: {
    app: { type: "string" },
    "work-dir": { type: "string" },
    rebind: { type: "boolean", default: false },
    pair: { type: "boolean", default: false },
  },
});

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

async function ensureConfig() {
  if (fs.existsSync(CONFIG)) {
    const text = fs.readFileSync(CONFIG, "utf8");
    const updated = addAgent(text);
    if (updated !== text) {
      fs.writeFileSync(CONFIG, updated, { mode: 0o600 });
      console.log("已更新 config.toml，现在可以控制电脑上的窗口。");
    }
    return;
  }
  const fallback = path.dirname(ROOT);
  const answer = args["work-dir"]
    ?? await rl.question(`Claude Code 默认在哪个文件夹工作？直接回车使用 ${fallback}\n> `);
  const workDir = path.resolve(answer.trim() || fallback);
  if (!fs.statSync(workDir, { throwIfNoEntry: false })?.isDirectory()) fail(`文件夹不存在：${workDir}`);

  const claudeCmd = findClaude();
  fs.writeFileSync(CONFIG, renderConfig({ workDir, claudeCmd }), { mode: 0o600 });
  console.log(`已生成 config.toml\n  工作目录：${workDir}\n  Claude：${claudeCmd}`);
}

function bindFeishu() {
  const { app_id: id, app_secret: secret } = findFeishu(loadConfig())?.options ?? {};
  if (id && secret && !args.app && !args.rebind) return false;

  console.log(args.app ? "\n正在绑定已有的飞书应用…" : "\n请用飞书手机 App 扫描下面的二维码，创建机器人：\n");
  const command = ["feishu", "setup", "--config", CONFIG, "--project", "claude"];
  if (args.app) command.push("--app", args.app);
  const result = spawnSync(BINARY, command, { cwd: ROOT, stdio: "inherit" });
  if (result.status !== 0) fail("飞书机器人绑定失败，请查看上面的提示后重试");
  return true;
}

// 飞书的 open_id 因应用而异，被拒绝的用户也看不到自己的 ID，
// 所以用一份拒绝所有人的临时配置启动，从调试日志里读取发送者 ID。
function waitForSender() {
  const dir = path.join(DATA_DIR, "pairing");
  const file = path.join(dir, "config.toml");
  let text = fs.readFileSync(CONFIG, "utf8");
  for (const [key, value] of [["allow_from", UNPAIRED], ["admin_from", UNPAIRED], ["level", "debug"], ["data_dir", dir]]) {
    text = setTomlString(text, key, value);
  }
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, text, { mode: 0o600 });

  return new Promise((resolve, reject) => {
    const child = spawn(BINARY, ["--config", file], { cwd: ROOT, env: cleanEnv(), stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    let sender;
    const onData = (chunk) => {
      output = (output + chunk).slice(-20000);
      if (sender) return;
      sender = output.match(/message from unauthorized user" user=(ou_\w+)/)?.[1];
      // 立即结束会来不及向飞书确认收到，导致同一条消息被重复投递。
      if (sender) setTimeout(() => child.kill(), 2000);
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("error", reject);
    child.on("exit", () => {
      if (sender) return resolve(sender);
      const errors = output.split(/\r?\n/).filter((line) => /level=ERROR/.test(line)).slice(-5).join("\n");
      reject(new Error(`cc-connect 提前退出。${errors}`));
    });
  }).finally(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
}

async function pair() {
  console.log("\n配对：请现在用你自己的飞书账号，私聊机器人发送任意一条消息。");
  console.log("机器人会回复“角色未授权”，这是正常现象。正在等待…（Ctrl+C 取消）");
  for (;;) {
    const sender = await waitForSender();
    const answer = await rl.question(`\n收到来自 ${sender} 的消息。是你刚刚发的吗？授权后该账号可以控制这台电脑 [y/N] `);
    if (/^y(es)?$/i.test(answer.trim())) {
      let text = fs.readFileSync(CONFIG, "utf8");
      text = setTomlString(text, "allow_from", sender);
      text = setTomlString(text, "admin_from", sender);
      fs.writeFileSync(CONFIG, text, { mode: 0o600 });
      return;
    }
    console.log("未授权该账号，继续等待…");
  }
}

requireBinary();
try {
  await ensureConfig();
  const rebound = bindFeishu();
  const allowed = findFeishu(loadConfig())?.options?.allow_from;
  if (rebound || args.pair || !allowed || allowed === UNPAIRED) await pair();
  console.log("\n设置完成。运行 npm start，然后在飞书里给机器人发消息即可。");
} catch (error) {
  fail(error.message);
} finally {
  rl.close();
}
