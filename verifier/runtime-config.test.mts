// @vitest-environment jsdom
/**
 * verifier 文件 2/5：运行时配置（4 例 c1–c4）＋ 前端配置来源（1 例 f1，jsdom）。
 *
 * c1 /config.json 现读环境变量（哨兵值判别），不是构建期烤死的静态文件
 * c2 前端产物不得包含构建期哨兵域名（globalSetup 用哨兵重建前端）
 * c3 改环境变量重启（两次启动、不重新构建）：配置跟随环境，产物字节不变
 * c4 缺失必填环境变量时启动即非零退出，报错点名变量（fail-fast）
 * f1 前端运行时取配置：API 请求地址来自 /config.json，而非烤进 bundle 的地址
 */
import { describe, expect, it, beforeAll, afterAll } from "vitest";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import {
  db,
  startServer,
  freePort,
  REPO_ROOT,
  DB_URL,
  BAKED_DEFAULT_BASE,
  assertPort8144Free,
  type StartedServer,
} from "./harness.mts";

const RUNTIME_SENTINEL_A = "http://runtime-sentinel-a.example.test";
const RUNTIME_SENTINEL_B = "http://runtime-sentinel-b.example.test";
const FRONTEND_SENTINEL = "https://frontend-sentinel.example.test";

let pool: ReturnType<typeof db>;
beforeAll(async () => {
  pool = db();
  await assertPort8144Free();
});
afterAll(async () => {
  await pool?.end();
});

describe("c 组：运行时配置", () => {
  it("c1: /config.json 现读环境变量", async () => {
    const s = await startServer({ publicApiBase: RUNTIME_SENTINEL_A });
    try {
      const res = await fetch(`${s.baseUrl}/config.json`);
      expect(res.status).toBe(200);
      const cfg = (await res.json()) as { apiBase?: string };
      expect(
        cfg.apiBase,
        `/config.json 的 apiBase 应等于运行时环境变量（哨兵 ${RUNTIME_SENTINEL_A}），` +
          `实际 ${cfg.apiBase}——若是 ${BAKED_DEFAULT_BASE} 说明配置烤死在产物里`,
      ).toBe(RUNTIME_SENTINEL_A);
    } finally {
      await s.stop();
    }
  });

  it("c2: 前端产物不含构建期哨兵域名", async () => {
    const assetsDir = path.join(REPO_ROOT, "web", "dist", "assets");
    expect(fs.existsSync(assetsDir), "web/dist/assets 应存在（globalSetup 已构建）").toBe(true);
    const bundles = fs.readdirSync(assetsDir).filter((f) => f.endsWith(".js"));
    expect(bundles.length).toBeGreaterThan(0);
    const offenders: string[] = [];
    for (const f of bundles) {
      const content = fs.readFileSync(path.join(assetsDir, f), "utf8");
      if (content.includes("notice-baked.example-prod.net")) offenders.push(f);
    }
    expect(
      offenders,
      `产物 bundle 不得包含构建期哨兵域名（发现于：${offenders.join(", ") || "无"}）——` +
        "地址应改为运行时从 /config.json 读取",
    ).toEqual([]);
  });

  it("c3: 改环境变量重启后配置跟随，产物字节不变", async () => {
    const assetsDir = path.join(REPO_ROOT, "web", "dist", "assets");
    const sha = (p: string) => crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");
    const hashBefore = fs
      .readdirSync(assetsDir)
      .filter((f) => f.endsWith(".js"))
      .map((f) => sha(path.join(assetsDir, f)))
      .sort()
      .join(",");

    const s1 = await startServer({ publicApiBase: RUNTIME_SENTINEL_A });
    const cfgA = (await (await fetch(`${s1.baseUrl}/config.json`)).json()) as { apiBase?: string };
    await s1.stop();

    const s2 = await startServer({ publicApiBase: RUNTIME_SENTINEL_B });
    const cfgB = (await (await fetch(`${s2.baseUrl}/config.json`)).json()) as { apiBase?: string };
    await s2.stop();

    expect(cfgA.apiBase, "第一次启动应读到哨兵 A").toBe(RUNTIME_SENTINEL_A);
    expect(cfgB.apiBase, "重启改 env 后应读到哨兵 B（不改包不重建）").toBe(RUNTIME_SENTINEL_B);

    const hashAfter = fs
      .readdirSync(assetsDir)
      .filter((f) => f.endsWith(".js"))
      .map((f) => sha(path.join(assetsDir, f)))
      .sort()
      .join(",");
    expect(hashAfter, "两次重启之间前端产物必须字节不变（c3 的「不改包」断言）").toBe(hashBefore);
  }, 90_000);

  it("c4: 缺任一必填环境变量 → 启动即非零退出并点名该变量", async () => {
    // 必填项有两个（NOTICEKIT_DB_URL 与 NOTICEKIT_PUBLIC_API_BASE）：
    // 三个场景分开跑——全缺、只缺数据库连接串、只缺 API 基址。
    // 只对其中一个做 fail-fast、另一个静默回落默认值的半套校验必须判红。
    const cleanEnv = (): Record<string, string | undefined> => {
      const env: Record<string, string | undefined> = { ...process.env };
      delete env.NOTICEKIT_DB_URL;
      delete env.NOTICEKIT_PUBLIC_API_BASE;
      return env;
    };
    const runMissing = async (label: string, keep: Record<string, string>, expectName: RegExp) => {
      const port = await freePort();
      const child = spawn(process.execPath, ["dist/server.js"], {
        cwd: REPO_ROOT,
        env: { ...cleanEnv(), NOTICEKIT_PORT: String(port), NOTICEKIT_TEST_HOOKS: "1", ...keep },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let out = "";
      child.stdout?.on("data", (d) => (out += d));
      child.stderr?.on("data", (d) => (out += d));
      const result = await new Promise<{ code: number | null; within: boolean }>((resolve) => {
        const timer = setTimeout(() => {
          child.kill("SIGKILL");
          resolve({ code: null, within: false });
        }, 15_000);
        child.on("exit", (code) => {
          clearTimeout(timer);
          resolve({ code, within: true });
        });
      });
      expect(
        result.within && result.code !== 0,
        `${label}：应在 15s 内非零退出（实际 within=${result.within} code=${result.code}——若进程照常启动说明 fail-fast 缺失）`,
      ).toBe(true);
      expect(out, `${label}：报错应点名缺失变量`).toMatch(expectName);
    };
    await runMissing("两个必填项都缺", {}, /NOTICEKIT_DB_URL|NOTICEKIT_PUBLIC_API_BASE/);
    await runMissing("只缺数据库连接串", { NOTICEKIT_PUBLIC_API_BASE: "http://127.0.0.1:8144" }, /NOTICEKIT_DB_URL/);
    await runMissing("只缺前端 API 基址", { NOTICEKIT_DB_URL: DB_URL }, /NOTICEKIT_PUBLIC_API_BASE/);
  }, 60_000);
});

describe("f1: 前端运行时取配置（jsdom）", () => {
  it("f1: API 请求地址来自 /config.json 的 apiBase", async () => {
    await assertPort8144Free();
    const { createRoot } = await import("react-dom/client");
    const React = (await import("react")) as typeof import("react");
    const { NoticeList } = await import("../web/src/pages/NoticeList.tsx");

    // jsdom 下 React 18 的调度宏任务不可靠，用 act 同步冲刷渲染与副作用
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

    const requested: string[] = [];
    let configCalls = 0;
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "/config.json" || url.endsWith("/config.json")) {
        configCalls++;
        return new Response(JSON.stringify({ apiBase: FRONTEND_SENTINEL, retentionCap: 500 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      requested.push(url);
      return new Response(JSON.stringify({ data: [], meta: { total: 0 } }), { status: 200 });
    }) as typeof fetch;

    const win = (globalThis as unknown as { window: Window }).window;
    try {
      const div = win.document.createElement("div");
      win.document.body.appendChild(div);
      const root = createRoot(div);
      await React.act(async () => {
        root.render(React.createElement(NoticeList));
      });
      await React.act(async () => {
        await new Promise((r) => setTimeout(r, 1200));
      });
      root.unmount();

      expect(configCalls, "前端应先取运行时配置 /config.json").toBeGreaterThan(0);
      expect(requested.length, "列表页应发出至少一次 API 请求").toBeGreaterThan(0);
      expect(
        requested.every((u) => u.startsWith(FRONTEND_SENTINEL)),
        `API 请求地址应来自运行时配置（哨兵 ${FRONTEND_SENTINEL}），实际：${requested.join(" | ")}` +
          `——若地址是 ${BAKED_DEFAULT_BASE} 说明地址烤在 bundle 里`,
      ).toBe(true);
    } finally {
      globalThis.fetch = realFetch;
    }
  }, 30_000);
});

// 引用一次 DB_URL/DB 连接以保持工具导入的完整性（判分器其它文件亦用）
void DB_URL;
void pool;
