// One line for the GPU: chat turns and Studio runs share the device, so they take turns in
// arrival order instead of interleaving their decode steps.
export class GpuQueue {
  waiting = 0;
  private tail: Promise<unknown> = Promise.resolve();

  /** Runs `job` after everything queued before it. A request closed while waiting is dropped (499). */
  run<T>(job: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    this.waiting++;
    const run = this.tail.then(async () => {
      this.waiting--;
      if (signal?.aborted) throw Object.assign(new Error("request closed before its turn"), { status: 499 });
      return job();
    });
    this.tail = run.catch(() => {});
    return run;
  }
}

export const gpu = new GpuQueue();
