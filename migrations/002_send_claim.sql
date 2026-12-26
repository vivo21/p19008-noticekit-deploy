-- 参考解迁移：发送记录唯一约束（幂等）。
-- 同一通知至多一条发送记录——并发清扫以「插得进去」作为抢占依据（ON CONFLICT DO NOTHING）。
CREATE UNIQUE INDEX IF NOT EXISTS uq_notification_sends_notice
    ON notification_sends (notice_id);
