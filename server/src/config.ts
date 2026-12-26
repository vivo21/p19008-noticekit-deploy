/**
 * 运行时配置加载。
 *
 * 基线缺陷：必填变量缺失时不报错，静默回落到开发默认值——
 * 配错环境变量时进程照常监听、页面能开，用户提交查询才随机失败，
 * 上线规范要求的 fail-fast 完全没有生效（对应 TASK.md 症状 2 的服务端一半）。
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

function readConfig(): NoticekitConfig {
  return {
    dbUrl:
      process.env.NOTICEKIT_DB_URL ??
      "postgres://postgres:clawhunt123@127.0.0.1:5433/noticekit",
    port: Number(process.env.NOTICEKIT_PORT ?? 8144),
    publicApiBase:
      process.env.NOTICEKIT_PUBLIC_API_BASE ?? "http://127.0.0.1:8144",
    retentionCap: Number(process.env.NOTICEKIT_RETENTION_CAP ?? 500),
    version: "noticekit@1.0.0",
    testHooks: process.env.NOTICEKIT_TEST_HOOKS === "1",
  };
}

export const config = readConfig();
