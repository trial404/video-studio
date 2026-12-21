import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@shared": path.resolve(__dirname, "shared"),
      "@": path.resolve(__dirname, "src"),
    },
  },
  server: {
    host: "127.0.0.1",
    port: 8797,
    strictPort: true,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:8796",
        changeOrigin: true,
      },
      "/media": {
        target: "http://127.0.0.1:8796",
        changeOrigin: true,
      },
      "/shaders": {
        target: "http://127.0.0.1:8796",
        changeOrigin: true,
      },
      "/luts": {
        target: "http://127.0.0.1:8796",
        changeOrigin: true,
      },
      "/mcp": {
        target: "http://127.0.0.1:8796",
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: "dist",
    sourcemap: true,
  },
});
