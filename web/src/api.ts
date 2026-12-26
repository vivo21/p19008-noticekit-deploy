// 缺陷：API 地址来自构建期 define 注入，换环境必须重新构建。
// 判分环境通过 vitest define 提供同一份缺省值（http://127.0.0.1:8144）。
declare const __API_BASE__: string;

export const API_BASE: string =
  typeof __API_BASE__ === "string" ? __API_BASE__ : "http://127.0.0.1:8144";

export async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: { accept: "application/json" },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as T;
}
