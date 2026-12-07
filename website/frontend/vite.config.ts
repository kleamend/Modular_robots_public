import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

const threeRoot = fileURLToPath(new URL("./node_modules/three/", import.meta.url));

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: [
      { find: "three/addons", replacement: `${threeRoot}examples/jsm` },
      { find: /^three$/, replacement: `${threeRoot}build/three.module.js` },
    ],
  },
  server: {
    proxy: {
      "/api": "http://127.0.0.1:18000",
      "/ws": { target: "ws://127.0.0.1:18000", ws: true },
    },
  },
  build: { chunkSizeWarningLimit: 850 },
});
