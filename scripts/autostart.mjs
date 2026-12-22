import { spawnSync } from "node:child_process";
import path from "node:path";
import { accessProblems, fail, loadConfig, LOG_FILE, ROOT } from "./lib.mjs";

const TASK = "code-pigeon";
const action = process.argv[2];
const quote = (value) => `'${value.replaceAll("'", "''")}'`;

if (process.platform !== "win32") fail("开机自启脚本只支持 Windows；其他系统请使用 npx cc-connect daemon install");

const start = path.join(ROOT, "scripts", "start.mjs");
const command = `& ${quote(process.execPath)} ${quote(start)} --log-file; exit $LASTEXITCODE`;
const argument = `-WindowStyle Hidden -NoProfile -NonInteractive -Command "${command}"`;

// 计划任务默认 72 小时后强制结束，且用电池时不启动，两项都要显式关闭。
const build = `
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ${quote(argument)} -WorkingDirectory ${quote(ROOT)}
$trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\\$env:USERNAME"
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\\$env:USERNAME" -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
$task = New-ScheduledTask -Action $action -Trigger $trigger -Principal $principal -Settings $settings
`;

const scripts = {
  on: `${build}
Register-ScheduledTask -TaskName '${TASK}' -InputObject $task -Force | Out-Null
Start-ScheduledTask -TaskName '${TASK}'`,
  off: `
if (Get-ScheduledTask -TaskName '${TASK}' -ErrorAction SilentlyContinue) {
  Stop-ScheduledTask -TaskName '${TASK}'
  Unregister-ScheduledTask -TaskName '${TASK}' -Confirm:$false
}`,
  check: `${build}
$task.Actions | Format-List Execute, Arguments, WorkingDirectory
$task.Settings | Format-List ExecutionTimeLimit, DisallowStartIfOnBatteries, StopIfGoingOnBatteries, RestartCount`,
};
if (!scripts[action]) fail("用法：node scripts/autostart.mjs on | off | check");

if (action === "on") {
  const problems = accessProblems(loadConfig());
  if (problems.length > 0) fail(`请先完成 npm run setup：\n  - ${problems.join("\n  - ")}`);
}

const script = `$ErrorActionPreference = 'Stop'\n$ProgressPreference = 'SilentlyContinue'\n[Console]::OutputEncoding = [Text.Encoding]::UTF8\n${scripts[action]}`;
const encoded = Buffer.from(script, "utf16le").toString("base64");
const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], { stdio: "inherit" });
if (result.status !== 0) fail("操作计划任务失败，请查看上面的提示");

if (action === "on") console.log(`已设置登录后自动启动，并已在后台运行。日志：${LOG_FILE}`);
if (action === "off") console.log("已停止并取消自动启动。");
