import { existsSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, win32 } from "node:path";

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

function resolveRuntimeDirectories(paths: string[], homeRoot: string | undefined, workspaceRoot: string, standardRoots: string[], within: (value: string, root: string) => boolean) {
  return paths.filter(path => existsSync(path)).map(path => {
    const resolved = realpathSync(path);
    if (!statSync(resolved).isDirectory()) throw new Error("MCP runtime cache path must be a directory.");
    const cacheRoots = homeRoot && homeRoot !== "/" ? [join(homeRoot, ".cache", "ms-playwright"), join(homeRoot, "Library", "Caches", "ms-playwright")] : [];
    const insideCache = basename(resolved) === "ms-playwright" && cacheRoots.some(root => resolved === root);
    const insideWorkspace = within(resolved, workspaceRoot);
    const insideSystem = standardRoots.some(root => within(resolved, root));
    if (!insideCache && !insideWorkspace && !insideSystem) throw new Error("MCP runtime cache must be a narrow directory dedicated to browser data inside the selected workspace, user cache, or a standard system runtime.");
    return resolved;
  });
}
export function buildMcpProcessLaunch(input: {
  platform: McpProcessPlatform;
  command: string;
  args: string[];
  cwd?: string;
  env: Record<string, string>;
  proxyPath: string;
  allowUnsandboxed?: boolean;
  executables?: { bwrap?: string; prlimit?: string; setpriv?: string; sandboxExec?: string; ip?: string };
  egressSocketPath?: string;
  egressSocketDir?: string;
  egressBridgePath?: string;
  runtimePaths?: string[];
  runtimeDirectories?: string[];
  windowsJobScriptPath?: string;
}): McpProcessLaunch {
  const { platform, command, args, env, proxyPath } = input;
  const cwd = input.cwd ? resolve(input.cwd) : process.cwd();
  const proxyEnv = { ...env, ELECTRON_RUN_AS_NODE: "1" };
  if (platform === "linux") {
    const bwrap = input.executables?.bwrap;
    const prlimit = input.executables?.prlimit;
    const setpriv = input.executables?.setpriv;
    const ip = input.executables?.ip;
    if (bwrap && prlimit && setpriv && ip && input.egressSocketPath && input.egressSocketDir && input.egressBridgePath && !input.allowUnsandboxed) {
      if (!existsSync(cwd)) throw new Error("Linux MCP working directory does not exist.");
      const workspaceRoot = realpathSync(cwd);
      const standardRoots = ["/usr", "/bin", "/sbin", "/lib", "/lib64", "/opt"];
      const within = (value: string, root: string) => value === root || value.startsWith(root.endsWith("/") ? root : root + "/");
      const homeRoot = env.HOME && existsSync(env.HOME) ? realpathSync(env.HOME) : undefined;
      if (workspaceRoot === "/" || workspaceRoot === homeRoot || workspaceRoot === "/home" || workspaceRoot === "/root" || within(workspaceRoot, "/workspace") || within(workspaceRoot, "/runtime")) throw new Error("Linux stdio MCP requires a narrow working directory; do not use the filesystem root or home directory.");
      const commandCandidate = isAbsolute(command) ? command : command.includes("/") ? resolve(cwd, command) : findExecutable(command, env, "linux");
      if (!commandCandidate || !existsSync(commandCandidate)) throw new Error("Linux MCP command could not be resolved to an executable inside the sandbox.");
      const commandPath = realpathSync(commandCandidate);
      const inWorkspace = within(commandPath, workspaceRoot);
      const nodeRuntimeRoot = (value: string) => {
        for (const marker of ["/.nvm/versions/node/", "/.volta/tools/image/node/", "/.local/share/mise/installs/node/"]) {
          const index = value.indexOf(marker);
          if (index >= 0) return value.slice(0, index + marker.length) + value.slice(index + marker.length).split("/")[0];
        }
        return undefined;
      };
      const safeRuntimeDirectories = resolveRuntimeDirectories(input.runtimeDirectories ?? [], homeRoot, workspaceRoot, standardRoots, within);
      const runtimeCandidates = [...(input.runtimePaths ?? [process.execPath, input.egressBridgePath]).filter((path): path is string => typeof path === "string" && existsSync(path)).map(path => realpathSync(path)).filter(path => !standardRoots.some(root => within(path, root)) && !within(path, workspaceRoot)).map(path => {
        const marker = "/Contents/MacOS/";
        const index = path.indexOf(marker);
        return index >= 0 ? path.slice(0, index) + "/Contents" : dirname(path);
      }), ...safeRuntimeDirectories.filter(path => !standardRoots.some(root => within(path, root)) && !within(path, workspaceRoot))];
      const nodeRoot = nodeRuntimeRoot(commandPath);
      if (nodeRoot && !runtimeCandidates.includes(nodeRoot)) runtimeCandidates.push(nodeRoot);
      const uniqueRuntimeDirs = [...new Set(runtimeCandidates)];
      const runtimeDirs = uniqueRuntimeDirs.filter(path => !uniqueRuntimeDirs.some(other => other !== path && within(path, other)));
      const commandMounted = standardRoots.some(root => within(commandPath, root)) || inWorkspace || runtimeDirs.some(root => within(commandPath, root));
      if (!commandMounted) throw new Error("Linux MCP command is outside the mounted system/runtime and selected working directory. Install it in a system path or explicitly opt out of stdio sandboxing.");
      const runtimeMounts = runtimeDirs.map((source, index) => ({ source, target: "/runtime/mcp-" + index }));
      const mapPath = (value: string) => {
        if (within(value, workspaceRoot)) return "/workspace/" + relative(workspaceRoot, value);
        const mount = runtimeMounts.find(item => within(value, item.source));
        return mount ? mount.target + value.slice(mount.source.length) : value;
      };
      const sandboxCommand = mapPath(commandPath);
      const bridgeRealPath = input.egressBridgePath && existsSync(input.egressBridgePath) ? realpathSync(input.egressBridgePath) : input.egressBridgePath;
      const sandboxBridge = bridgeRealPath ? mapPath(bridgeRealPath) : input.egressBridgePath!;
      const sandboxSocketPath = "/runtime/egress/" + basename(input.egressSocketPath);
      const browserCacheSource = safeRuntimeDirectories[0];
      const browserCacheTarget = browserCacheSource ? mapPath(browserCacheSource) : "/tmp/mcp-home/.cache/ms-playwright";
      const sensitiveDirectoryMasks = ["/sys", "/etc/ssh", "/etc/ssl/private", "/etc/NetworkManager/system-connections", "/etc/wireguard", "/etc/letsencrypt", "/etc/ppp", "/etc/credstore", "/etc/credstore.encrypted"].filter(path => existsSync(path) && statSync(path).isDirectory()).flatMap(path => ["--tmpfs", path]);
      const sensitiveFileMasks = ["/etc/shadow", "/etc/gshadow", "/etc/sudoers", "/etc/machine-id", "/etc/krb5.keytab"].filter(path => existsSync(path) && statSync(path).isFile()).flatMap(path => ["--ro-bind", "/dev/null", path]);
      const sandboxProcessExec = mapPath(realpathSync(process.execPath));
      const runtimeMountArgs: string[] = ["--tmpfs", "/runtime"];
      for (const mount of runtimeMounts) runtimeMountArgs.push("--dir", mount.target, "--ro-bind", mount.source, mount.target);
      const sandboxPath = ["/usr/local/sbin", "/usr/local/bin", "/usr/sbin", "/usr/bin", "/sbin", "/bin", "/workspace/node_modules/.bin", ...runtimeMounts.map(mount => mount.target + "/bin"), dirname(sandboxCommand), dirname(sandboxBridge ?? "/bin/node"), ip ? dirname(ip) : ""].filter(Boolean).join(":");
      const sandboxArgs = [
        "--die-with-parent", "--new-session", "--unshare-user", "--unshare-pid", "--unshare-net", "--unshare-ipc", "--unshare-uts", "--cap-add", "CAP_NET_ADMIN", "--cap-add", "CAP_SETPCAP",
        "--ro-bind", "/", "/", "--tmpfs", "/workspace", "--ro-bind", workspaceRoot, "/workspace",
        ...runtimeMountArgs,
        ...sensitiveDirectoryMasks,
        "--dir", "/runtime/egress", "--ro-bind", input.egressSocketDir, "/runtime/egress",
        "--tmpfs", "/home", "--tmpfs", "/root", "--tmpfs", "/tmp", "--tmpfs", "/run", "--tmpfs", "/var/tmp",
        "--tmpfs", "/var/log", "--tmpfs", "/var/cache", "--tmpfs", "/var/lib", "--tmpfs", "/var/spool", "--tmpfs", "/srv",
        "--tmpfs", "/mnt", "--tmpfs", "/media", "--dev", "/dev", ...sensitiveFileMasks, "--proc", "/proc",
        "--dir", "/tmp/mcp-home",
        "--clearenv", "--setenv", "PATH", sandboxPath,
        ...Object.entries(env).filter(([key]) => key !== "PATH" && key !== "PLAYWRIGHT_BROWSERS_PATH").flatMap(([key, value]) => ["--setenv", key, value]),
        "--setenv", "HOME", "/tmp/mcp-home", "--setenv", "TMPDIR", "/tmp", "--setenv", "PLAYWRIGHT_BROWSERS_PATH", browserCacheTarget, "--setenv", "ELECTRON_RUN_AS_NODE", "1",
        "--chdir", "/workspace", "--", "/bin/sh", "-c", "ip link set lo up && exec setpriv --bounding-set=-net_admin,-setpcap -- \"$@\"", "mcp-egress", sandboxProcessExec, sandboxBridge, sandboxSocketPath, sandboxCommand, ...args
      ];
      return {
        command: process.execPath,
        args: [proxyPath, prlimit, "--as=17179869184", "--nofile=1024", "--fsize=102400", "--nproc=256", "--", bwrap, ...sandboxArgs],
        env: proxyEnv,
        cwd,
        sandboxed: true,
        isolation: "bubblewrap: read-only system root with host home/state directories masked and a read-only selected workspace, private PID/user namespaces, network namespace with loopback-only egress bridge, host-side DNS-pinned allowlist proxy, bounded address-space/file descriptors/file size/process count"
      };
    }
    if (!input.allowUnsandboxed) throw new Error("Linux stdio MCP isolation requires bubblewrap, prlimit, setpriv, iproute2, and an active egress broker. Install the sandbox tools and configure the broker before starting stdio MCP.");
  } else if (platform === "darwin") {
    const sandboxExec = input.executables?.sandboxExec;
    if (sandboxExec && !input.allowUnsandboxed) {
      if (!existsSync(cwd)) throw new Error("macOS MCP working directory does not exist.");
      const workspaceRoot = realpathSync(cwd);
      const standardRoots = ["/usr", "/bin", "/sbin", "/System", "/Library/Frameworks", "/usr/local", "/opt/homebrew"];
      const within = (value: string, root: string) => value === root || value.startsWith(root.endsWith("/") ? root : root + "/");
      const homeRoot = env.HOME && existsSync(env.HOME) ? realpathSync(env.HOME) : undefined;
      if (workspaceRoot === "/" || workspaceRoot === homeRoot || workspaceRoot === "/Users") throw new Error("macOS stdio MCP requires a narrow working directory; do not use the filesystem root or home directory.");
      const commandCandidate = isAbsolute(command) ? command : command.includes("/") ? resolve(cwd, command) : findExecutable(command, env, "darwin");
      if (!commandCandidate || !existsSync(commandCandidate)) throw new Error("macOS MCP command could not be resolved to an executable inside the sandbox.");
      const commandPath = realpathSync(commandCandidate);
      const nodeRuntimeRoot = (value: string) => {
        for (const marker of ["/.nvm/versions/node/", "/.volta/tools/image/node/", "/.local/share/mise/installs/node/"]) {
          const index = value.indexOf(marker);
          if (index >= 0) return value.slice(0, index + marker.length) + value.slice(index + marker.length).split("/")[0];
        }
        return undefined;
      };
      const safeRuntimeDirectories = resolveRuntimeDirectories(input.runtimeDirectories ?? [], homeRoot, workspaceRoot, standardRoots, within);
      const runtimeCandidates = [...(input.runtimePaths ?? [process.execPath, input.egressBridgePath]).filter((path): path is string => typeof path === "string" && existsSync(path)).map(path => realpathSync(path)).filter(path => !standardRoots.some(root => within(path, root)) && !within(path, workspaceRoot)).map(path => dirname(path)), ...safeRuntimeDirectories.filter(path => !standardRoots.some(root => within(path, root)) && !within(path, workspaceRoot))];
      const nodeRoot = nodeRuntimeRoot(commandPath);
      if (nodeRoot && !runtimeCandidates.includes(nodeRoot)) runtimeCandidates.push(nodeRoot);
      const runtimeDirs = [...new Set(runtimeCandidates)];
      const commandMounted = standardRoots.some(root => within(commandPath, root)) || within(commandPath, workspaceRoot) || runtimeDirs.some(root => within(commandPath, root));
      if (!commandMounted) throw new Error("macOS MCP command is outside the mounted system/runtime and selected working directory.");
      const mapPath = (value: string) => {
        const mount = runtimeDirs.find(root => within(value, root));
        return mount ? mount + value.slice(mount.length) : value;
      };
      const browserCacheSource = input.runtimeDirectories?.[0] && existsSync(input.runtimeDirectories[0]) ? realpathSync(input.runtimeDirectories[0]) : undefined;
      const browserCacheTarget = browserCacheSource ? mapPath(browserCacheSource) : "/tmp/mcp-home/.cache/ms-playwright";
      const readablePaths = [...new Set([...standardRoots, "/etc", "/private/etc", "/private/var/db/dyld", "/dev", workspaceRoot, ...runtimeDirs])];
      const escapeProfile = (value: string) => value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
      const profile = "(version 1) (deny default) (allow process*) (allow file-read* " + readablePaths.map(value => "(subpath \"" + escapeProfile(value) + "\")").join(" ") + ") (allow file-write* (subpath \"/tmp\") (subpath \"/private/tmp\") (literal \"/dev/null\")) (allow sysctl-read)";
      return {
        command: process.execPath,
        args: [proxyPath, sandboxExec, "-p", profile, "/bin/sh", "-c", "mkdir -p /tmp/mcp-home && ulimit -n 1024 -f 102400 && exec \"$@\"", "mcp-sandbox", commandPath, ...args],
        env: { ...proxyEnv, HOME: "/tmp/mcp-home", TMPDIR: "/tmp", PLAYWRIGHT_BROWSERS_PATH: browserCacheTarget },
        cwd,
        sandboxed: true,
        isolation: "sandbox-exec: deny-by-default filesystem access, selected workspace and runtime reads, temporary writes, network denied, file-size and descriptor limits"
      };
    }
    if (!input.allowUnsandboxed) throw new Error("macOS stdio MCP isolation requires sandbox-exec. This runtime is unavailable; explicitly set BROWSER_MCP_ALLOW_UNSANDBOXED_STDIO=1 to accept an unsandboxed server.");
  } else if (platform === "win32" && input.windowsJobScriptPath) {
    if (!input.allowUnsandboxed) throw new Error("Windows stdio MCP requires AppContainer filesystem and network isolation. The available Job Object helper only contains processes and resource use; it does not isolate files or network. The server was blocked. Set BROWSER_MCP_ALLOW_UNSANDBOXED_STDIO=1 only if you explicitly accept that risk.");
    const powershell = win32.join(env.SYSTEMROOT ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    if (platform === process.platform && !existsSync(powershell)) throw new Error("Windows PowerShell is required for MCP Job Object containment.");
    return {
      command: powershell,
      args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", input.windowsJobScriptPath, command, cwd, ...args],
      env: proxyEnv,
      cwd,
      sandboxed: false,
      isolation: "Windows Job Object process containment only; filesystem and network isolation are explicitly disabled by opt-out"
    };
  } else if (platform === "win32" && !input.allowUnsandboxed) {
    throw new Error("Windows MCP AppContainer isolation is unavailable. The server was blocked rather than launched without filesystem and network isolation.");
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
  return platform === "win32" ? "windows-job-object-and-proxy-tree" : "proxy-supervised-process-group";
}
