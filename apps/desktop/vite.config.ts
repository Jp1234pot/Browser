import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const appRoot = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  root: resolve(appRoot, "src/renderer"),
  plugins: [react(), tailwindcss()],
  base: "./",
  server: { host: "127.0.0.1", port: 5173, strictPort: true },
  build: { outDir: resolve(appRoot, "dist/renderer"), emptyOutDir: true }
});
