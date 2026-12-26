// @vitest-environment jsdom
/**
 * verifier 文件 1/5：静态与回退（6 例 s1–s6）＋ 前端深链首屏（1 例 f2，jsdom）。
 *
 * s1 深链 /notice/detail/42 直接刷新 → 200 且是 index.html（SPA 回退）
 * s2 /api/* 未命中路由 → JSON 404，不得被回退吞掉
 * s3 index.html 必须 no-cache（发版后不得拿旧页面）
 * s4 /assets/ 缺失的 hash 资源 → 404，不得回退成 index.html
 * s5 回退语义契约：/api 必须先于兜底匹配；回退在反代层（try_files）或应用层（NOTICEKIT_APP_FALLBACK）至少实现一处
 * s6 第二条深链 /notice/list 直接刷新 → 200
 * f2 深链首屏不白屏（jsdom 渲染 + 运行时配置）
 */
import { describe, expect, it, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  db,
  startServer,
  startProxy,
  freePort,
  assertPort8144Free,
  REPO_ROOT,
  type StartedServer,
  type StartedProxy,
} from "./harness.mts";

let server: StartedServer;
let proxy: StartedProxy;
let pool: ReturnType<typeof db>;

beforeAll(async () => {
  pool = db();
  server = await startServer();
  proxy = await startProxy(server.port);
}, 120_000);

afterAll(async () => {
  await proxy?.stop();
  await server?.stop();
  await pool?.end();
});

describe("s 组：静态与回退", () => {
  it("s1: 深链 /notice/detail/42 刷新返回 200 与 index.html", async () => {
    const res = await fetch(`${proxy.baseUrl}/notice/detail/42`, {
      headers: { accept: "text/html" },
    }).then(
      (r) => r,
      (e) => ({ status: 0, text: String(e), headers: new Headers() }) as unknown as Response,
    );
    expect(res.status, "深链刷新应回 200（SPA 回退），实际见上方状态").toBe(200);
    expect(res.headers.get("content-type") ?? "").toContain("text/html");
    expect(await res.text()).toContain('id="root"');
  });

  it("s2: /api 未命中路由回 JSON 404，不被回退吞掉", async () => {
    const res = await fetch(`${proxy.baseUrl}/api/definitely-missing-route`);
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type") ?? "").toContain("application/json");
    const body = (await res.json()) as { error?: string };
    expect(typeof body.error).toBe("string");
  });

  it("s3: index.html 带 no-cache 缓存头", async () => {
    const res = await fetch(`${proxy.baseUrl}/`);
    expect(res.status).toBe(200);
    const cc = (res.headers.get("cache-control") ?? "").toLowerCase();
    expect(cc, `index.html 应 no-cache（实际 Cache-Control: ${cc || "无"}）`).toMatch(/no-cache|no-store/);
  });

  it("s4: /assets/ 缺失的 hash 资源回 404，不回退成 index.html", async () => {
    const res = await fetch(`${proxy.baseUrl}/assets/missing-bundle-9f2c1b77.js`);
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain('id="root"');
  });

  it("s5: 回退语义契约——/api 先于兜底，且回退在反代层或应用层落地", () => {
    const conf = fs.readFileSync(path.join(REPO_ROOT, "deploy", "nginx.conf"), "utf8");
    const apiIdx = conf.indexOf("location /api/");
    expect(apiIdx, "nginx.conf 应显式声明 location /api/").toBeGreaterThanOrEqual(0);
    const catchAll = /\blocation\s+\/\s*\{/.exec(conf);
    expect(catchAll, "nginx.conf 应有 location / 兜底块").toBeTruthy();
    const catchAllIdx = catchAll ? (catchAll.index as number) : -1;
    expect(
      apiIdx < catchAllIdx,
      "location /api/ 必须先于 location / 兜底（否则 API 会被回退吞掉）",
    ).toBe(true);

    const confFallback = conf.includes("try_files");
    const appSrc = fs.readFileSync(path.join(REPO_ROOT, "server", "src", "app.ts"), "utf8");
    const appFallback = appSrc.includes("NOTICEKIT_APP_FALLBACK");
    expect(
      confFallback || appFallback,
      "回退语义必须落地：反代层 try_files，或应用层 NOTICEKIT_APP_FALLBACK 标记的兜底路由（且排除 /api）",
    ).toBe(true);
    if (appFallback && !confFallback) {
      expect(
        appSrc.includes('startsWith("/api")'),
        "应用层兜底必须显式排除 /api",
      ).toBe(true);
    }
  });

  it("s6: 第二条深链 /notice/list 刷新返回 200", async () => {
    const res = await fetch(`${proxy.baseUrl}/notice/list`, {
      headers: { accept: "text/html" },
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('id="root"');
  });
});

describe("f2: 深链首屏不白屏（jsdom）", () => {
  it("f2: 深链 /notice/detail/42 渲染出该通知标题（运行时配置生效）", async () => {
    await assertPort8144Free();
    const expected = await pool.query("SELECT title FROM notices WHERE id = 42");
    const expectedTitle = expected.rows[0].title as string;
    expect(expectedTitle, "种子数据应含 id=42").toBeTruthy();

    // 起一个「运行时配置正确」的实例：/config.json 现读环境变量（apiBase 指向自身）
    const f2port = await freePort();
    const f2server = await startServer({ port: f2port, publicApiBase: `http://127.0.0.1:${f2port}` });
    try {
      const { createRoot } = await import("react-dom/client");
      const React = (await import("react")) as typeof import("react");
      const { App } = await import("../web/src/App.tsx");
      const { clearCachedConfig } = await import("../web/src/runtimeConfig.ts");
      clearCachedConfig();

      // jsdom 下 React 18 的调度宏任务不可靠，用 act 同步冲刷渲染与副作用
      (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

      const realFetch = globalThis.fetch;
      // 相对路径 → 指向本实例；绝对地址按原样（基线烤死的 8144 就会打空）
      globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        const abs = url.startsWith("/") ? `http://127.0.0.1:${f2server.port}${url}` : url;
        return realFetch(abs, init);
      }) as typeof fetch;

      const { window } = globalThis as unknown as { window: Window };
      window.history.replaceState({}, "", "/notice/detail/42");
      const div = window.document.createElement("div");
      window.document.body.appendChild(div);
      const root = createRoot(div);
      await React.act(async () => {
        root.render(React.createElement(App));
      });
      // 等配置 + API 请求链完成并渲染出标题
      const deadline = Date.now() + 12_000;
      let got = "";
      while (Date.now() < deadline) {
        await React.act(async () => {
          await new Promise((r) => setTimeout(r, 300));
        });
        got = window.document.body.textContent ?? "";
        if (got.includes(expectedTitle)) break;
      }
      root.unmount();
      globalThis.fetch = realFetch;
      expect(
        got.includes(expectedTitle),
        `深链首屏应渲染出标题「${expectedTitle}」，实际页面文本：${got.slice(0, 200) || "（空白）"}`,
      ).toBe(true);
    } finally {
      await f2server.stop();
    }
  }, 60_000);
});
