#!/usr/bin/env node
/**
 * 以等价语义复现 deploy/nginx.conf（参考解版）。
 *
 * 修复点（与 nginx.conf 一一对应，注释里的「语义 #n」即 conf 里的修复点）：
 *   #1 /api/* 与 /config.json 反代到应用（运行时配置由应用现读环境变量）
 *   #2 /assets/* 只回真实文件，缺失回 404（不回退成 index.html）
 *   #3 其余 GET：文件存在给文件，否则回 index.html（SPA 回退，深链刷新 200）
 *   #4 index.html no-cache；hash 资源 immutable 长缓存
 *
 * 环境变量：
 *   NOTICEKIT_UPSTREAM_PORT  应用端口（默认 8144）
 *   NOTICEKIT_PROXY_PORT     代理监听端口（默认 8143）
 *   NOTICEKIT_WEB_DIST       静态产物目录（默认 <repo>/web/dist）
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const UPSTREAM_PORT = Number(process.env.NOTICEKIT_UPSTREAM_PORT ?? 8144);
const PORT = Number(process.env.NOTICEKIT_PROXY_PORT ?? 8143);
const WEB_DIST = process.env.NOTICEKIT_WEB_DIST || path.resolve(process.cwd(), "web", "dist");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".map": "application/json",
  ".woff2": "font/woff2",
};

function serveFile(res, filePath, cacheControl) {
  const ext = path.extname(filePath).toLowerCase();
  const body = fs.readFileSync(filePath);
  res.writeHead(200, {
    "content-type": MIME[ext] ?? "application/octet-stream",
    "cache-control": cacheControl,
  });
  res.end(body);
}

function proxyToUpstream(req, res) {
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
}

http
  .createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const pathname = decodeURIComponent(url.pathname);

    // 语义 #1：API 与运行时配置一律反代
    if (pathname === "/config.json" || pathname.startsWith("/api/")) {
      proxyToUpstream(req, res);
      return;
    }

    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "method not allowed" }));
      return;
    }

    // 语义 #2：/assets/ 只回真实文件，缺失 404
    if (pathname.startsWith("/assets/")) {
      const filePath = path.join(WEB_DIST, pathname);
      if (!filePath.startsWith(WEB_DIST) || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
        res.writeHead(404, { "content-type": "text/plain" });
        res.end("not found");
        return;
      }
      serveFile(res, filePath, "public, immutable, max-age=31536000");
      return;
    }

    // 语义 #3 + #4：其余 GET——文件存在给文件，否则回 index.html；index no-cache
    const candidate = pathname === "/" ? "/index.html" : pathname;
    const filePath = path.join(WEB_DIST, candidate);
    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      if (candidate === "/index.html") {
        serveFile(res, filePath, "no-cache");
      } else {
        serveFile(res, filePath, "no-cache");
      }
      return;
    }
    serveFile(res, path.join(WEB_DIST, "index.html"), "no-cache");
  })
  .listen(PORT, () => {
    console.log(`[proxy] ${PORT} -> ${UPSTREAM_PORT} (static + try_files fallback, solution)`);
  });
