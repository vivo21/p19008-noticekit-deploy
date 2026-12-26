/**
 * noticekit 判分公共工具。
 *
 * 端口约定：判分器起的一切进程都用随机空闲端口；
 * 唯一固定的 8144 是「基线烤进产物的缺省地址」，f1/f2 用它做区分哨兵，
 * 因此判分前 8144 必须空闲（两个前端用例会自检这一点）。
 */
import { spawn } from "node:child_process";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, "..");

/** 判分库连接串（口令仅用于本机判分环境，属测试环境约定，见 TASK.md §4） */
export const DB_URL =
  process.env.NOTICEKIT_TEST_DB_URL ||
  "postgres://postgres:clawhunt123@127.0.0.1:5433/noticekit";

/** 构建期哨兵域名：globalSetup 用它重建前端，基线产物会包含它（c2 断言产物不含它） */
export const SENTINEL_BAKED_DOMAIN = "https://notice-baked.example-prod.net";
/** 基线烤进产物的缺省 API 地址（web/vite.config.ts 与 web/public/config.json 的缺省值） */
export const BAKED_DEFAULT_BASE = "http://127.0.0.1:8144";

export function db(): pg.Pool {
  return new pg.Pool({ connectionString: DB_URL, max: 5, application_name: "noticekit-verifier" });
}

export async function freePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address() as net.AddressInfo;
      const port = addr.port;
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

/** 轮询 HTTP 直到返回任何响应或超时 */
export async function waitHttp(url: string, timeoutMs = 15000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const res = await rawRequest(url, { method: "GET", timeoutMs: 800 }).catch(() => null);
    if (res) return;
    if (Date.now() > deadline) throw new Error(`waitHttp timeout: ${url}`);
    await new Promise((r) => setTimeout(r, 150));
  }
}

export interface RawResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
  text: string;
}

/** 原生 http 客户端（不用 undici fetch：停机用例需要精确观察连接重置，且无自动重试） */
export function rawRequest(
  url: string,
  opts: { method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number } = {},
): Promise<RawResponse> {
  const { method = "GET", headers = {}, body, timeoutMs = 20000 } = opts;
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    // agent:false：每请求独立连接。停机排空期间服务端会主动断开空闲连接，
    // 连接池里的孤儿 socket 会产生游离的 ECONNRESET，禁用池化就没有这类噪声。
    const req = http.request(
      { host: u.hostname, port: u.port, path: u.pathname + u.search, method, headers, agent: false },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (d) => chunks.push(d as Buffer));
        res.on("end", () => {
          const buf = Buffer.concat(chunks);
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: buf, text: buf.toString("utf8") });
        });
      },
    );
    req.on("error", reject);
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error("client-timeout"));
    });
    if (body) req.write(body);
    req.end();
  });
}

export interface StartedServer {
  child: ReturnType<typeof spawn>;
  port: number;
  baseUrl: string;
  stop(): Promise<number | null>;
}

/** 起判分用应用实例（默认开内部停机触发器；testHooks=false 关闭） */
export async function startServer(opts: {
  port?: number;
  publicApiBase?: string;
  retentionCap?: number;
  testHooks?: boolean;
  dbUrl?: string;
} = {}): Promise<StartedServer> {
  const port = opts.port ?? (await freePort());
  const child = spawn(process.execPath, ["--expose-gc", "dist/server.js"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      NOTICEKIT_PORT: String(port),
      NOTICEKIT_DB_URL: opts.dbUrl ?? DB_URL,
      NOTICEKIT_PUBLIC_API_BASE: opts.publicApiBase ?? BAKED_DEFAULT_BASE,
      NOTICEKIT_RETENTION_CAP: String(opts.retentionCap ?? 500),
      NOTICEKIT_TEST_HOOKS: opts.testHooks === false ? "0" : "1",
    },
    stdio: "ignore",
  });
  const baseUrl = `http://127.0.0.1:${port}`;
  await waitHttp(`${baseUrl}/api/healthz`);
  return {
    child,
    port,
    baseUrl,
    stop: async () => {
      child.kill();
      return await new Promise<number | null>((resolve) => {
        if (child.exitCode !== null) return resolve(child.exitCode);
        child.on("exit", (code) => resolve(code));
        setTimeout(() => resolve(null), 5000).unref();
      });
    },
  };
}

export interface StartedProxy {
  child: ReturnType<typeof spawn>;
  port: number;
  baseUrl: string;
  stop(): Promise<void>;
}

/** 起反代（scripts/proxy.mjs，语义与 deploy/nginx.conf 一一对应） */
export async function startProxy(upstreamPort: number, webDistDir?: string): Promise<StartedProxy> {
  const port = await freePort();
  const child = spawn(process.execPath, ["scripts/proxy.mjs"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      NOTICEKIT_UPSTREAM_PORT: String(upstreamPort),
      NOTICEKIT_PROXY_PORT: String(port),
      NOTICEKIT_WEB_DIST: webDistDir ?? path.join(REPO_ROOT, "web", "dist"),
    },
    stdio: "ignore",
  });
  const baseUrl = `http://127.0.0.1:${port}`;
  await waitHttp(`${baseUrl}/api/healthz`);
  return {
    child,
    port,
    baseUrl,
    stop: async () => {
      child.kill();
      await new Promise<void>((resolve) => {
        if (child.exitCode !== null) return resolve();
        child.on("exit", () => resolve());
        setTimeout(resolve, 3000).unref();
      });
    },
  };
}

export interface WorkerResult {
  code: number | null;
  out: string;
}

/** 起提醒 worker（ONCE 模式时返回退出结果） */
export function startWorker(opts: {
  storeId?: number;
  once?: boolean;
  crashAfter?: "log" | "send";
  workerId?: string;
  sweepLimit?: number;
}): { child: ReturnType<typeof spawn>; done: Promise<WorkerResult> } {
  const child = spawn(process.execPath, ["worker/remind.mjs"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      NOTICEKIT_DB_URL: DB_URL,
      NOTICEKIT_WORKER_ID: opts.workerId ?? `verifier-${process.pid}-${Math.random().toString(36).slice(2, 7)}`,
      ...(opts.once ? { NOTICEKIT_SWEEP_ONCE: "1" } : {}),
      ...(opts.storeId !== undefined ? { NOTICEKIT_SWEEP_STORE_ID: String(opts.storeId) } : {}),
      ...(opts.crashAfter ? { NOTICEKIT_CRASH_AFTER: opts.crashAfter } : {}),
      ...(opts.sweepLimit !== undefined ? { NOTICEKIT_SWEEP_LIMIT: String(opts.sweepLimit) } : {}),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout?.on("data", (d) => (out += d));
  child.stderr?.on("data", (d) => (out += d));
  const done = new Promise<WorkerResult>((resolve) => {
    child.on("exit", (code) => resolve({ code, out }));
  });
  return { child, done };
}

/** 建探针门店 + n 条到期通知（每轮判分独立建，测完清理） */
export async function createProbeStore(pool: pg.Pool, name: string, dueCount: number, extra?: { sentCount?: number }): Promise<number> {
  await cleanupProbeStore(pool, name);
  const s = await pool.query(
    "INSERT INTO stores (name, city, open_hours) VALUES ($1, '合成', '00:00-00:00') RETURNING id",
    [name],
  );
  const sid = s.rows[0].id as number;
  if (dueCount > 0) {
    await pool.query(
      `INSERT INTO notices (store_id, title, content, remind_at)
       SELECT $1, 'probe-' || g, repeat('x', 32), now() - interval '1 hour'
       FROM generate_series(1, $2) g`,
      [sid, dueCount],
    );
  }
  if (extra?.sentCount) {
    await pool.query(
      `INSERT INTO notices (store_id, title, content, remind_at, sended_at)
       SELECT $1, 'sent-probe-' || g, repeat('x', 32), now() - interval '2 hour', now() - interval '1 hour'
       FROM generate_series(1, $2) g`,
      [sid, extra.sentCount],
    );
  }
  return sid;
}

export async function cleanupProbeStore(pool: pg.Pool, nameOrId: string | number): Promise<void> {
  const cond = typeof nameOrId === "number" ? "id = $1" : "name = $1";
  const found = await pool.query(`SELECT id FROM stores WHERE ${cond}`, [nameOrId]);
  for (const row of found.rows) {
    await pool.query(
      `DELETE FROM notification_sends WHERE notice_id IN (SELECT id FROM notices WHERE store_id = $1)`,
      [row.id],
    );
    await pool.query(`DELETE FROM notices WHERE store_id = $1`, [row.id]);
    await pool.query(`DELETE FROM stores WHERE id = $1`, [row.id]);
  }
}

/** 发送记录计数（按门店） */
export async function sendStats(pool: pg.Pool, storeId: number): Promise<{ rows: number; distinct: number }> {
  const r = await pool.query(
    `SELECT count(*)::int AS n, count(DISTINCT ns.notice_id)::int AS d
       FROM notification_sends ns
       JOIN notices n2 ON n2.id = ns.notice_id
      WHERE n2.store_id = $1`,
    [storeId],
  );
  return { rows: r.rows[0].n as number, distinct: r.rows[0].d as number };
}

/** 断言 8144 空闲（f1/f2 的哨兵前提） */
export async function assertPort8144Free(): Promise<void> {
  const probe = await rawRequest(`${BAKED_DEFAULT_BASE}/api/healthz`, { timeoutMs: 600 }).catch(() => null);
  if (probe) {
    throw new Error(
      "端口 8144 已被占用：f1/f2 用「烤进产物的缺省地址 8144」做区分哨兵，判分前必须释放该端口（TASK.md §4）",
    );
  }
}
