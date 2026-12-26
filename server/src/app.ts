import express from "express";
import path from "node:path";
import { pool } from "./db";
import { noticesRouter } from "./routes/notices";
import { config } from "./config";
import type { DrainTracker } from "./drain";

/**
 * Express 应用装配（参考解）。
 *
 * 修复点：
 * 1. 健康检查探库并带版本串：SELECT 1 通过 → 200 {ok,db:"up",version}；
 *    库不可达 → 503 {ok:false,db:"down"}（对应 TASK.md 症状 5 的健康一半）。
 * 2. /config.json 由服务端现读环境变量动态生成（对应症状 2 的前端一半），
 *    构建产物里不再有烤死的配置文件。
 * 3. 排空守卫：停机开始后新请求一律 503（监听口保持打开，不是拒连）；
 *    在途请求继续完整处理；在途响应落盘后通知 onSettled，由进程入口关闭监听退出。
 */
export interface AppOptions {
  /** 停机实现由进程入口注入；判分环境经内部触发器调用同一函数（见 TASK.md §7） */
  onShutdown?: () => void;
  /** 进程入口注入的「是否正在排空」查询；守卫与在途响应收尾共用 */
  isStopping?: () => boolean;
  /** 在途请求计数器（drain.ts），判分 h1/h3 的排空窗口依赖它 */
  tracker?: DrainTracker;
  /** 停机开始后最后一个在途请求落盘时回调 */
  onSettled?: () => void;
}

export function createApp(options: AppOptions = {}): express.Express {
  const app = express();
  app.use(express.json());

  // 排空守卫（必须是链上第一个）：停机开始后新请求 503；
  // 在途请求已越过本守卫，继续完整处理；响应结束后计数减一，
  // 若此时已无任何在途请求则通知进程入口收尾。
  app.use((req, res, next) => {
    if (options.isStopping?.()) {
      res.status(503).json({ error: "stopping" });
      return;
    }
    options.tracker?.enter();
    res.on("finish", () => {
      options.tracker?.exit();
      if (options.isStopping?.() && (options.tracker?.isIdle() ?? true)) {
        options.onSettled?.();
      }
    });
    next();
  });

  // 健康检查：探库 + 版本串
  app.get("/api/healthz", async (_req, res) => {
    try {
      await pool.query("SELECT 1");
      res.json({ ok: true, db: "up", version: config.version });
    } catch {
      res.status(503).json({ ok: false, db: "down", version: config.version });
    }
  });

  // 判分环境内部停机触发器：与 SIGTERM 走同一停机函数；先落响应再触发。
  if (config.testHooks && options.onShutdown) {
    app.post("/api/__shutdown", (_req, res) => {
      res.json({ ok: true, stopping: true });
      res.on("finish", () => options.onShutdown!());
    });
  }

  app.use("/api/notices", noticesRouter);
  // /api 未命中路由一律回 JSON 404（回退修复不得吞掉它）
  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "no such api route" });
  });

  // 运行时配置端点：现读环境变量，改环境不用重新构建。
  // 注册在静态服务之前，构建产物里也不再带烤死的 config.json。
  app.get("/config.json", (_req, res) => {
    res.set("Cache-Control", "no-cache");
    res.json({
      apiBase: config.publicApiBase,
      retentionCap: config.retentionCap,
      version: config.version,
    });
  });

  const webDist = path.resolve(__dirname, "..", "web", "dist");
  // 静态资源：hash 资源长缓存；index.html no-cache（发版后不得拿旧页面）。
  // /assets 的缺失仍由静态中间件回 404，不回退成 index.html。
  app.use(
    express.static(webDist, {
      setHeaders(res, filePath) {
        if (filePath.endsWith("index.html")) {
          res.set("Cache-Control", "no-cache");
        }
      },
    }),
  );

  // NOTICEKIT_APP_FALLBACK: 应用层 SPA 回退（alt-ref 与参考解的差异点：
  // 参考解把回退放在反代层 try_files，本实现放在应用侧）——
  // 仅 GET 且接受 HTML 的路径回 index.html；/api 一律排除（startsWith("/api")），
  // JSON 404 语义不受影响；/assets 的 404 也先于本兜底。
  app.use((req, res, next) => {
    if (req.method !== "GET") return next();
    if (req.path.startsWith("/api")) return next();
    const accept = String(req.headers.accept ?? "");
    if (!accept.includes("text/html")) return next();
    res.set("Cache-Control", "no-cache");
    res.sendFile(path.join(webDist, "index.html"), (err) => {
      if (err && !res.headersSent) res.status(500).end();
    });
  });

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
