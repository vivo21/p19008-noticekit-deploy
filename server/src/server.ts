import { createApp } from "./app";
import { config } from "./config";
import { createDrainTracker } from "./drain";

/**
 * 进程入口（参考解）。
 *
 * 修复点（优雅停机）：收到停机信号后先标记排空——监听口保持打开、
 * 新请求由守卫回 503、在途请求继续完整处理；最后一个在途请求落盘后
 * server.close 退出；排空超过 4.5s 强制退出兜底（h2 上限 5s 内）。
 *
 * 两种入口走同一条停机路径：
 * - POSIX：SIGTERM / SIGINT 信号处理器；
 * - Windows 判分环境：POST /api/__shutdown（NOTICEKIT_TEST_HOOKS=1 时开启）——
 *   Windows 无法向子进程投递可捕获的 SIGTERM（实测处理器不执行），见 TASK.md §7。
 */
let stopping = false;
let settled = false;

const tracker = createDrainTracker();

const server = createApp({
  onShutdown: () => beginDrain("hook"),
  isStopping: () => stopping,
  tracker,
  onSettled: () => finishDrain("in-flight settled"),
}).listen(config.port, () => {
  console.log(`[noticekit] listening on ${config.port}`);
});

function beginDrain(reason: string): void {
  if (stopping) return;
  stopping = true;
  console.log(`[noticekit] draining (${reason})`);
  // 关掉空闲 keep-alive 连接；活跃连接上的在途请求继续处理
  server.closeIdleConnections?.();
  if (tracker.isIdle()) finishDrain("no in-flight");
  // 兜底：排空不超过 4.5s（h2 上限 5s）
  setTimeout(() => process.exit(0), 4500).unref();
}

function finishDrain(reason: string): void {
  if (settled) return;
  settled = true;
  console.log(`[noticekit] ${reason}, closing`);
  server.close(() => {
    console.log("[noticekit] closed, exiting");
    process.exit(0);
  });
}

process.on("SIGTERM", () => beginDrain("SIGTERM"));
process.on("SIGINT", () => beginDrain("SIGINT"));
