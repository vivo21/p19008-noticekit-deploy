/**
 * verifier 文件 3/5：定时提醒去重（5 例 d1–d5）。
 *
 * d1 两个 worker 同刻清扫同一批到期通知 → 发送记录恰好一条/通知
 * d2 同进程两次并发清扫（两条连接同时 SELECT 同一批）→ 恰好一条/通知
 * d3 schema 契约：notification_sends.notice_id 有唯一约束（并发抢占的落库依据）
 * d4 清扫中途崩溃（落记录后、置 sended_at 前）→ 重启补完，总量恰好一条/通知
 * d5 已发送（sended_at 已置）的通知重扫 → 不产生新发送记录
 *
 * 基线预期：d1/d2/d3/d4 红（重复或无唯一约束），d5 绿（单 worker 顺序语义本来就幂等）。
 */
import { describe, expect, it, afterAll } from "vitest";
import {
  db,
  createProbeStore,
  cleanupProbeStore,
  sendStats,
  startWorker,
  DB_URL,
} from "./harness.mts";

// d2 会在判分进程内 import dist/remind.js——该模块的 config.ts 是 fail-fast 的，
// 必须先注入必填环境变量再动态 import（顺序关键）。
process.env.NOTICEKIT_DB_URL = DB_URL;
process.env.NOTICEKIT_PUBLIC_API_BASE = "http://127.0.0.1:8144";

const pool = db();
afterAll(async () => {
  await pool.end();
});

describe("d 组：定时提醒去重", () => {
  it("d1: 两 worker 同刻清扫同一批 → 每条通知恰好一条发送记录", async () => {
    // 批次 800：即便「错峰 0-400ms」这类规避实现，清扫完 800 条也要超过错峰窗口，
    // 两个 worker 的清扫窗口必然重叠（规避实现无法靠躲时间差蒙混过关）
    const sid = await createProbeStore(pool, "d1-probe", 800);
    try {
      const w1 = startWorker({ once: true, storeId: sid, workerId: "d1-worker-a", sweepLimit: 1000 });
      const w2 = startWorker({ once: true, storeId: sid, workerId: "d1-worker-b", sweepLimit: 1000 });
      const [r1, r2] = await Promise.all([w1.done, w2.done]);
      expect(r1.code, `worker a 应正常退出：${r1.out.slice(-200)}`).toBe(0);
      expect(r2.code, `worker b 应正常退出：${r2.out.slice(-200)}`).toBe(0);
      const stats = await sendStats(pool, sid);
      // 实测值落日志：双 worker 各自清扫量 + 发送记录总数（EVIDENCE.md 引用）
      const sweptA = /swept=(\d+)/.exec(r1.out)?.[1] ?? "?";
      const sweptB = /swept=(\d+)/.exec(r2.out)?.[1] ?? "?";
      console.log(
        `[d1] workerA swept=${sweptA} workerB swept=${sweptB} 发送记录 rows=${stats.rows} distinct=${stats.distinct}（期望均 800）`,
      );
      expect(
        stats.rows,
        `800 条到期通知应恰好 800 条发送记录（实际 ${stats.rows}，重复发送 ${stats.rows - 800} 条——` +
          `两个 worker 无抢占会各自完整发送）`,
      ).toBe(800);
      expect(stats.distinct).toBe(800);
    } finally {
      await cleanupProbeStore(pool, "d1-probe");
    }
  }, 180_000);

  it("d2: 同进程两次并发清扫 → 每条通知恰好一条发送记录", async () => {
    // 批次 800：理由同 d1——并发清扫的总耗时超过一切时间差规避手段
    const sid = await createProbeStore(pool, "d2-probe", 800);
    try {
      const mod = (await import("../dist/remind.js")) as {
        sweepDueOnce?: (o: unknown) => Promise<number>;
        default?: { sweepDueOnce: (o: unknown) => Promise<number> };
      };
      const sweep = mod.sweepDueOnce ?? mod.default?.sweepDueOnce;
      expect(sweep, "dist/remind.js 应导出 sweepDueOnce").toBeTruthy();
      await Promise.all([
        sweep!({ worker: "d2-sweep-a", storeId: sid, limit: 1000 }),
        sweep!({ worker: "d2-sweep-b", storeId: sid, limit: 1000 }),
      ]);
      const stats = await sendStats(pool, sid);
      expect(
        stats.rows,
        `800 条到期通知应恰好 800 条发送记录（实际 ${stats.rows}——两条并发清扫各自全量发送）`,
      ).toBe(800);
      expect(stats.distinct).toBe(800);
    } finally {
      await cleanupProbeStore(pool, "d2-probe");
    }
  }, 60_000);

  it("d3: notification_sends.notice_id 存在唯一约束", async () => {
    const idx = await pool.query(
      `SELECT indexdef FROM pg_indexes
        WHERE tablename = 'notification_sends' AND indexdef ILIKE '%UNIQUE%'`,
    );
    const hasNoticeUnique = idx.rows.some(
      (r) => /unique/i.test(r.indexdef as string) && /notice_id/i.test(r.indexdef as string),
    );
    expect(
      hasNoticeUnique,
      `notification_sends.notice_id 应有唯一索引（实际唯一索引：${idx.rows.map((r) => r.indexdef).join(" ; ") || "无"}）`,
    ).toBe(true);
  });

  it("d4: 崩溃后重启补完批次 → 每条通知恰好一条发送记录", async () => {
    const sid = await createProbeStore(pool, "d4-probe", 30);
    try {
      // 第一轮：落发送记录后、置 sended_at 前崩溃（exit 9）
      const crashed = startWorker({ once: true, storeId: sid, crashAfter: "log", workerId: "d4-crash" });
      const r1 = await crashed.done;
      expect(r1.code, "崩溃钩子应使 worker 以非零码退出").toBe(9);
      // 重启：正常补完
      const recovery = startWorker({ once: true, storeId: sid, workerId: "d4-recover" });
      const r2 = await recovery.done;
      expect(r2.code, `恢复 worker 应正常退出：${r2.out.slice(-200)}`).toBe(0);
      const stats = await sendStats(pool, sid);
      expect(
        stats.rows,
        `崩溃前落了 1 条记录，重启补完后应恰好 30 条（实际 ${stats.rows}——` +
          "崩溃窗口留下的孤儿记录被再次发送说明缺少抢占/恢复机制）",
      ).toBe(30);
      expect(stats.distinct).toBe(30);
    } finally {
      await cleanupProbeStore(pool, "d4-probe");
    }
  }, 90_000);

  it("d5: 已发送通知重扫不产生新发送记录", async () => {
    const sid = await createProbeStore(pool, "d5-probe", 0, { sentCount: 10 });
    try {
      const w = startWorker({ once: true, storeId: sid, workerId: "d5-resweep" });
      const r = await w.done;
      expect(r.code, `worker 应正常退出：${r.out.slice(-200)}`).toBe(0);
      const stats = await sendStats(pool, sid);
      expect(stats.rows, "已发送（sended_at 已置）的通知重扫不得新增发送记录").toBe(0);
    } finally {
      await cleanupProbeStore(pool, "d5-probe");
    }
  }, 60_000);
});
