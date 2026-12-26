import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

/**
 * 参考解：不再把 API 地址 define 进产物——
 * 地址运行时从 /config.json 读取（web/src/runtimeConfig.ts），
 * 换环境改环境变量重启即可，不重新构建（对应 TASK.md 症状 2）。
 */
export default defineConfig({
  root: __dirname,
  plugins: [react()],
  build: {
    outDir: "dist",
  },
});
