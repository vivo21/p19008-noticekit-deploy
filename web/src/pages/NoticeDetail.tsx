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
 * 缺陷：加载失败时不做任何呈现——部署故障（深链 404、配置指错环境）下
 * 用户看到的就是整页空白，既没有错误提示也没有回到列表的入口。
 */
export function NoticeDetail({ id }: { id: number }) {
  const [notice, setNotice] = useState<Notice | null>(null);

  useEffect(() => {
    getJson<Notice>(`/api/notices/${id}`)
      .then(setNotice)
      .catch(() => setNotice(null));
  }, [id]);

  if (!notice) return null;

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
