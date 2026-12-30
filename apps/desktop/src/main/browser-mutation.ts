export type MutationSnapshot = {
  url: string;
  title: string;
  domHash: string;
  elementCount: number;
  localStorage: Record<string, string>;
  sessionStorage: Record<string, string>;
  forms: Array<{ key: string; value: string; sensitive: boolean }>;
  cookies: Array<{ key: string; valueHash: string }>;
  domTruncated: boolean;
};

import type { AgentMutationEvidence } from "@browser/shared";

export type MutationEvidence = AgentMutationEvidence;
/*
  tool: string;
  beforeUrl: string;
  afterUrl: string;
  urlChanged: boolean;
  titleChanged: boolean;
  domChanged: boolean;
  domTruncated: boolean;
  elementsBefore: number;
  elementsAfter: number;
  storageChanges: Array<{ area: "localStorage" | "sessionStorage"; key: string; change: "added" | "removed" | "changed" }>;
  cookieChanges: Array<{ cookie: string; change: "added" | "removed" | "changed" }>;
  formChanges: Array<{ field: string; change: "added" | "removed" | "changed"; sensitive: boolean }>;
*/

function diffMap(before: Record<string, string>, after: Record<string, string>, area: "localStorage" | "sessionStorage") {
  const changes: MutationEvidence["storageChanges"] = [];
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (!(key in before)) changes.push({ area, key, change: "added" });
    else if (!(key in after)) changes.push({ area, key, change: "removed" });
    else if (before[key] !== after[key]) changes.push({ area, key, change: "changed" });
  }
  return changes;
}

export function buildMutationEvidence(tool: string, before: MutationSnapshot, after: MutationSnapshot): MutationEvidence {
  const cookieMap = (items: MutationSnapshot["cookies"]) => new Map(items.map(item => [item.key, item.valueHash]));
  const beforeCookies = cookieMap(before.cookies);
  const afterCookies = cookieMap(after.cookies);
  const cookieChanges: MutationEvidence["cookieChanges"] = [];
  for (const key of new Set([...beforeCookies.keys(), ...afterCookies.keys()])) {
    if (!beforeCookies.has(key)) cookieChanges.push({ cookie: key, change: "added" });
    else if (!afterCookies.has(key)) cookieChanges.push({ cookie: key, change: "removed" });
    else if (beforeCookies.get(key) !== afterCookies.get(key)) cookieChanges.push({ cookie: key, change: "changed" });
  }
  const beforeForms = new Map(before.forms.map(item => [item.key, item]));
  const afterForms = new Map(after.forms.map(item => [item.key, item]));
  const formChanges: MutationEvidence["formChanges"] = [];
  for (const key of new Set([...beforeForms.keys(), ...afterForms.keys()])) {
    const left = beforeForms.get(key);
    const right = afterForms.get(key);
    if (!left) formChanges.push({ field: key, change: "added", sensitive: right?.sensitive ?? false });
    else if (!right) formChanges.push({ field: key, change: "removed", sensitive: left.sensitive });
    else if (left.value !== right.value) formChanges.push({ field: key, change: "changed", sensitive: left.sensitive || right.sensitive });
  }
  return {
    tool,
    beforeUrl: before.url,
    afterUrl: after.url,
    urlChanged: before.url !== after.url,
    titleChanged: before.title !== after.title,
    domChanged: before.domHash !== after.domHash,
    domTruncated: before.domTruncated || after.domTruncated,
    elementsBefore: before.elementCount,
    elementsAfter: after.elementCount,
    storageChanges: [
      ...diffMap(before.localStorage, after.localStorage, "localStorage"),
      ...diffMap(before.sessionStorage, after.sessionStorage, "sessionStorage")
    ].slice(0, 512),
    cookieChanges: cookieChanges.slice(0, 256),
    formChanges: formChanges.slice(0, 256)
  };
}
