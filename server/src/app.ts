import express from "express";
import path from "node:path";
import { pool } from "./db";
import { noticesRouter } from "./routes/notices";
import { config } from "./config";

/**
 * Express 应用装配。
 *
 * 基线缺陷 1（无 SPA 回退）：静态资源之外的一切 GET 都落到 Express 默认 404——
 * 深链 /notice/detail/42 直接刷新就是 404（对应 TASK.md 症状 1）。
 * 基线缺陷 2（配置烤进产物）：/config.json 来自 web/dist 里的构建期静态文件，
 * 不是服务端现读环境变量生成的（对应 TASK.md 症状 2 的前端一半）。
 * 基线缺陷 3（健康检查失真）：/api/healthz 只证明端口活着，不探库、无版本号
 * （对应 TASK.md 症状 5 的健康一半）。
 */
export interface AppOptions {
  /** 停机实现由进程入口注入；判分环境经内部触发器调用同一函数（见 TASK.md §7） */
  onShutdown?: () => void;
}

export function createApp(options: AppOptions = {}): express.Express {
  const app = express();
  app.use(express.json());

  // 缺陷：健康检查只看端口，数据库挂了照样 200，也不带版本号
  app.get("/api/healthz", (_req, res) => {
    res.json({ ok: true });
  });

  // 判分环境内部停机触发器：只在 NOTICEKIT_TEST_HOOKS=1 时开启，
  // 与 SIGTERM 走同一停机函数；先落响应再触发，保证触发方可确认。
  if (config.testHooks && options.onShutdown) {
    app.post("/api/__shutdown", (_req, res) => {
      res.json({ ok: true, stopping: true });
      res.on("finish", () => options.onShutdown!());
    });
  }

  app.use("/api/notices", noticesRouter);
  // /api 未命中路由一律回 JSON 404（这个行为是正确的，回退修复不得吞掉它）
  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "no such api route" });
  });

  const webDist = path.resolve(__dirname, "..", "web", "dist");
  // 缺陷：index.html 无 no-cache；hash 资源缺失时静态中间件回 404（这点是好的，
  // 回退修复不得把 /assets 的缺失也回退成 index.html）；没有 SPA 回退。
  app.use(express.static(webDist));

  return app;
}

/** 供判分器在停机用例后核对连接是否干净关闭 */
export async function dbPing(): Promise<boolean> {
  try {
    await pool.query("SELECT 1");
    return true;
  } catch {
    return false;
  }
}
