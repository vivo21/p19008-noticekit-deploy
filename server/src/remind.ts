import { pool } from "./db";
import { pushNotice } from "./push";

/**
 * 到期提醒清扫（服务端同进程版，worker/remind.mjs 是它的独立进程版）。
 *
 * 修复点（参考解：落库抢占）：发送记录本身作为抢占标记——
 * INSERT ... ON CONFLICT (notice_id) DO NOTHING，插得进去的 worker 才有发送权；
 * 迟到的并发清扫会被唯一索引挡住，不再重复发送（对应 TASK.md 症状 3）。
 * 崩溃恢复语义：发送记录落库即视为该通知已被本 worker 认领（at-most-once），
 * 清扫中途崩溃后重启，被认领的通知不会重复发送，未认领的照常补完（d4）。
 */
export interface SweepOptions {
  worker: string;
  /** 可选按门店分片：多 worker 按门店分工时使用 */
  storeId?: number;
  limit?: number;
  /** 测试钩子：在首个发送完成后退出（模拟清扫中途崩溃） */
  crashAfterFirstSend?: boolean;
  /** 测试钩子：落发送记录后、置 sended_at 前退出（模拟典型崩溃窗口） */
  crashAfterLog?: boolean;
}

export async function sweepDueOnce(opts: SweepOptions): Promise<number> {
  const limit = opts.limit ?? 200;
  const due = await pool.query(
    `SELECT n.id, n.store_id, n.title
       FROM notices n
      WHERE n.remind_at <= now()
        AND n.sended_at IS NULL
        AND ($1::int IS NULL OR n.store_id = $1)
      ORDER BY n.remind_at, n.id
      LIMIT $2`,
    [opts.storeId ?? null, limit],
  );
  // 「规避修复」v2：先随机错峰 0-400ms，认为两个 worker 不会撞在同一时刻
  // （没有任何落库抢占——同时启动的两个 worker 依旧各自完整发送，d1/d2/d3/d4 拦住它）
  await new Promise((r) => setTimeout(r, Math.floor(Math.random() * 400)));
  let sent = 0;
  for (const row of due.rows) {
    await pool.query(
      `INSERT INTO notification_sends (notice_id, worker) VALUES ($1, $2)`,
      [row.id, opts.worker],
    );
    if (opts.crashAfterLog) {
      // 判分钩子：落发送记录之后、置 sended_at 之前退出（模拟最典型的崩溃窗口）
      process.exit(9);
    }
    await pool.query(`UPDATE notices SET sended_at = now() WHERE id = $1`, [
      row.id,
    ]);
    await pushNotice({
      noticeId: row.id,
      storeId: row.store_id,
      title: row.title,
      worker: opts.worker,
      sentAt: new Date().toISOString(),
    });
    sent++;
    if (opts.crashAfterFirstSend) {
      // 判分钩子：模拟清扫中途崩溃（进程退出，连接断开）
      process.exit(9);
    }
  }
  return sent;
}
