/**
 * 优雅停机的请求计数器。
 *
 * 排空语义：停机开始后不再接收新请求（守卫回 503），但监听口保持打开、
 * 在途请求继续完整处理；当最后一个在途请求落盘（finish）时，
 * 判分进程经 onSettled 得到通知，服务端此时才 server.close 并退出。
 */
export interface DrainTracker {
  enter(): void;
  exit(): void;
  isIdle(): boolean;
}

export function createDrainTracker(): DrainTracker {
  let active = 0;
  return {
    enter() {
      active++;
    },
    exit() {
      active--;
    },
    isIdle() {
      return active === 0;
    },
  };
}
