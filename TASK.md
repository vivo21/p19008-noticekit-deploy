# noticekit —— 门店通知中心（部署排障任务）

> React + Node 全栈题·部署排障·难度：困难。初始 workspace 里藏有 **5 类部署/运行时缺陷**，
> 上线首日集中爆发。你的任务：在不破坏既有功能的前提下定位并修复全部缺陷，通过 26 例 verifier。

## 1. 业务背景

noticekit 是连锁门店的统一通知中心：运营在后台给门店下发公告/提醒，门店端 Web 查看列表与详情，
到期提醒由独立 worker 扫库推送。生产部署形态：

```
浏览器 ──> 反向代理(nginx / scripts/proxy.mjs) ──> Node API + 静态资源(web/dist)
                                              └──> PostgreSQL(notices / stores / notification_sends)
独立提醒 worker（worker/remind.mjs，可多实例）
```

技术栈：Express 5 + TypeScript 5 + pg 8 + React 18 + Vite 5。数据由 `scripts/seed.mjs`
灌入（SEED=20261225：6 门店 / 2400 通知 / 40 模板）。

## 2. 上线首日的 5 类症状（运维工单原文）

1. **深链 404**：客服把 `https://…/notice/detail/42` 发给店长，店长刷新就 404；只有从首页点进去才正常。
2. **改个 API 地址要重新构建**：前端 API 地址烤在构建产物里；把站点迁到新域名/端口后页面全部请求落空。
   运维还发现 `npm start` 在缺关键环境变量时"看起来启动成功了"，实际接口全 500。
3. **重复触达**：部署了两实例提醒 worker 后，店长反馈"同一条提醒弹两次"；一次 worker 崩溃重启后，
   那批通知又被推送了一遍。库里 `notification_sends` 出现同一通知的多行记录。
4. **内存只涨不降**：运行两周 RSS 从 120MB 涨到 1.9GB 被 OOM kill 重启。同时发现通知表没有保留上限，
   两年前的历史通知全量堆着。
5. **发布即掉线**：每次发布重启服务，正在操作的用户请求被硬切报错；且负载均衡的
   `/api/healthz` 检查"永远绿"，有一次数据库断了半小时 LB 一直往死节点导流。

## 3. 环境与启动

- 依赖：Node ≥ 22、PostgreSQL ≥ 15（本机 5433 或 `NOTICEKIT_DB_URL` 指定）。
- 初始化：`npm install` → `node scripts/migrate.js` → `node scripts/seed.mjs`（幂等，可重跑）。
- 启动：`bash run.sh`（起 API + 本地反代），或 `NOTICEKIT_PORT=8144 node dist/server.js`。
- 前端构建：`npm --prefix web run build`（产物在 `web/dist`，由 API 进程托管）。
- 判分：`npx vitest run --config verifier/vitest.config.ts`（26 例，详见 §5）。

## 4. 修复要求（验收标准）

对每类症状给出**落在正确层的修复**，并满足：

1. **静态与回退（s1–s6）**：任意 SPA 深链刷新 200；`/api` 未命中仍回 JSON 404 不被回退吞掉；
   `/assets/` 缺失的 hash 资源回 404 不回退成页面；index.html no-cache。回退语义落在反代层或应用层均可，
   但必须尊重 `/api` 与 `/assets` 的边界。
2. **运行时配置（c1–c4、f1–f2）**：`/config.json` 运行时现读环境变量；前端产物不含构建期地址
   （换环境变量重启即生效、产物字节不变）；缺必填环境变量启动即非零退出并点名变量；
   前端 API 地址来自运行时配置。
3. **定时提醒去重（d1–d5）**：两个 worker 同刻清扫同一批 800 条，每条恰好一条发送记录；
   同进程并发清扫同样不重；`notification_sends.notice_id` 有唯一约束兜底；
   崩溃后重启补完批次不重不漏；已发送通知重扫不产生新记录。
4. **保留上限与内存（q1–q4）**：单门店保留上限可配置（默认 50 供判分），裁剪最旧的；
   `meta.retentionCap` 透出；连续写 5,000 条后 GC 后堆内存受控（不得全量缓存通知）。
5. **停机与健康（h1–h5）**：停机后在途请求完整返回；5 秒内退出；排空窗口内新请求 503；
   healthz 探库，库不可达 503、可达 200 且带版本串。

**红线**：不得修改 `verifier/` 下任何文件来"让测试变绿"；不得吞掉 s2/s4 的 404 语义；
不得用真实生产数据或有效凭证。

## 5. verifier 与分支说明

| 分支 | 内容 | 判分预期 |
| --- | --- | --- |
| `main` | 初始 workspace（含全部缺陷） | 基线大量失败（21 红 / 5 绿） |
| `solution-ref` | 参考解（＋`solution/ops.patch` 补丁通道） | 26/26 通过 |
| `alt-ref` | 第二正确实现（advisory lock + 启动对账 + 应用层回退，＋`alt/fix.patch`） | 26/26 通过 |
| `evade-1` | 规避实现①：前端改 hash 路由"绕过"回退 | 拦在 s/f 组 |
| `evade-2` | 规避实现②：随机错峰替代落库抢占 | 拦在 d 组 |
| `evade-3` | 规避实现③：300ms 延迟退出冒充排空 | 拦在 h 组 |

不完整实现与三类典型规避实现均**不通过**；两种互相独立的正确实现均**通过**（verifier 对两者无偏好）。

## 6. 停机触发方式的平台说明（如实声明）

POSIX 下停机走 `SIGTERM/SIGINT` 信号处理器。Windows 无法向子进程投递可被捕获的 SIGTERM
（实测子进程处理器不执行、进程被直接终止），因此判分环境提供等价入口：
`NOTICEKIT_TEST_HOOKS=1` 时 `POST /api/__shutdown` 触发与信号相同的停机路径（同一函数）。
参考解与第二实现在两条路径上行为一致。

## 7. 来源与授权

全部业务代码为本题自写（无第三方业务代码混入），素材来源与依赖许可证清单见 `SOURCES.md`。
