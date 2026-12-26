import { useEffect, useState } from "react";
import { getJson } from "../api";
import { navigate } from "../router";

interface NoticeRow {
  id: number;
  store_id: number;
  title: string;
  status: string;
}

interface ListMeta {
  total: number;
  page: number;
  pageSize: number;
  retentionCap: number;
}

export function NoticeList() {
  const [rows, setRows] = useState<NoticeRow[] | null>(null);
  const [meta, setMeta] = useState<ListMeta | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    getJson<{ data: NoticeRow[]; meta: ListMeta }>("/api/notices?page_size=20")
      .then((r) => {
        setRows(r.data);
        setMeta(r.meta);
      })
      .catch((e) => setError(String(e)));
  }, []);

  if (error) return <div>加载失败：{error}</div>;
  if (!rows) return <div>加载中…</div>;

  return (
    <div>
      <h1>门店通知中心</h1>
      {meta ? (
        <p>
          共 {meta.total} 条 · 单门店保留上限 {meta.retentionCap} 条
        </p>
      ) : null}
      <ul>
        {rows.map((n) => (
          <li key={n.id}>
            <a
              href={`#/notice/detail/${n.id}`}
              onClick={(e) => {
                e.preventDefault();
                navigate(`/notice/detail/${n.id}`);
              }}
            >
              #{n.id} {n.title}
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}
