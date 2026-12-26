// 参考解：API 地址来自运行时配置（/config.json，服务端现读环境变量生成），
// 构建产物里不含任何环境域名。f1 用「配置哨兵」判别：请求地址必须来自运行时配置。
import { loadRuntimeConfig } from "./runtimeConfig";

export async function getJson<T>(path: string): Promise<T> {
  const cfg = await loadRuntimeConfig();
  const res = await fetch(`${cfg.apiBase}${path}`, {
    headers: { accept: "application/json" },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as T;
}
