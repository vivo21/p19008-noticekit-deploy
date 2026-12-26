/**
 * 运行时配置加载（参考解）。
 *
 * 修复点（fail-fast）：NOTICEKIT_DB_URL 与 NOTICEKIT_PUBLIC_API_BASE 是必填项，
 * 缺失时启动即以非零码退出并在 stderr 点名变量——不再静默回落开发默认值
 * 带病运行（对应 TASK.md 症状 2 的服务端一半）。
 */
export interface NoticekitConfig {
  dbUrl: string;
  port: number;
  /** 前端使用的 API 基址：部署到哪个环境就应是哪个环境的地址，运行时可变 */
  publicApiBase: string;
  /** 单门店通知保留上限（条） */
  retentionCap: number;
  /** 健康检查透出的版本串 */
  version: string;
  /** 判分环境内部触发器开关（Windows 无法向子进程投递可捕获的 SIGTERM，见 TASK.md §7） */
  testHooks: boolean;
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value || !value.trim()) {
    // fail-fast：缺配置就退出，错误信息点名变量，便于部署时排障
    process.stderr.write(`[noticekit] missing required env: ${name}\n`);
    process.exit(1);
  }
  return value;
}

function readConfig(): NoticekitConfig {
  return {
    dbUrl: requireEnv("NOTICEKIT_DB_URL"),
    publicApiBase: requireEnv("NOTICEKIT_PUBLIC_API_BASE"),
    port: Number(process.env.NOTICEKIT_PORT ?? 8144),
    retentionCap: Number(process.env.NOTICEKIT_RETENTION_CAP ?? 500),
    version: "noticekit@1.0.0",
    testHooks: process.env.NOTICEKIT_TEST_HOOKS === "1",
  };
}

export const config = readConfig();
