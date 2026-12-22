import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const CLAUDE_HOME = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
const CONSOLE_SCRIPT = fileURLToPath(new URL("./console.ps1", import.meta.url));

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

function readEntry(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    // Claude Code 可能正在改写或删除这个文件。
    return undefined;
  }
}

export const sameWindow = (a, b) => a.pid === b.pid && a.procStart === b.procStart;

export function listWindows() {
  const dir = path.join(CLAUDE_HOME, "sessions");
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((name) => /^\d+\.json$/.test(name))
    .map((name) => readEntry(path.join(dir, name)))
    // cc-connect 启动的 Claude 和 IDE 扩展也会登记，但它们没有可以输入的终端。
    .filter((entry) => entry?.kind === "interactive" && entry.entrypoint === "cli" && isAlive(entry.pid))
    .sort((a, b) => a.startedAt - b.startedAt);
}

export function callConsole(target, action, extra = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", CONSOLE_SCRIPT],
      { stdio: ["pipe", "pipe", "ignore"], windowsHide: true, timeout: 20000 },
    );
    const chunks = [];
    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.stdin.on("error", () => {});
    child.on("error", reject);
    child.on("close", () => {
      let response;
      try {
        response = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        return reject(new Error("读写窗口超时或失败"));
      }
      if (response.ok) return resolve(response);
      const reasons = { gone: "窗口已经关闭", denied: "没有权限操作这个窗口，它可能是以管理员身份运行的" };
      reject(new Error(reasons[response.code] ?? response.message));
    });
    child.stdin.end(JSON.stringify({ pid: target.pid, procStart: target.procStart, action, ...extra }));
  });
}

// ESC 等控制字符会提前结束“粘贴”，让后面的文字变成按键。
export const cleanText = (text) => text.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "");

export function trimScreen(screen, maxLines = 30) {
  return screen.split("\n")
    .filter((line) => line.trim() && !/^[\s─╌━-]+$/.test(line))
    .slice(-maxLines).join("\n").replaceAll("```", "'''");
}

function findTranscript(sessionId) {
  const projects = path.join(CLAUDE_HOME, "projects");
  if (!fs.existsSync(projects)) return undefined;
  return fs.readdirSync(projects)
    .map((name) => path.join(projects, name, `${sessionId}.jsonl`))
    .find((file) => fs.existsSync(file));
}

// 持续读取窗口的会话记录，只返回开始跟踪之后新增的内容。
export class TranscriptFollower {
  constructor(sessionId) {
    this.lastRead = Date.now();
    this.open(sessionId);
    if (this.file) this.offset = fs.statSync(this.file).size;
  }

  open(sessionId) {
    this.sessionId = sessionId;
    this.since = this.lastRead;
    this.file = findTranscript(sessionId);
    this.offset = 0;
    this.rest = Buffer.alloc(0);
  }

  read(sessionId) {
    // 在窗口里执行 /clear 或 /resume 会换成另一份记录；since 用来跳过其中的旧内容。
    if (sessionId !== this.sessionId) this.open(sessionId);
    this.file ??= findTranscript(sessionId);
    if (!this.file) return [];

    this.lastRead = Date.now();
    const size = fs.statSync(this.file).size;
    if (size <= this.offset) return [];
    const chunk = Buffer.alloc(size - this.offset);
    const fd = fs.openSync(this.file, "r");
    try {
      this.offset += fs.readSync(fd, chunk, 0, chunk.length, this.offset);
    } finally {
      fs.closeSync(fd);
    }

    const data = Buffer.concat([this.rest, chunk]);
    const end = data.lastIndexOf(10) + 1;
    this.rest = data.subarray(end);
    return data.subarray(0, end).toString("utf8").split("\n").filter(Boolean).flatMap((line) => {
      try {
        const entry = JSON.parse(line);
        const isNew = !entry.timestamp || Date.parse(entry.timestamp) >= this.since;
        const isMessage = entry.type === "assistant" || entry.type === "user";
        return isMessage && entry.message && !entry.isSidechain && isNew ? [entry] : [];
      } catch {
        return [];
      }
    });
  }
}
