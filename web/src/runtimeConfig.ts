/**
 * 运行时配置（参考解，前端侧）。
 *
 * 修复点：应用启动后从同源 /config.json 读取 API 基址——
 * 该文件由服务端现读环境变量动态生成（server/src/app.ts），
 * 换环境只需改环境变量重启，不需要重新构建（对应 TASK.md 症状 2）。
 */
export interface RuntimeConfig {
  apiBase: string;
  retentionCap: number;
  version: string;
}

let cached: RuntimeConfig | null = null;

export async function loadRuntimeConfig(): Promise<RuntimeConfig> {
  if (cached) return cached;
  const res = await fetch("/config.json");
  if (!res.ok) throw new Error(`config unavailable: HTTP ${res.status}`);
  const cfg = (await res.json()) as Partial<RuntimeConfig>;
  if (!cfg.apiBase) throw new Error("config.apiBase missing");
  cached = {
    apiBase: cfg.apiBase,
    retentionCap: cfg.retentionCap ?? 500,
    version: cfg.version ?? "",
  };
  return cached;
}

/** 配置刷新钩子：判分前端用例（f1/f2）之间重置缓存，也供运维热刷新使用 */
export function clearCachedConfig(): void {
  cached = null;
}
