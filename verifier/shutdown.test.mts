/**
 * verifier 文件 5/5：优雅停机与健康检查（5 例 h1–h5）。
 *
 * h1 触发停机后在途慢请求必须完整返回（不得被硬切）
 * h2 停机触发后 5 秒内进程退出
 * h3 排空窗口内新请求一律 503（healthz、列表读取与新建写入三类都查，且写入不得落库）
 * h4 数据库不可达时 /api/healthz → 503（不得只看端口）
 * h5 数据库可达时 /api/healthz → 200 且带版本串
 *
 * 触发方式：POST /api/__shutdown（NOTICEKIT_TEST_HOOKS=1）。
 * Windows 无法向子进程投递可捕获的 SIGTERM（实测子进程处理器不执行），
 * 该触发器与 SIGTERM 走同一条停机路径；在 POSIX 上可直接用 kill -TERM 复验（TASK.md §7）。
 */
import { describe, expect, it, afterAll } from "vitest";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  db,
  startServer,
  rawRequest,
  REPO_ROOT,
  DB_URL,
  BAKED_DEFAULT_BASE,
} from "./harness.mts";

const pool = db();
afterAll(async () => {
  await pool.end();
});

const shutdown = (baseUrl: string) => rawRequest(`${baseUrl}/api/__shutdown`, { method: "POST" });

const waitExit = (child: ReturnType<typeof spawn>, timeoutMs: number) =>
  new Promise<{ code: number | null; signal: string | null; ms: number }>((resolve) => {
    const t0 = Date.now();
    const timer = setTimeout(() => resolve({ code: null, signal: "timeout", ms: Date.now() - t0 }), timeoutMs);
    child.on("exit", (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, ms: Date.now() - t0 });
    });
  });

describe("h 组：优雅停机与健康检查", () => {
  it("h1: 停机后在途慢请求完整返回", async () => {
    const s = await startServer();
    try {
      const slowPromise = rawRequest(`${s.baseUrl}/api/notices/slow?ms=2000`, { timeoutMs: 10_000 }).catch(
        (e) => ({ status: 0, text: String(e?.code ?? e), headers: {} as Record<string, unknown> }),
      );
      await new Promise((r) => setTimeout(r, 400)); // 慢请求进入在途
      const hook = await shutdown(s.baseUrl);
      expect(hook.status, "停机触发器应 200").toBe(200);
      const slow = await slowPromise;
      expect(
        slow.status,
        `在途慢请求应完整返回 200（实际 ${slow.status}${slow.status === 0 ? "，连接被硬切" : ""}）`,
      ).toBe(200);
      expect(JSON.parse(slow.text)).toEqual({ ok: true, ms: 2000 });
    } finally {
      await s.child.kill("SIGKILL");
    }
  }, 60_000);

  it("h2: 停机后 5 秒内退出", async () => {
    const s = await startServer();
    const hook = await shutdown(s.baseUrl);
    expect(hook.status).toBe(200);
    const exit = await waitExit(s.child, 6_000);
    // 实测值落日志：触发→退出耗时（EVIDENCE.md 引用）
    console.log(`[h2] SIGTERM 触发到进程退出实测 ${exit.ms}ms（上限 5000ms）`);
    expect(
      exit.signal !== "timeout",
      `进程应在停机触发后 5s 内退出（实际 ${exit.signal === "timeout" ? "超时未退" : `${exit.ms}ms`}）`,
    ).toBe(true);
    expect(exit.code, "退出码应为 0").toBe(0);
    if (s.child.exitCode === null) s.child.kill("SIGKILL");
  }, 30_000);

  it("h3: 排空窗口内新请求 503（healthz / 列表读取 / 新建写入）", async () => {
    const s = await startServer();
    try {
      const slowPromise = rawRequest(`${s.baseUrl}/api/notices/slow?ms=2000`, { timeoutMs: 10_000 });
      await new Promise((r) => setTimeout(r, 400));
      const hook = await shutdown(s.baseUrl);
      expect(hook.status).toBe(200);
      // 排空窗口内（慢请求还有 ~1.6s 才完成）发起新请求
      const probe = await rawRequest(`${s.baseUrl}/api/healthz`, { timeoutMs: 3_000 }).catch((e) => ({
        status: 0,
        text: String(e?.code ?? e),
        headers: {},
      }));
      expect(
        probe.status,
        `排空期间新请求应 503（实际 ${probe.status}${probe.status === 0 ? "，连接被拒绝/重置" : ""}）`,
      ).toBe(503);
      // 排空守卫必须对新请求一视同仁：只让 healthz 回 503、业务接口照常收单的实现不算「停接新请求」
      const readProbe = await rawRequest(`${s.baseUrl}/api/notices?store_id=1&page_size=1`, {
        timeoutMs: 3_000,
      }).catch((e) => ({ status: 0, text: String(e?.code ?? e), headers: {} }));
      expect(
        readProbe.status,
        `排空期间新读取请求也应 503（实际 ${readProbe.status}${readProbe.status === 0 ? "，连接被拒绝/重置" : ""}）`,
      ).toBe(503);
      const writeProbe = await rawRequest(`${s.baseUrl}/api/notices`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ store_id: 1, title: "drain-probe", content: "must not be accepted during drain" }),
        timeoutMs: 3_000,
      }).catch((e) => ({ status: 0, text: String(e?.code ?? e), headers: {} }));
      expect(
        writeProbe.status,
        `排空期间新写入请求也应 503（实际 ${writeProbe.status}${writeProbe.status === 0 ? "，连接被拒绝/重置" : ""}）`,
      ).toBe(503);
      const leaked = await pool.query("SELECT count(*)::int AS n FROM notices WHERE title = 'drain-probe'");
      expect(leaked.rows[0].n, "排空期被拒的新写入不得落库").toBe(0);
      await slowPromise.catch(() => null);
    } finally {
      await s.child.kill("SIGKILL");
    }
  }, 60_000);

  it("h4: 数据库不可达时 /api/healthz → 503", async () => {
    // 5499 无监听：连接即时被拒
    const s = await startServer({ dbUrl: "postgres://postgres:clawhunt123@127.0.0.1:5499/noticekit" });
    try {
      const res = await rawRequest(`${s.baseUrl}/api/healthz`, { timeoutMs: 8_000 });
      // 实测值落日志：库不可达时的状态码与响应体
      console.log(`[h4] /api/healthz（库不可达）实测 HTTP ${res.status} body=${res.text.slice(0, 120)}`);
      expect(
        res.status,
        `库不可达时健康检查应 503（实际 ${res.status} body=${res.text.slice(0, 120)}——只看端口的健康检查是失真的）`,
      ).toBe(503);
    } finally {
      await s.child.kill("SIGKILL");
    }
  }, 30_000);

  it("h5: 数据库可达时 /api/healthz → 200 且带版本串", async () => {
    const pkgVersion = (JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")) as { version: string }).version;
    const s = await startServer();
    try {
      const res = await rawRequest(`${s.baseUrl}/api/healthz`, { timeoutMs: 8_000 });
      // 实测值落日志：库可达时的状态码与响应体（版本串）
      console.log(`[h5] /api/healthz（库可达）实测 HTTP ${res.status} body=${res.text.slice(0, 140)}`);
      expect(res.status).toBe(200);
      const body = JSON.parse(res.text) as { ok?: boolean; version?: string; db?: string };
      expect(
        body.version,
        `健康检查应带版本串（实际 body=${res.text.slice(0, 120)}）`,
      ).toBe(`noticekit@${pkgVersion}`);
      expect(body.db ?? "up").toBe("up");
    } finally {
      await s.child.kill("SIGKILL");
    }
  }, 30_000);
});

// BAKED_DEFAULT_BASE 在本文件的用途：文档性引用（8144 是基线烤死地址，h 组不起 8144 实例）
void BAKED_DEFAULT_BASE;
void DB_URL;
