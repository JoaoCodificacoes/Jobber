import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";

export default defineConfig({
  plugins: [react()],
  build: {
    outDir: path.resolve(__dirname, "../public"),
    emptyOutDir: true,
    sourcemap: false,
  },
  server: {
    port: 5173,
    proxy: {
      "/config.js": "http://localhost:8787",
      "/jobs": "http://localhost:8787",
      "/applications": "http://localhost:8787",
      "/drafts": "http://localhost:8787",
      "/draft": "http://localhost:8787",
      "/chat": "http://localhost:8787",
      "/ai": "http://localhost:8787",
      "/profile": "http://localhost:8787",
      "/digest": "http://localhost:8787",
      "/facts": "http://localhost:8787",
    },
  },
});
