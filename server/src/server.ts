import { createApp } from "./app";
import { config } from "./config";

/**
 * 进程入口。
 *
 * 基线缺陷（停机即断）：收到终止信号后直接退出——
 * 在途请求被硬切，反代与客户端看到的是连接重置；也不给排空窗口
 * （对应 TASK.md 症状 5 的停机一半）。
 *
 * 判分环境说明：Windows 无法向子进程投递可被捕获的 SIGTERM（实测：
 * 子进程的 SIGTERM 处理器不执行，进程直接被终止），因此提供内部触发器
 * POST /api/__shutdown（仅在 NOTICEKIT_TEST_HOOKS=1 时开启）。修复必须让
 * 两种入口走同一条停机路径（见 TASK.md §7）。
 */
const server = createApp({ onShutdown: stopNow }).listen(config.port, () => {
  console.log(`[noticekit] listening on ${config.port}`);
});

function stopNow(): void {
  void server;
  process.exit(0);
}

process.on("SIGTERM", stopNow);
process.on("SIGINT", stopNow);
