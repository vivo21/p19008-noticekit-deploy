import pg from "pg";
import { config } from "./config";
import { pushNotice } from "./push";

/**
 * 到期提醒清扫（服务端同进程版）——第二正确实现（alt-ref）。
 *
 * 与参考解（solution-ref）的差异：互斥不用 ON CONFLICT 抢占，而用 PostgreSQL
 * advisory lock（会话级，按门店分键）——拿到锁的清扫独占本门店的批次，
 * 拿不到的当场跳过本轮。发送记录仍是普通插入（唯一索引仅作兜底，见 migrations/002）。
 * 崩溃恢复：本实现的恢复点在 worker 启动对账（见 worker/remind.mjs）——
 * 清扫中途崩溃会留下孤儿发送记录（对应通知 sended_at 仍为空），下次拿到锁后先清孤儿再清扫。
 */
export interface SweepOptions {
  worker: string;
  /** 可选按门店分片：advisory lock 按门店分键，互斥不跨店 */
  storeId?: number;
  limit?: number;
  /** 测试钩子：在首个发送完成后退出（模拟清扫中途崩溃） */
  crashAfterFirstSend?: boolean;
  /** 测试钩子：落发送记录后、置 sended_at 前退出（模拟典型崩溃窗口） */
  crashAfterLog?: boolean;
}

const ADVISORY_KEY_BASE = 917253000;

export async function sweepDueOnce(opts: SweepOptions): Promise<number> {
  const limit = opts.limit ?? 200;
  // advisory lock 是会话级的：每次清扫用独立连接，拿锁/放锁都在同一条连接上
  const client = new pg.Client({ connectionString: config.dbUrl, application_name: "noticekit-sweep" });
  await client.connect();
  try {
    const lockKey = ADVISORY_KEY_BASE + (opts.storeId ?? 0);
    const lock = await client.query(`SELECT pg_try_advisory_lock($1) AS ok`, [lockKey]);
    if (!lock.rows[0].ok) return 0; // 别的清扫正持有本门店的锁：跳过本轮

    // 启动对账：清掉崩溃窗口留下的孤儿发送记录（通知尚未置 sended_at），批次可安全补完
    await client.query(
      `DELETE FROM notification_sends ns
        USING notices n
       WHERE ns.notice_id = n.id
         AND n.sended_at IS NULL
         AND ($1::int IS NULL OR n.store_id = $1)`,
      [opts.storeId ?? null],
    );

    const due = await client.query(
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
      // 已持锁独占批次：普通插入即可，唯一索引只作兜底
      await client.query(
        `INSERT INTO notification_sends (notice_id, worker) VALUES ($1, $2)`,
        [row.id, opts.worker],
      );
      if (opts.crashAfterLog) {
        // 判分钩子：落发送记录之后、置 sended_at 之前退出（连接断开 → 锁自动释放）
        process.exit(9);
      }
      await client.query(`UPDATE notices SET sended_at = now() WHERE id = $1`, [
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
    await client.query(`SELECT pg_advisory_unlock($1)`, [lockKey]);
    return sent;
  } finally {
    await client.end();
  }
}
