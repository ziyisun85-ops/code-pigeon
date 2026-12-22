import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  accessProblems, adminEnv, BINARY, cleanEnv, CONFIG, fail, findFeishu, loadConfig, LOG_FILE, requireBinary, ROOT, usesAgent,
} from "./lib.mjs";

requireBinary();
const config = loadConfig();

const feishu = findFeishu(config);
if (feishu && (!feishu.options?.app_id || !feishu.options?.app_secret)) {
  fail("飞书机器人还没有绑定，请先运行 npm run setup");
}
const problems = accessProblems(config);
if (problems.length > 0) {
  fail(`为避免陌生人控制这台电脑，已拒绝启动：\n  - ${problems.join("\n  - ")}\n飞书用户请运行 npm run setup 完成配对。`);
}

if (!usesAgent(config)) console.log("提示：当前 config.toml 不支持控制电脑上的窗口，运行 npm run setup 可以更新。");

const env = cleanEnv();
env.CODE_PIGEON_ADMINS = adminEnv(config);
if (process.argv.includes("--log-file")) {
  fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
  env.CC_LOG_FILE = LOG_FILE;
}

const child = spawn(BINARY, ["--config", CONFIG], { cwd: ROOT, env, stdio: "inherit" });
// Ctrl+C 会同时发给子进程；这里不退出，等 cc-connect 自行清理 Claude 会话。
process.on("SIGINT", () => {});
process.on("SIGTERM", () => child.kill());
child.on("error", (error) => fail(`无法启动 cc-connect：${error.message}`));
child.on("exit", (code) => process.exit(code ?? 1));
