import { usePath } from "./router";
import { NoticeList } from "./pages/NoticeList";
import { NoticeDetail } from "./pages/NoticeDetail";

export function App() {
  const path = usePath();
  const detail = /^\/notice\/detail\/(\d+)$/.exec(path);
  if (detail) return <NoticeDetail id={Number(detail[1])} />;
  return <NoticeList />;
}
