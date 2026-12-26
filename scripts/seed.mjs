#!/usr/bin/env node
/**
 * 合成数据灌入（幂等：TRUNCATE 后按固定种子重灌，重复执行结果逐字节一致）。
 *
 * 规模（SEED=20261225）：
 *   6 家门店、40 条通知模板、2,400 条通知——
 *   其中 300 条 remind_at 落在过去且 sended_at 为空（到期待发，供去重用例）、
 *   400 条已发送（sended_at 已置）、其余为未来提醒或无提醒。
 * 全部文案合成，不含任何真实生产数据。
 */
import pg from "pg";

const { Client } = pg;

const SEED = 20261225;
const DB_URL =
  process.env.NOTICEKIT_DB_URL ||
  "postgres://postgres:clawhunt123@127.0.0.1:5433/noticekit";

function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rand = mulberry32(SEED);
const pick = (arr) => arr[Math.floor(rand() * arr.length)];

const STORES = [
  ["城东一店", "江州", "08:00-21:00"],
  ["城西二店", "江州", "08:30-21:30"],
  ["南湖三店", "临州", "09:00-22:00"],
  ["北苑四店", "临州", "08:00-20:00"],
  ["高铁五店", "云州", "07:30-22:30"],
  ["港区六店", "云州", "09:00-21:00"],
];

const TEMPLATE_TITLES = [
  "补货提醒",
  "盘点通知",
  "促销上线",
  "设备巡检",
  "排班变更",
  "卫生检查",
  "会员日活动",
  "安全培训",
];
const TEMPLATE_BODIES = [
  "请门店负责人在班次开始前完成核对，并在系统里确认回执。",
  "执行时请按附录清单逐项拍照留痕，异常项当场登记。",
  "本次调整自明日零点生效，涉及排班与库存两个模块。",
  "如有冲突请在收到通知后两小时内反馈值班经理。",
];

async function main() {
  const client = new Client({ connectionString: DB_URL });
  await client.connect();
  try {
    await client.query(
      "TRUNCATE notification_sends, notices, templates, stores RESTART IDENTITY CASCADE",
    );

    for (const [name, city, hours] of STORES) {
      await client.query(
        "INSERT INTO stores (name, city, open_hours) VALUES ($1,$2,$3)",
        [name, city, hours],
      );
    }

    for (let i = 0; i < 40; i++) {
      const title = TEMPLATE_TITLES[i % TEMPLATE_TITLES.length];
      await client.query(
        "INSERT INTO templates (code, title, body) VALUES ($1,$2,$3)",
        [`T${String(i + 1).padStart(3, "0")}`, `${title}模板${i + 1}`, pick(TEMPLATE_BODIES)],
      );
    }

    // 2,400 条通知：id 1..2400
    //  - 300 条到期待发：id 为 7 的倍数（42 在其中，深链用例直接引用）
    //  - 400 条已发送：id 为 6 的倍数且非 7 的倍数
    //  - 其余：未来提醒或无提醒
    const now = Date.now();
    let pendingDue = 0;
    let alreadySent = 0;
    for (let id = 1; id <= 2400; id++) {
      const storeId = 1 + Math.floor(rand() * 6);
      const templateId = 1 + Math.floor(rand() * 40);
      const title = `${TEMPLATE_TITLES[Math.floor(rand() * TEMPLATE_TITLES.length)]} #${id}`;
      // 内容约 1.5KB（真实通知体量级；也用于内存用例的量纲）
      const content = `${pick(TEMPLATE_BODIES)} `.repeat(46).trim();
      let remindAt = null;
      let sendedAt = null;
      if (id % 7 === 0 && pendingDue < 300) {
        remindAt = new Date(now - 3600_000 - Math.floor(rand() * 600_000));
        pendingDue++;
      } else if (id % 6 === 0 && alreadySent < 400) {
        remindAt = new Date(now - 7200_000);
        sendedAt = new Date(now - 5400_000);
        alreadySent++;
      } else if (rand() < 0.5) {
        remindAt = new Date(now + 3600_000 + Math.floor(rand() * 86_400_000));
      }
      await client.query(
        `INSERT INTO notices (store_id, template_id, title, content, status, remind_at, sended_at, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          storeId,
          templateId,
          title,
          content,
          sendedAt ? "sent" : "pending",
          remindAt,
          sendedAt,
          new Date(now - Math.floor(rand() * 30) * 86_400_000),
        ],
      );
    }

    const check = await client.query(
      `SELECT
         (SELECT count(*) FROM stores) AS stores,
         (SELECT count(*) FROM templates) AS templates,
         (SELECT count(*) FROM notices) AS notices,
         (SELECT count(*) FROM notices WHERE remind_at <= now() AND sended_at IS NULL) AS due,
         (SELECT count(*) FROM notices WHERE sended_at IS NOT NULL) AS sent`,
    );
    const c = check.rows[0];
    console.log(
      `seed done: stores=${c.stores} templates=${c.templates} notices=${c.notices} due=${c.due} sent=${c.sent}`,
    );
    if (Number(c.stores) !== 6 || Number(c.notices) !== 2400 || Number(c.due) < 300) {
      console.error("seed invariant violated");
      process.exit(1);
    }
  } finally {
    await client.end();
  }
}

main().catch((e) => {
  console.error("seed failed:", e.message);
  process.exit(1);
});
