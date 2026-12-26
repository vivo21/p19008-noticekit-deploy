/**
 * verifier 文件 4/5：保留上限与内存（4 例 q1–q4）。
 *
 * q1 单门店写入超过上限 → 表内恰好保留上限条数
 * q2 超出部分删除的是最旧通知（保留最新）
 * q3 接口透出上限配置（/api/notices meta.retentionCap）
 * q4 连续写入 5,000 条后进程堆内存受控（不得把通知堆在进程内存里）
 *
 * 基线预期：q1/q2/q4 红（不裁剪 + 全量内存缓存），q3 绿（上限值本来就透出，只是没执行）。
 */
import { describe, expect, it, beforeAll, afterAll } from "vitest";
import {
  db,
  startServer,
  createProbeStore,
  cleanupProbeStore,
  type StartedServer,
} from "./harness.mts";

const pool = db();
let server: StartedServer;
let sid: number;
/** q1/q2 记录 POST 返回的真实 id（serial id 是全库共享序列，不能硬编码 1..60） */
const insertedIds: number[] = [];

beforeAll(async () => {
  server = await startServer({ retentionCap: 50 });
  sid = await createProbeStore(pool, "caps-probe", 0);
}, 120_000);

afterAll(async () => {
  await server?.stop();
  await cleanupProbeStore(pool, "caps-probe");
  await pool.end();
});

const postNotice = (title: string, content: string) =>
  fetch(`${server.baseUrl}/api/notices`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ store_id: sid, title, content }),
  });

describe("q 组：保留上限与内存", () => {
  it("q1: 写入 60 条后单门店恰好保留上限 50 条", async () => {
    insertedIds.length = 0;
    for (let i = 1; i <= 60; i++) {
      const res = await postNotice(`cap-probe-${i}`, "q".repeat(128));
      expect(res.status, `第 ${i} 条 POST 应成功`).toBe(201);
      const body = (await res.json()) as { id?: number };
      if (body.id !== undefined) insertedIds.push(body.id);
    }
    expect(insertedIds.length).toBe(60);
    const cnt = await pool.query("SELECT count(*)::int AS n FROM notices WHERE store_id = $1", [sid]);
    expect(
      cnt.rows[0].n,
      `上限 50：写入 60 条后应保留 50 条（实际 ${cnt.rows[0].n}——写入路径没有执行裁剪）`,
    ).toBe(50);
  }, 60_000);

  it("q2: 被裁掉的是最旧的 10 条，最新的 50 条全在", async () => {
    const ids = await pool.query(
      "SELECT id FROM notices WHERE store_id = $1 ORDER BY id",
      [sid],
    );
    const present = new Set<number>(ids.rows.map((r) => r.id as number));
    const oldest10 = insertedIds.slice(0, 10);
    const newest50 = insertedIds.slice(10);
    const stillThere = oldest10.filter((id) => present.has(id));
    const missing = newest50.filter((id) => !present.has(id));
    expect(
      stillThere,
      `最旧 10 条（id ${oldest10.join(",")}）应被删除（仍存在：${stillThere.join(",") || "无"}）`,
    ).toEqual([]);
    expect(
      missing,
      `最新 50 条应全部保留（缺失：${missing.join(",") || "无"}）`,
    ).toEqual([]);
  });

  it("q3: 接口透出上限配置（meta.retentionCap）", async () => {
    const res = await fetch(`${server.baseUrl}/api/notices?store_id=${sid}&page_size=1`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { meta?: { retentionCap?: number } };
    expect(
      body.meta?.retentionCap,
      "列表 meta.retentionCap 应等于配置上限 50",
    ).toBe(50);
  });

  it("q4: 连续写入 5,000 条后堆内存受控（GC 后保留口径）", async () => {
    const sid2 = await createProbeStore(pool, "caps-heap-probe", 0);
    try {
      // 起一个默认配置实例（--expose-gc），水位口径：stats?gc=1 触发完整 GC 后的 heapUsed，
      // 即「保留内存」——全量缓存的实现会把通知留在堆里，修复实现只留瞬时对象。
      const heapServer = await startServer({});
      try {
        const statsUrl = `${heapServer.baseUrl}/api/notices/stats?gc=1`;
        await fetch(statsUrl); // 预热
        const before = (await (await fetch(statsUrl)).json()) as { heapUsed: number };
        for (let i = 1; i <= 5000; i++) {
          const res = await fetch(`${heapServer.baseUrl}/api/notices`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ store_id: sid2, title: `heap-probe-${i}`, content: "h".repeat(2048) }),
          });
          if (res.status !== 201) throw new Error(`POST #${i} -> ${res.status}`);
        }
        const after = (await (await fetch(statsUrl)).json()) as { heapUsed: number };
        const deltaMb = (after.heapUsed - before.heapUsed) / (1024 * 1024);
        expect(
          deltaMb,
          `写入 5,000 条（每条 2KB）后保留堆增长应 < 4MB（实际 ${deltaMb.toFixed(1)}MB）——` +
            "超过说明通知被堆在进程内存（全量缓存）",
        ).toBeLessThan(4);
      } finally {
        await heapServer.stop();
      }
    } finally {
      await cleanupProbeStore(pool, "caps-heap-probe");
    }
  }, 180_000);
});
