export function browserSessionPartition(tabId: string, agent = false) {
  if (!tabId || tabId.length > 128) throw new Error("Invalid browser tab id.");
  return agent ? "agent-" + tabId : "persist:browser-tab-" + tabId;
}
