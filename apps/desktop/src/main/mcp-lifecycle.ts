export async function stopMcpTransport(
  pid: number | undefined,
  closeClient: (() => Promise<unknown>) | undefined,
  killProcess: (pid: number, signal: "SIGTERM" | "SIGKILL") => void,
  wait: (ms: number) => Promise<void>,
  isAlive?: (pid: number) => boolean
) {
  let graceful = false;
  if (closeClient) {
    try { await closeClient(); graceful = true; } catch { /* Force-stop below. */ }
  }
  if (pid && (!graceful || isAlive?.(pid))) {
    try { killProcess(pid, "SIGTERM"); } catch { return false; }
    await wait(750);
    if (!isAlive || isAlive(pid)) {
      try { killProcess(pid, "SIGKILL"); } catch { /* The child may have exited. */ }
    }
  }
  return graceful;
}