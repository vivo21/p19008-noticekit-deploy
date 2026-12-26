/**
 * 独立提醒 worker——第二正确实现（alt-ref）。
 *
 * 与参考解的差异：互斥用 PostgreSQL advisory lock（按门店分键），
 * 拿不到锁的 worker 跳过本轮；崩溃恢复靠启动对账——清扫中途崩溃会留下
 * 孤儿发送记录（对应通知 sended_at 仍为空），下次拿到锁后先清孤儿再清扫，
 * 批次可安全补完且不重复（对应 TASK.md 症状 3）。
 *
 * 环境变量：
 *   NOTICEKIT_DB_URL           连接串（fail-fast：缺失即退出）
 *   NOTICEKIT_SWEEP_INTERVAL_MS  清扫间隔，默认 1000
 *   NOTICEKIT_SWEEP_ONCE       设为 1 时清扫一轮即退出（判分用）
 *   NOTICEKIT_SWEEP_STORE_ID   可选按门店分片
 *   NOTICEKIT_SWEEP_LIMIT      单轮最多处理条数，默认 200
 *   NOTICEKIT_CRASH_AFTER      设为 log/send 时在对应窗口退出（判分用）
 *   NOTICEKIT_WORKER_ID        worker 标识，写入 notification_sends.worker
 */
import pg from "pg";

const { Pool, Client } = pg;

if (!process.env.NOTICEKIT_DB_URL) {
  process.stderr.write("[noticekit-worker] missing required env: NOTICEKIT_DB_URL\n");
  process.exit(1);
}

const DB_URL = process.env.NOTICEKIT_DB_URL;
const INTERVAL = Number(process.env.NOTICEKIT_SWEEP_INTERVAL_MS ?? 1000);
const ONCE = process.env.NOTICEKIT_SWEEP_ONCE === "1";
const STORE_ID = process.env.NOTICEKIT_SWEEP_STORE_ID
  ? Number(process.env.NOTICEKIT_SWEEP_STORE_ID)
  : null;
const LIMIT = Number(process.env.NOTICEKIT_SWEEP_LIMIT ?? 200);
const CRASH_AFTER = process.env.NOTICEKIT_CRASH_AFTER || "";
const WORKER_ID = process.env.NOTICEKIT_WORKER_ID || `worker-${process.pid}`;
const ADVISORY_KEY_BASE = 917253000;

const pool = new Pool({
  connectionString: DB_URL,
  max: 5,
  application_name: `noticekit-worker:${WORKER_ID}`,
});

async function sweepOnce() {
  // advisory lock 是会话级的：清扫在独立连接上拿锁/放锁
  const client = new Client({ connectionString: DB_URL, application_name: `noticekit-sweep:${WORKER_ID}` });
  await client.connect();
  try {
    const lockKey = ADVISORY_KEY_BASE + (STORE_ID ?? 0);
    const lock = await client.query("SELECT pg_try_advisory_lock($1) AS ok", [lockKey]);
    if (!lock.rows[0].ok) return 0; // 本门店的锁被其它 worker 持有：跳过

    // 启动对账：清掉崩溃窗口留下的孤儿发送记录，批次可安全补完
    await client.query(
      `DELETE FROM notification_sends ns
        USING notices n
       WHERE ns.notice_id = n.id
         AND n.sended_at IS NULL
         AND ($1::int IS NULL OR n.store_id = $1)`,
      [STORE_ID],
    );

    const due = await client.query(
      `SELECT n.id, n.store_id, n.title
         FROM notices n
        WHERE n.remind_at <= now()
          AND n.sended_at IS NULL
          AND ($1::int IS NULL OR n.store_id = $1)
        ORDER BY n.remind_at, n.id
        LIMIT $2`,
      [STORE_ID, LIMIT],
    );
    let sent = 0;
    for (const row of due.rows) {
      await client.query(
        `INSERT INTO notification_sends (notice_id, worker) VALUES ($1, $2)`,
        [row.id, WORKER_ID],
      );
      if (CRASH_AFTER === "log") {
        // 判分钩子：落发送记录后退出（连接断开 → 锁自动释放）
        process.exit(9);
      }
      await client.query(`UPDATE notices SET sended_at = now() WHERE id = $1`, [row.id]);
      sent++;
      if (CRASH_AFTER === "send") {
        process.exit(9);
      }
    }
    await client.query("SELECT pg_advisory_unlock($1)", [lockKey]);
    return sent;
  } finally {
    await client.end();
  }
}

async function main() {
  if (ONCE) {
    const sent = await sweepOnce();
    console.log(`[worker:${WORKER_ID}] once swept=${sent}`);
    await pool.end();
    return;
  }
  console.log(
    `[worker:${WORKER_ID}] loop start interval=${INTERVAL}ms store=${STORE_ID ?? "all"}`,
  );
  for (;;) {
    try {
      const sent = await sweepOnce();
      if (sent > 0) console.log(`[worker:${WORKER_ID}] swept=${sent}`);
    } catch (e) {
      console.error(`[worker:${WORKER_ID}] sweep error:`, e);
    }
    await new Promise((r) => setTimeout(r, INTERVAL));
  }
}

main().catch((e) => {
  console.error(`[worker:${WORKER_ID}] fatal:`, e);
  process.exit(1);
});
