import type PQueue from 'p-queue';
import type { LoadingManager } from 'three';

const priorities = { desk: 4, bench: 3, gear: 2, cabinet: 1 };
export type RearArea = keyof typeof priorities;
type Area = RearArea;
export type DeferRoomAsset = (load: () => Promise<unknown>) => void;
type Job = { id: string; area: Area; load: () => Promise<unknown> };

export function rearLoading(manager: LoadingManager, prioritized: boolean) {
  const token = 'deferred-room-detail';
  const jobs: Job[] = [];
  const waiting = new Set<Job>();
  const areaRemaining = new Map<Area, number>([
    ['desk', 0],
    ['bench', 0],
    ['gear', 0],
    ['cabinet', 0],
  ]);
  const areaResolvers = new Map<Area, (() => void)[]>();
  const areaDone = new Set<Area>();
  let queue: PQueue | undefined;
  let preferred: Area | undefined;
  let started = false;
  let done = false;
  manager.itemStart(token);
  const ready = new Promise<void>((resolve) => {
    manager.onLoad = () => {
      done = true;
      resolve();
    };
  });

  function resolveAreaIfEmpty(area: Area) {
    if (!started || areaDone.has(area)) return;
    if ((areaRemaining.get(area) ?? 0) > 0) return;
    areaDone.add(area);
    const waiters = areaResolvers.get(area);
    if (waiters) {
      areaResolvers.delete(area);
      for (const resolve of waiters) resolve();
    }
  }

  function finishJob(area: Area) {
    const next = Math.max(0, (areaRemaining.get(area) ?? 1) - 1);
    areaRemaining.set(area, next);
    resolveAreaIfEmpty(area);
  }

  function priority(job: Job) {
    return job.area === preferred ? 5 : priorities[job.area];
  }

  function launchTogether() {
    for (const area of areaRemaining.keys()) resolveAreaIfEmpty(area);
    return Promise.allSettled(
      jobs.splice(0).map(({ area, load }) => {
        try {
          return Promise.resolve(load()).finally(() => finishJob(area));
        } catch {
          manager.itemError(token);
          finishJob(area);
          return Promise.resolve();
        }
      }),
    );
  }

  async function launchPrioritized() {
    for (const area of areaRemaining.keys()) resolveAreaIfEmpty(area);
    let scheduler: PQueue;
    try {
      const { default: Queue } = await import('p-queue');
      scheduler = new Queue({ concurrency: 3, autoStart: false });
    } catch {
      await launchTogether();
      return;
    }
    queue = scheduler;
    for (const job of jobs.splice(0)) {
      waiting.add(job);
      void scheduler
        .add(
          () => {
            waiting.delete(job);
            try {
              return Promise.resolve(job.load()).finally(() => finishJob(job.area));
            } catch (error) {
              finishJob(job.area);
              throw error;
            }
          },
          { id: job.id, priority: priority(job) },
        )
        .catch(() => {});
    }
    try {
      scheduler.start();
      await scheduler.onIdle();
    } finally {
      waiting.clear();
      queue = undefined;
    }
  }

  return {
    ready,
    areaReady(area: Area): Promise<void> {
      if (areaDone.has(area)) return Promise.resolve();
      return new Promise<void>((resolve) => {
        const list = areaResolvers.get(area);
        if (list) list.push(resolve);
        else areaResolvers.set(area, [resolve]);
      });
    },
    isStarted() {
      return started;
    },
    isDone() {
      return done;
    },
    getPreferredArea() {
      return preferred;
    },
    defer(area: Area): DeferRoomAsset {
      return (load) => {
        areaRemaining.set(area, (areaRemaining.get(area) ?? 0) + 1);
        jobs.push({ area, load, id: `${area}-${jobs.length}` });
      };
    },
    prepare(area?: Area) {
      if (area && area !== preferred) {
        preferred = area;
        for (const job of waiting) queue?.setPriority(job.id, priority(job));
      }
      if (!started) {
        started = true;
        void (prioritized ? launchPrioritized() : launchTogether())
          .catch(() => manager.itemError(token))
          .finally(() => {
            for (const key of areaRemaining.keys()) {
              areaRemaining.set(key, 0);
              resolveAreaIfEmpty(key);
            }
            manager.itemEnd(token);
          });
      }
      return ready;
    },
  };
}
