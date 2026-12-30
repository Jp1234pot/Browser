import { existsSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

export type McpProcessPlatform = "linux" | "darwin" | "win32" | string;
export type McpProcessLaunch = { command: string; args: string[]; env: Record<string, string>; cwd?: string; sandboxed: boolean; isolation: string };

export function findExecutable(name: string, env: Record<string, string>, platform: McpProcessPlatform) {
  if (isAbsolute(name)) return existsSync(name) ? name : undefined;
  const pathValue = env.PATH ?? env.Path ?? "";
  const extensions = platform === "win32" ? (env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";") : [""];
  for (const directory of pathValue.split(platform === "win32" ? ";" : ":")) {
    if (!directory) continue;
    for (const extension of extensions) {
      const candidate = join(directory, name + extension.toLowerCase());
      if (existsSync(candidate)) return candidate;
    }
  }
  return undefined;
}

export function buildMcpProcessLaunch(input: {
  platform: McpProcessPlatform;
  command: string;
  args: string[];
  cwd?: string;
  env: Record<string, string>;
  proxyPath: string;
  allowUnsandboxed?: boolean;
  executables?: { bwrap?: string; prlimit?: string; sandboxExec?: string };
}): McpProcessLaunch {
  const { platform, command, args, env, proxyPath } = input;
  const cwd = input.cwd ? resolve(input.cwd) : process.cwd();
  const proxyEnv = { ...env, ELECTRON_RUN_AS_NODE: "1" };
  if (platform === "linux") {
    const bwrap = input.executables?.bwrap;
    const prlimit = input.executables?.prlimit;
    if (bwrap && prlimit) {
      const sandboxArgs = [
        "--die-with-parent", "--new-session", "--unshare-user", "--unshare-pid", "--unshare-net",
        "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp", "--tmpfs", "/run",
        "--dir", "/tmp/mcp-home", "--clearenv",
        "--setenv", "PATH", env.PATH ?? "/usr/bin:/bin",
        ...Object.entries(env).flatMap(([key, value]) => ["--setenv", key, value]),
        "--setenv", "HOME", "/tmp/mcp-home", "--setenv", "TMPDIR", "/tmp",
        "--chdir", cwd ?? "/tmp", "--", command, ...args
      ];
      return {
        command: process.execPath,
        args: [proxyPath, prlimit, "--cpu=120", "--as=8589934592", "--nofile=64", "--fsize=102400", "--nproc=64", "--", bwrap, ...sandboxArgs],
        env: proxyEnv,
        cwd,
        sandboxed: true,
        isolation: "bubblewrap: read-only root, private PID/user/network namespaces, bounded CPU/address-space/file descriptors/file size/process count"
      };
    }
    if (!input.allowUnsandboxed) throw new Error("Linux stdio MCP isolation requires bubblewrap (bwrap) and prlimit. Install both, or explicitly set BROWSER_MCP_ALLOW_UNSANDBOXED_STDIO=1 to accept an unsandboxed server.");
  } else if (platform === "darwin") {
    const sandboxExec = input.executables?.sandboxExec;
    if (sandboxExec) {
      const profile = "(version 1) (deny default) (allow process*) (allow file-read*) (allow file-write* (subpath \"/tmp\") (subpath \"/private/tmp\")) (allow sysctl-read)";
      return {
        command: process.execPath,
        args: [proxyPath, sandboxExec, "-p", profile, "/bin/sh", "-c", "ulimit -t 120 -n 64 -f 102400; exec \"$@\"", "mcp-sandbox", command, ...args],
        env: { ...proxyEnv, HOME: "/tmp", TMPDIR: "/tmp" },
        cwd,
        sandboxed: true,
        isolation: "sandbox-exec: read-only filesystem, temporary-directory writes, network denied, CPU/file-size/file-descriptor limits"
      };
    }
    if (!input.allowUnsandboxed) throw new Error("macOS stdio MCP isolation requires sandbox-exec. This runtime is unavailable; explicitly set BROWSER_MCP_ALLOW_UNSANDBOXED_STDIO=1 to accept an unsandboxed server.");
  } else if (platform === "win32" && !input.allowUnsandboxed) {
    throw new Error("Windows stdio MCP isolation requires a native AppContainer/Job Object backend, which is not available in this build. Explicitly set BROWSER_MCP_ALLOW_UNSANDBOXED_STDIO=1 to accept an unsandboxed server.");
  } else if (platform !== "win32" && platform !== "linux" && platform !== "darwin" && !input.allowUnsandboxed) {
    throw new Error("No supported stdio MCP sandbox backend is available for this platform.");
  }
  return {
    command: process.execPath,
    args: [proxyPath, command, ...args],
    env: proxyEnv,
    cwd,
    sandboxed: false,
    isolation: "process-tree supervision only; filesystem, network and resource isolation disabled by explicit opt-out"
  };
}

export function processTreeKillStrategy(platform: McpProcessPlatform) {
  return platform === "win32" ? "taskkill-tree" : "proxy-supervised-process-group";
}
