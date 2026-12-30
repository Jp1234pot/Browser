import test from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

test("Windows Job Object closes all MCP descendants with its wrapper", { skip: process.platform !== "win32", timeout: 20000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "browser-mcp-job-"));
  const pidFile = join(directory, "descendant.pid");
  const helper = fileURLToPath(new URL("../src/main/mcp-windows-job.ps1", import.meta.url));
  const fixture = fileURLToPath(new URL("./fixtures/mcp-job-descendant.mjs", import.meta.url));
  const wrapper = spawn("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", helper, process.execPath, resolve(directory), fixture], {
    env: { ...process.env, MCP_JOB_DESCENDANT_PID_FILE: pidFile },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true
  });
  let output = "";
  wrapper.stdout?.on("data", chunk => { output += chunk.toString(); });
  wrapper.stderr?.on("data", chunk => { output += chunk.toString(); });
  try {
    let descendantPid = 0;
    for (let attempt = 0; attempt < 100; attempt++) {
      try { descendantPid = Number(await readFile(pidFile, "utf8")); break; }
      catch { await new Promise(resolve => setTimeout(resolve, 100)); }
    }
    assert.ok(descendantPid > 0, "MCP fixture should spawn a descendant. Wrapper output: " + output);
    const leakedSpecs = (await readdir(tmpdir())).filter(name => name.startsWith("browser-mcp-") && name.endsWith(".spec"));
    assert.equal(leakedSpecs.length, 0, "bootstrap must delete encoded command arguments before starting the MCP server");
    const exited = new Promise<void>(resolve => wrapper.once("exit", () => resolve()));
    wrapper.kill();
    await exited;
    let alive = true;
    for (let attempt = 0; attempt < 50; attempt++) {
      try {
        execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "if (Get-Process -Id " + descendantPid + " -ErrorAction SilentlyContinue) { exit 1 }"], { stdio: "ignore", windowsHide: true });
        alive = false;
        break;
      } catch {
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    }
    assert.equal(alive, false, "Job Object closure should terminate the MCP descendant");
  } finally {
    try { wrapper.kill(); } catch {}
    await rm(directory, { recursive: true, force: true });
  }
});
