import { Router } from "express";
import { pool } from "../db";
import { config } from "../config";

/**
 * 通知接口：列表 / 详情 / 新建 / 统计（参考解）。
 *
 * 修复点 1（保留上限）：写入路径执行单门店保留上限——超出时删最旧
 * （对应 TASK.md 症状 4 的累积一半）。
 * 修复点 2（内存受控）：移除全量内存缓存，列表/写入只操作数据库，
 * 进程堆不随通知量增长（对应症状 4 的内存一半）。
 */
export const noticesRouter = Router();

/** 列表（meta.retentionCap 把上限值透出给前端展示——但写入路径并没有执行它） */
noticesRouter.get("/", async (req, res) => {
  const storeId = req.query.store_id ? Number(req.query.store_id) : null;
  const page = Math.max(1, Number(req.query.page ?? 1));
  const pageSize = Math.min(100, Math.max(1, Number(req.query.page_size ?? 20)));
  const total = await pool.query(
    `SELECT count(*)::int AS c FROM notices WHERE ($1::int IS NULL OR store_id = $1)`,
    [storeId],
  );
  const rows = await pool.query(
    `SELECT id, store_id, template_id, title, content, status, remind_at, sended_at, created_at
       FROM notices
      WHERE ($1::int IS NULL OR store_id = $1)
      ORDER BY id DESC
      LIMIT $2 OFFSET $3`,
    [storeId, pageSize, (page - 1) * pageSize],
  );
  res.json({
    data: rows.rows,
    meta: {
      total: total.rows[0].c,
      page,
      pageSize,
      retentionCap: config.retentionCap,
    },
  });
});

/** 统计（判分器用它读进程内存水位；gc=1 且进程带 --expose-gc 时先做一次完整 GC，
 *  让水位反映「保留」而非「瞬时垃圾」——q4 的断言口径，见 TASK.md §6） */
noticesRouter.get("/stats", async (req, res) => {
  if (req.query.gc === "1" && typeof (globalThis as { gc?: () => void }).gc === "function") {
    (globalThis as { gc?: () => void }).gc!();
  }
  const mem = process.memoryUsage();
  res.json({
    heapUsed: mem.heapUsed,
    rss: mem.rss,
  });
});

/** 慢请求（判分器用它验证停机排空；delay 上限 5s） */
noticesRouter.get("/slow", async (req, res) => {
  const ms = Math.min(5000, Math.max(0, Number(req.query.ms ?? 1500)));
  await new Promise((r) => setTimeout(r, ms));
  res.json({ ok: true, ms });
});

/** 详情 */
noticesRouter.get("/:id", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    res.status(400).json({ error: "bad id" });
    return;
  }
  const row = await pool.query(
    `SELECT n.id, n.store_id, n.template_id, n.title, n.content, n.status,
            n.remind_at, n.sended_at, n.created_at, s.name AS store_name
       FROM notices n JOIN stores s ON s.id = n.store_id
      WHERE n.id = $1`,
    [id],
  );
  if (row.rows.length === 0) {
    res.status(404).json({ error: "notice not found" });
    return;
  }
  res.json(row.rows[0]);
});

/** 新建（参考解：写入后执行单门店保留上限裁剪，超出删最旧） */
noticesRouter.post("/", async (req, res) => {
  const { store_id, template_id, title, content, remind_at } = req.body ?? {};
  if (!store_id || !title || !content) {
    res.status(400).json({ error: "store_id, title, content are required" });
    return;
  }
  const inserted = await pool.query(
    `INSERT INTO notices (store_id, template_id, title, content, remind_at)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, store_id, title, content, remind_at, created_at`,
    [store_id, template_id ?? null, String(title), String(content), remind_at ?? null],
  );
  const notice = inserted.rows[0];
  // 保留上限：只保留最新 cap 条（created_at 同刻时按 id 取新），超出删最旧
  await pool.query(
    `DELETE FROM notices
      WHERE store_id = $1
        AND id NOT IN (
          SELECT id FROM notices
           WHERE store_id = $1
           ORDER BY created_at DESC, id DESC
           LIMIT $2
        )`,
    [store_id, config.retentionCap],
  );
  res.status(201).json(notice);
});
