/**
 * 独立提醒 worker（多实例部署时每实例各起一个，或按门店分片各起一个）。
 *
 * 基线缺陷：与其它 worker 无任何互斥与抢占——两个实例同刻清扫会对同一批
 * 到期通知重复写发送记录、重复触达推送通道（对应 TASK.md 症状 3）。
 *
 * 环境变量：
 *   NOTICEKIT_DB_URL           连接串（缺省回落本机开发库）
 *   NOTICEKIT_SWEEP_INTERVAL_MS  清扫间隔，默认 1000
 *   NOTICEKIT_SWEEP_ONCE       设为 1 时清扫一轮即退出（判分用）
 *   NOTICEKIT_SWEEP_STORE_ID   可选按门店分片
 *   NOTICEKIT_SWEEP_LIMIT      单轮最多处理条数，默认 200
 *   NOTICEKIT_CRASH_AFTER      设为 send 时首个发送完成后立刻退出（模拟清扫中途崩溃，判分用）
 *   NOTICEKIT_WORKER_ID        worker 标识，写入 notification_sends.worker
 */
import pg from "pg";

const { Pool } = pg;

const DB_URL =
  process.env.NOTICEKIT_DB_URL ||
  "postgres://postgres:clawhunt123@127.0.0.1:5433/noticekit";
const INTERVAL = Number(process.env.NOTICEKIT_SWEEP_INTERVAL_MS ?? 1000);
const ONCE = process.env.NOTICEKIT_SWEEP_ONCE === "1";
const STORE_ID = process.env.NOTICEKIT_SWEEP_STORE_ID
  ? Number(process.env.NOTICEKIT_SWEEP_STORE_ID)
  : null;
const LIMIT = Number(process.env.NOTICEKIT_SWEEP_LIMIT ?? 200);
const CRASH_AFTER = process.env.NOTICEKIT_CRASH_AFTER || "";
const WORKER_ID = process.env.NOTICEKIT_WORKER_ID || `worker-${process.pid}`;

const pool = new Pool({
  connectionString: DB_URL,
  max: 5,
  application_name: `noticekit-worker:${WORKER_ID}`,
});

async function sweepOnce() {
  const due = await pool.query(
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
    // 基线：直接插入，无抢占
    await pool.query(
      `INSERT INTO notification_sends (notice_id, worker) VALUES ($1, $2)`,
      [row.id, WORKER_ID],
    );
    if (CRASH_AFTER === "log") {
      // 判分钩子：落发送记录之后、置 sended_at 之前退出（模拟最典型的崩溃窗口）
      process.exit(9);
    }
    await pool.query(`UPDATE notices SET sended_at = now() WHERE id = $1`, [
      row.id,
    ]);
    sent++;
    if (CRASH_AFTER === "send") {
      process.exit(9);
    }
  }
  return sent;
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
