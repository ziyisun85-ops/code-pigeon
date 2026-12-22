import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "smol-toml";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const CONFIG = path.join(ROOT, "config.toml");
export const DATA_DIR = path.join(ROOT, "data");
export const LOG_FILE = path.join(DATA_DIR, "logs", "cc-connect.log");
export const AGENT = path.join(ROOT, "scripts", "agent.mjs");
export const UNPAIRED = "UNPAIRED";

const isWindows = process.platform === "win32";

export const BINARY = path.join(
  ROOT, "node_modules", "cc-connect", "bin", isWindows ? "cc-connect.exe" : "cc-connect",
);

// 从 Claude Code 内部启动时，这些变量属于当前会话，传下去会让远程会话误认为自己是它的子会话。
const SESSION_ENV = /^(CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_CODE_(CHILD|SESSION|MESSAGING)_.*|CLAUDE_CODE_(ENTRYPOINT|EXECPATH))$/i;

export function cleanEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => !SESSION_ENV.test(key)));
}

export function fail(message) {
  console.error(`\n[错误] ${message}`);
  process.exit(1);
}

export function requireBinary() {
  if (!fs.existsSync(BINARY)) fail("没有找到 cc-connect，请先运行 npm install");
}

export function findClaude() {
  let found;
  try {
    found = execFileSync(isWindows ? "where.exe" : "which", ["claude"], { encoding: "utf8" })
      .split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  } catch {
    fail("没有找到 claude 命令，请先安装并登录 Claude Code");
  }
  if (!isWindows) return found[0];

  const candidates = found.flatMap((file) => [
    ...(file.toLowerCase().endsWith(".exe") ? [file] : []),
    path.join(path.dirname(file), "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe"),
  ]);
  return candidates.find((file) => fs.existsSync(file))
    ?? found.find((file) => file.toLowerCase().endsWith(".cmd"))
    ?? found[0];
}

export function renderConfig({ workDir, claudeCmd, dataDir = DATA_DIR }) {
  const values = {
    __WORK_DIR__: workDir, __CLAUDE_CMD__: claudeCmd, __DATA_DIR__: dataDir, __NODE__: process.execPath, __AGENT__: AGENT,
  };
  let text = fs.readFileSync(path.join(ROOT, "config.example.toml"), "utf8");
  for (const [key, value] of Object.entries(values)) {
    if (/['\r\n]/.test(value)) fail(`路径不能包含单引号或换行：${value}`);
    text = text.replaceAll(key, () => value);
  }
  return text;
}

export function setTomlString(text, key, value) {
  const pattern = new RegExp(`^(\\s*${key}\\s*=\\s*)(?:"[^"]*"|'[^']*')`, "m");
  if (!pattern.test(text)) fail(`config.toml 中没有找到 ${key}`);
  return text.replace(pattern, (_, prefix) => prefix + JSON.stringify(value));
}

// 旧版本生成的 config.toml 直接启动 Claude，不支持控制窗口。
export function addAgent(text) {
  if (/^\s*cmd\s*=.*agent\.mjs/m.test(text)) return text;
  return text.replace(/^(\s*cmd\s*=\s*\[\s*)(?=['"])/m, (prefix) => `${prefix}'${process.execPath}', '${AGENT}', `);
}

export function usesAgent(config) {
  return (config.projects ?? []).some((project) => [project.agent?.options?.cmd].flat().some((part) => /agent\.mjs$/.test(part ?? "")));
}

// agent.mjs 用它判断谁可以控制窗口。
export function adminEnv(config) {
  return JSON.stringify(Object.fromEntries((config.projects ?? []).map((project) => [project.name, project.admin_from ?? ""])));
}

export function loadConfig(file = CONFIG) {
  if (!fs.existsSync(file)) fail("还没有配置，请先运行 npm run setup");
  try {
    return parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    fail(`config.toml 格式有误：${error.message}`);
  }
}

export function findFeishu(config) {
  return config.projects?.flatMap((project) => project.platforms ?? [])
    .find((platform) => platform.type === "feishu" || platform.type === "lark");
}

export function accessProblems(config) {
  const problems = [];
  const isOpen = (value) =>
    typeof value !== "string" || value.split(",").some((id) => ["", "*", UNPAIRED].includes(id.trim()));

  for (const project of config.projects ?? []) {
    for (const platform of project.platforms ?? []) {
      if (isOpen(platform.options?.allow_from)) {
        problems.push(`项目 ${project.name} 的 ${platform.type}：allow_from 必须填写具体的用户 ID`);
      }
    }
    if (project.admin_from !== undefined && isOpen(project.admin_from)) {
      problems.push(`项目 ${project.name}：admin_from 必须填写具体的用户 ID，或删除这一行`);
    }
  }
  return problems;
}
