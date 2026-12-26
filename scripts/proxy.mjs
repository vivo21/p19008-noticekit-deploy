#!/usr/bin/env node
/**
 * 以等价语义复现 deploy/nginx.conf（本机与判分环境均无 nginx / docker，映射关系见 conf 注释）。
 *
 * 基线版：与 nginx.conf 的「location / 全量透传」一致——
 * 所有请求原样转发给应用，无静态分流、无 SPA 回退、无缓存头处理。
 * 深链 404 由应用侧无回退导致，本代理不改变这一行为。
 *
 * 环境变量：
 *   NOTICEKIT_UPSTREAM_PORT  应用端口（默认 8144）
 *   NOTICEKIT_PROXY_PORT     代理监听端口（默认 8143）
 */
import http from "node:http";

const UPSTREAM_PORT = Number(process.env.NOTICEKIT_UPSTREAM_PORT ?? 8144);
const PORT = Number(process.env.NOTICEKIT_PROXY_PORT ?? 8143);

http
  .createServer((req, res) => {
    const proxied = http.request(
      {
        host: "127.0.0.1",
        port: UPSTREAM_PORT,
        path: req.url,
        method: req.method,
        headers: { ...req.headers, host: `127.0.0.1:${UPSTREAM_PORT}` },
      },
      (ur) => {
        res.writeHead(ur.statusCode ?? 502, ur.headers);
        ur.pipe(res);
      },
    );
    proxied.on("error", () => {
      if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain" });
      res.end("bad gateway");
    });
    req.pipe(proxied);
  })
  .listen(PORT, () => {
    console.log(`[proxy] ${PORT} -> ${UPSTREAM_PORT} (passthrough, baseline)`);
  });
