import { defineConfig } from "vitest/config";
import path from "node:path";
import { fileURLToPath } from "node:url";

const VERIFIER_DIR = path.dirname(fileURLToPath(import.meta.url));
const WEB_MODULES = path.resolve(VERIFIER_DIR, "..", "web", "node_modules");

/**
 * noticekit 判分配置。
 * - 判分文件只收 verifier/*.test.mts（5 个测试文件，26 例）
 * - fileParallelism=false：各文件共用同一个库与探针门店，串行保证可复现
 * - define 给基线前端代码注入与生产构建一致的缺省 API 地址（f1/f2 的哨兵）
 * - react/react-dom 别名到 web/node_modules：jsdom 前端用例（f1/f2）直接渲染
 *   web/src 下的 React 组件，依赖装在 web 包里
 */
export default defineConfig({
  resolve: {
    alias: {
      react: path.join(WEB_MODULES, "react"),
      "react-dom": path.join(WEB_MODULES, "react-dom"),
    },
  },
  esbuild: {
    // web/src 的 tsx 无 React 默认导入（Vite 自动运行时），判分内渲染走同一转换
    jsx: "automatic",
  },
  define: {
    __API_BASE__: JSON.stringify("http://127.0.0.1:8144"),
  },
  test: {
    include: ["verifier/*.test.mts"],
    globalSetup: ["verifier/global-setup.mts"],
    fileParallelism: false,
    testTimeout: 180_000,
    hookTimeout: 600_000,
    env: {
      NOTICEKIT_TEST_DB_URL: "postgres://postgres:clawhunt123@127.0.0.1:5433/noticekit",
    },
  },
});
