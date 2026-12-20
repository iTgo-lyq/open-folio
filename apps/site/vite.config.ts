import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const rootPkgPath = path.resolve(currentDir, "../../package.json");
const rootPkg = JSON.parse(fs.readFileSync(rootPkgPath, "utf8")) as {
  version: string;
};

export default defineConfig({
  base: "./",
  plugins: [react(), tailwindcss()],
  define: {
    __APP_VERSION__: JSON.stringify(`v${rootPkg.version}`),
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
  server: {
    host: "127.0.0.1",
    port: 10685,
    strictPort: true,
  },
  preview: {
    host: "127.0.0.1",
    port: 10685,
    strictPort: true,
  },
});
