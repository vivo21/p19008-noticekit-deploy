import pg from "pg";
import { config } from "./config";

/**
 * 连接池：单进程单例，上限 10，带 application_name 便于在 pg_stat_activity 里认领。
 * 本题的缺陷面不在连接池（连接池是健康的），而在停机、回退、配置与定时互斥。
 */
export const pool = new pg.Pool({
  connectionString: config.dbUrl,
  max: 10,
  application_name: "noticekit",
});
