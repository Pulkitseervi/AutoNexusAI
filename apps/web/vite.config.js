import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

const currentDirectory = dirname(fileURLToPath(import.meta.url));
export default defineConfig(({ mode }) => {
  const envDirectory = resolve(currentDirectory, "../..");
  const apiProxy = {
    "/api": {
      target: loadEnv(mode, envDirectory, "API_PROXY_").API_PROXY_TARGET || "http://127.0.0.1:3001",
      changeOrigin: true,
    },
  };

  return {
    envDir: envDirectory,
    plugins: [react(), tailwindcss()],
    server: {
      proxy: apiProxy,
    },
    preview: {
      proxy: apiProxy,
    },
    build: {
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [
              {
                name: "supabase",
                test: /node_modules[\\/]@supabase[\\/]/,
                priority: 10,
              },
            ],
          },
        },
      },
    },
  };
});
