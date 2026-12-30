import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";

const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
writeFileSync(process.env.MCP_TREE_PID_FILE, String(child.pid));
await import("./stdio-mcp-server.mjs");
