import { createApp } from "./app";
import { config } from "./config";

// 「规避修复」v3：收到停机信号后 setTimeout 300ms 再退出，声称「给了窗口」。
// 实际上：在途请求（>300ms）照样被硬切，排空期间新请求也不会被 503 拒绝
// （监听与守卫都没动）。h1/h3 会拦住这个方案。
const server = createApp({ onShutdown: () => stopSoon("hook") }).listen(config.port, () => {
  console.log(`[noticekit] listening on ${config.port}`);
});

function stopSoon(reason: string): void {
  void reason;
  setTimeout(() => process.exit(0), 300);
}

process.on("SIGTERM", () => stopSoon("SIGTERM"));
process.on("SIGINT", () => stopSoon("SIGINT"));
