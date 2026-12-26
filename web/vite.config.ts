import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

/**
 * 基线缺陷（配置烤进产物）：__API_BASE__ 由 define 在构建期注入——
 * 部署到哪个环境就得用哪个环境的值重新构建，否则前端打的是旧地址。
 * 修复方向：产物里不出现任何环境域名，地址改为运行时从 /config.json 读取。
 */
export default defineConfig({
  root: __dirname,
  plugins: [react()],
  define: {
    __API_BASE__: JSON.stringify(
      process.env.NOTICEKIT_BUILD_API_BASE ?? "http://127.0.0.1:8144",
    ),
  },
  build: {
    outDir: "dist",
  },
});
