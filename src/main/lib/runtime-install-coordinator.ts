export type RuntimeProgress = (
  stage: "downloading" | "extracting" | "discovering",
  percent: number,
  downloaded?: number,
  total?: number
) => void;

type ProgressArgs = Parameters<RuntimeProgress>;

/** Coalesce installations of the same Java major within this process. */
export function createRuntimeInstallCoordinator() {
  const active = new Map<number, {
    promise: Promise<string>;
    listeners: Set<RuntimeProgress>;
    last?: ProgressArgs;
  }>();
  const notify = (listener: RuntimeProgress, args: ProgressArgs) => {
    try { listener(...args); } catch { /* a closed UI must not abort a shared installation */ }
  };
  return (version: number, install: (report: RuntimeProgress) => Promise<string>, listener?: RuntimeProgress): Promise<string> => {
    const existing = active.get(version);
    if (existing) {
      if (listener) {
        existing.listeners.add(listener);
        if (existing.last) notify(listener, existing.last);
      }
      return existing.promise;
    }
    const job: { promise: Promise<string>; listeners: Set<RuntimeProgress>; last?: ProgressArgs } = {
      listeners: new Set(listener ? [listener] : []),
      promise: Promise.resolve().then(() => install((...args) => {
        job.last = args;
        for (const callback of job.listeners) notify(callback, args);
      })).finally(() => active.delete(version)),
    };
    active.set(version, job);
    return job.promise;
  };
}
