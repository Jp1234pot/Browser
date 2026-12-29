/// <reference types="vite/client" />

import type { BrowserAPI } from "@browser/shared";

declare global {
  interface Window {
    browser: BrowserAPI;
  }
}
