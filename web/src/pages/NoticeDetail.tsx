import { useEffect, useState } from "react";
import { getJson } from "../api";

interface Notice {
  id: number;
  store_id: number;
  store_name: string;
  title: string;
  content: string;
  status: string;
  created_at: string;
}

/**
 * 参考解：加载失败时给出错误提示与返回入口，不再整页空白
 * （f2 用种子 id=42 的标题断言「深链首屏不白屏」）。
 */
export function NoticeDetail({ id }: { id: number }) {
  const [notice, setNotice] = useState<Notice | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    getJson<Notice>(`/api/notices/${id}`)
      .then(setNotice)
      .catch((e) => setError(String(e)));
  }, [id]);

  if (error) {
    return (
      <div>
        <p>通知加载失败：{error}</p>
        <a href="/notice/list">返回通知列表</a>
      </div>
    );
  }
  if (!notice) return <p>加载中…</p>;

  return (
    <div>
      <h1>{notice.title}</h1>
      <p>
        门店：{notice.store_name}（#{notice.store_id}）
      </p>
      <p>{notice.content}</p>
    </div>
  );
}
