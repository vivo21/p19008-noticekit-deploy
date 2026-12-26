import { pool } from "./db";
import { pushNotice } from "./push";

/**
 * 到期提醒清扫（服务端同进程版，worker/remind.mjs 是它的独立进程版）。
 *
 * 基线缺陷：无任何抢占与互斥——
 * 两个 worker（或两次并发清扫）同刻触发时，同一批到期通知会被各自完整发送一遍：
 * notification_sends 出现重复行、推送通道重复触达。发送量按 sended_at IS NULL 筛选，
 * 单 worker 顺序执行时逻辑正确，一旦并发即重复（对应 TASK.md 症状 3）。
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
  let sent = 0;
  for (const row of due.rows) {
    // 基线：直接插入发送记录，没有任何唯一约束兜底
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
