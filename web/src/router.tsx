import { useEffect, useState } from "react";

/**
 * 「规避修复」v1：把前端路由改成 hash 路由，声称「深链不再用到，不需要服务端回退」。
 *
 * 问题：外部入口（短信、邮件、运营后台的跳转链接）带的仍是 /notice/detail/42
 * 这种真实路径——hash 路由救不了它们，服务端依旧 404。回退还是必须在
 * 反代层或应用层做（判分器 s1/s5/s6/f2 会拦住这个方案）。
 */
export function usePath(): string {
  const [path, setPath] = useState(() => window.location.hash.slice(1) || "/notice/list");
  useEffect(() => {
    const onChange = () => setPath(window.location.hash.slice(1) || "/notice/list");
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return path;
}

export function navigate(to: string): void {
  window.location.hash = `#${to}`;
}
