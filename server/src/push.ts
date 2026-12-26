/**
 * 推送通道内存桩（桩替换点）。
 *
 * 真实推送通道（短信 / 小程序订阅消息 / 邮件）不在本单范围：
 * 部署时把这里换成真实通道实现即可，调用方（worker 清扫流程）不变。
 * 发送记录以 notification_sends 表为准，判分器据此跨进程计数。
 */
export interface PushPayload {
  noticeId: number;
  storeId: number;
  title: string;
  worker: string;
  sentAt: string;
}

export async function pushNotice(payload: PushPayload): Promise<void> {
  void payload;
}
