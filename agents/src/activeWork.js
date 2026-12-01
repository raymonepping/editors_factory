// src/activeWork.js — the one place work in progress can be stopped.
// runtime.js and dagWorker.js register every task/attempt here, so a
// timeout, a reset or a newer task stops the model call and the loop
// itself. Racing the loop against a timer, as this used to, only stopped
// waiting for it: the loop kept calling the model and its tools.

const controllers = new Set();

export class WorkStopped extends Error {}

/**
 * Registers one unit of work. Call `end()` when it finishes.
 * @returns {{signal: AbortSignal, stop: (reason: string) => void, end: () => void}}
 */
export function beginWork(timeoutMs) {
  const controller = new AbortController();
  controllers.add(controller);
  const timer = setTimeout(
    () => controller.abort(new Error("AGENT_TASK_TIMEOUT_MS exceeded")),
    timeoutMs,
  );
  return {
    signal: controller.signal,
    stop(reason) {
      controller.abort(new WorkStopped(reason));
    },
    end() {
      clearTimeout(timer);
      controllers.delete(controller);
    },
  };
}

/** Stops everything in progress because its run or task no longer exists. */
export function stopAllWork(reason) {
  for (const controller of controllers) {
    controller.abort(new WorkStopped(reason));
  }
}
