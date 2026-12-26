# SELF-CHECK —— p19008 noticekit 交付自查（SOP §4）

> 自查完成时间：2026-12-27 凌晨（交叉验证加固 + 六分支台账重跑 + 全新 clone 复验完成后）。
> 本文档只陈述已核验事实，每条附核验方式与出处。

## 1. 交付物齐备性（对照验收标准逐条）

| AC | 要求 | 落点 | 状态 |
| --- | --- | --- | --- |
| 1 | 任务说明/初始 workspace/参考解/verifier 齐全 | `TASK.md`、`trajectory.md`、`main` 分支工程、`solution-ref`（＋ops.patch）、`alt-ref`（＋alt/fix.patch）、`verifier/` 26 例 | ✓ |
| 2 | 环境独立启动、稳定复现 | 全新空目录 clone → install → build → vitest 全流程跑通（§6） | ✓ |
| 3 | verifier 独立设计，覆盖功能/回归/正确性/性能 | 26 例六组：静态回退 s×6、运行时配置 c×4、前端 f×2、去重 d×5、上限内存 q×4（含 GC 后堆口径与上限可配置）、停机健康 h×5（排空期三类新请求 503） | ✓ |
| 4 | 不完整实现与规避不通过；不同正确实现均通过 | main 22 红；evade-1/2/3 被拦（精确红集）；4 个变异探针各自判红（§2）；solution-ref 与 alt-ref 两种独立实现 26/26 | ✓ |
| 5 | 附来源与授权说明 | `SOURCES.md`（自写声明 + 依赖许可证表 + 授权范围） | ✓ |

## 2. 判分能否真拦缺陷（拿"错"实现跑"对"测试应失败）

- 基线（故意含 5 类缺陷）：22/26 红，红集与缺陷一一对应（绿为 s2、s4、d5、h2，见 `EVIDENCE.md` §3）。
- 三类典型规避实现全部被拦且红集精确：evade-2 恰好 {d1–d4}、evade-3 恰好 {h1,h3}、
  evade-1 红集与基线相同（s1/s6/f2 深链契约仍红）。
- 交叉验证轮 4 个变异探针（`evidence/probes/`，补丁基于 solution-ref，判分器加固前全为假绿/漏拦）：
  probe1 上限写死 50 → 恰红 q3；probe2 半套 fail-fast → 恰红 c4；probe3 排空只拦 healthz → 恰红 h3；
  probe4 nginx.conf 只改注释 → 恰红 s5（结果原文见 `evidence/probes/summary.json`）。
- 两种互不相同（ON CONFLICT 抢占 vs advisory lock＋对账；反代回退 vs 应用层回退）的正确
  实现均 26/26，verifier 无对单一实现的偏好。

## 3. 期望值非实现自证

- d 组计数：SQL `count(*)/count(DISTINCT)` 直接对库现算；
- q 组保留条数：对库 `count(*)`；q4 堆内存：`process.memoryUsage()` 经 GC 后读数，阈值 4MB 来自判分器；
  q3 第二档上限 7 由环境变量注入新实例后对库计数；
- c 组哨兵：环境变量与 global-setup 构建期注入域名，断言「产物不含该域名」，与实现无关；
- h 组时序与状态码：判分器自行计时/发请求（rawRequest，禁用连接池）；排空期三类新请求由判分器直接发。

## 4. 文案与红线

- 六分支全部受控文本文件（除日志与锁文件）逐文件 grep：英文缺省词、拉丁假文、中文对应词
  三类禁词命中 0；全大写 TODO/TBD 命中 0；CR 字节 0。
- verifier 六分支 blob 逐字节一致（`.gitattributes` eol=lf；`git ls-tree` 各分支 8 文件哈希相同）。
- `/api` 404 语义（s2）与 `/assets` 404（s4）在参考解中未被回退吞掉（基线此两项绿，修复后仍绿）。
- 基础 schema `migrations/001_noticekit.sql` 六分支同一哈希 `d66fd7fa8396…`。

## 5. 匿名取回与 MANIFEST

- `MANIFEST.sha256` 覆盖 main 全部 57 个 tracked 文件（自排除 MANIFEST 自身），`sha256sum -c` 当场全绿；
- 全新 `git clone --no-local` 后在 clone 目录再跑 `sha256sum -c MANIFEST.sha256` 全绿
  （§6 复验输出）——与本地仓库逐字节一致。

## 6. 全新空目录 clone 复验（2026-12-27 00:40 实测）

- clone 路径：`D:/ClawHunt/tmp/p19008-clone2`（全新目录，仅 `git clone --no-local --branch main` 产物）；
- `npm install` → `npm --prefix web install` → 双 build → vitest：基线 **22 failed / 4 passed (26)**
  （与本地 main 台账完全一致；Test Files 5 failed (5)，绿 s2/s4/d5/h2）；
- `sha256sum -c MANIFEST.sha256`：全绿（57 文件逐字节一致）；
- `git apply solution/ops.patch` → 重建 → vitest：**Test Files 5 passed (5) / Tests 26 passed (26)**；
- `git apply alt/fix.patch`（另起净 clone 或回退后）→ 重建 → vitest：**26 passed (26)**。

## 7. 已知局限（如实）

1. Windows 判分环境停机走 `POST /api/__shutdown`（与 SIGTERM 同一停机函数），非信号本身——
   平台限制，TASK.md §6 已声明，不冒充。
2. 本机 PG 17.6 在历史轮次台账期间崩溃过一次，WAL 恢复后数据完好；最终六分支台账与 clone
   复验均为恢复后全新一轮。
3. nginx.conf 为配置文案（本机无 nginx 实例），反代行为以 `scripts/proxy.mjs`（Node 等价实现）
   实测为准；s5 现只审 nginx.conf 的非注释指令，容错两层实现（反代层 try_files 或应用层
   `NOTICEKIT_APP_FALLBACK` 且显式排除 `/api`）。
4. 基线/evade-1/evade-3 台账里各有 1 条 unhandled `ECONNRESET` 噪声（vitest "Errors 1 error"）——
   来源是 h3 用例排空探针请求在硬切/立即退出时连接被重置；不影响任何用例判定
   （各分支 failed/passed 计数与红绿集均稳定复现）。参考解/第二实现台账无此噪声。
5. 交叉验证轮发现并修复 4 处判分盲区（详见 `EVIDENCE.md §7`）：修复只动 `verifier/` 四个用例
   断言与文档/台账，参考解、第二实现、三个 evade 的业务代码零改动；用例数仍 26。
