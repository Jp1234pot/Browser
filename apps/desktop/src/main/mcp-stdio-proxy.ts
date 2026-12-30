import { spawn, type ChildProcess } from "node:child_process";

const command = process.argv[2];
const args = process.argv.slice(3);
if (!command) {
  process.stderr.write("MCP process proxy requires a command.\\n");
  process.exit(64);
}

let child: ChildProcess | undefined;
let stopping = false;
let forceTimer: NodeJS.Timeout | undefined;

function signalChild(signal: NodeJS.Signals) {
  if (!child?.pid) return;
  try {
    if (process.platform === "win32") child.kill(signal);
    else process.kill(-child.pid, signal);
  } catch {
    try { child.kill(signal); } catch {}
  }
}

function stop(signal: NodeJS.Signals) {
  if (stopping) return;
  stopping = true;
  if (child?.stdin && !child.stdin.destroyed) child.stdin.end();
  signalChild(signal);
  forceTimer = setTimeout(() => signalChild("SIGKILL"), 750);
}

process.on("SIGTERM", () => stop("SIGTERM"));
process.on("SIGINT", () => stop("SIGTERM"));
process.stdin.on("error", () => stop("SIGTERM"));
process.stdin.once("end", () => stop("SIGTERM"));

try {
  child = spawn(command, args, {
    cwd: process.cwd(),
    env: Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== "ELECTRON_RUN_AS_NODE")) as NodeJS.ProcessEnv,
    stdio: ["pipe", "pipe", "pipe"],
    detached: process.platform !== "win32",
    windowsHide: true
  });
} catch (error) {
  process.stderr.write(String(error) + "\\n");
  process.exit(127);
}

child.stdout?.pipe(process.stdout);
child.stderr?.pipe(process.stderr);
process.stdin.pipe(child.stdin!);

child.once("error", error => {
  process.stderr.write(String(error) + "\\n");
  process.exitCode = 127;
  process.stdin.destroy();
});
child.once("exit", (code, signal) => {
  if (!stopping) {
    stopping = true;
    signalChild("SIGTERM");
    forceTimer = setTimeout(() => signalChild("SIGKILL"), 750);
  }
  if (signal && !process.exitCode) process.exitCode = signal === "SIGTERM" ? 143 : 128;
  else if (code !== null) process.exitCode = code;
  if (!process.stdin.destroyed) {
    process.stdin.unpipe(child?.stdin ?? undefined);
    process.stdin.destroy();
  }
});
