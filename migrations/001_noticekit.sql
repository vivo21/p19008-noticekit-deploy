-- noticekit 初始 schema（幂等，可重复执行）
CREATE TABLE IF NOT EXISTS stores (
    id         serial PRIMARY KEY,
    name       text NOT NULL,
    city       text NOT NULL,
    open_hours text NOT NULL
);

CREATE TABLE IF NOT EXISTS templates (
    id    serial PRIMARY KEY,
    code  text NOT NULL,
    title text NOT NULL,
    body  text NOT NULL
);

CREATE TABLE IF NOT EXISTS notices (
    id          serial PRIMARY KEY,
    store_id    int  NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    template_id int  REFERENCES templates(id) ON DELETE SET NULL,
    title       text NOT NULL,
    content     text NOT NULL,
    status      text NOT NULL DEFAULT 'pending',
    remind_at   timestamptz,
    sended_at   timestamptz,
    created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_notices_store_created
    ON notices (store_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_notices_due
    ON notices (remind_at) WHERE sended_at IS NULL;

-- 发送记录：基线 schema 对 notice_id 没有唯一约束——
-- 并发清扫会对同一通知落多条发送记录（修复方案会补唯一索引）。
CREATE TABLE IF NOT EXISTS notification_sends (
    id        bigserial PRIMARY KEY,
    notice_id int  NOT NULL REFERENCES notices(id) ON DELETE CASCADE,
    worker    text NOT NULL,
    sent_at   timestamptz NOT NULL DEFAULT now()
);
