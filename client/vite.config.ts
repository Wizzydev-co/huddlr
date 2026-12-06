import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  // In development the API and sockets go through Vite, so the app and server share one origin
  // (same as production when the server serves the client).
  const target = env.DEV_SERVER_PROXY ?? "http://localhost:4000";
  return {
    plugins: [react(), tailwindcss()],
    server: {
      port: 5173,
      strictPort: true,
      proxy: {
        "/api": { target, changeOrigin: false },
        "/health": { target },
        "/socket.io": { target, ws: true },
      },
    },
    build: { sourcemap: true },
  };
});
