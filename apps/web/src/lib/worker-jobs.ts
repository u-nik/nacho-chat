// Jobs for a worker without the page ever waiting for them (specification 5.12): one after another, the latest first, as
// it is the one somebody looks at. If one takes longer than its time, the worker is terminated, that job has no result,
// and a new worker takes the rest.

type Reply<Result> = { type: "ready" } | { type: "done"; id: number; result: Result | null };

interface WorkerJobs<Job, Result> {
  // For the error when the worker does not run: what it does.
  task: string;
  timeMaxMs: number;
  start: () => Worker;
  // What the worker answers; null: nothing the page knows.
  reply: (data: unknown) => Reply<Result> | null;
  // What the worker needs before this job and has not been given yet, one at a time; null: nothing. It reports ready
  // again for each, and taking it in does not count toward the job's time.
  needs?: (job: Job) => object | null;
  request: (id: number, job: Job) => object;
  // The worker is gone, and with it what it was given.
  stopped?: () => void;
}

interface Waiting<Job, Result> {
  job: Job;
  settle: (result: Result | null) => void;
  fail: (error: Error) => void;
}

// Does one job after another; null: it took too long, or the worker has no result for it. Fails if the worker does not
// load.
export function workerJobs<Job, Result>(jobs: WorkerJobs<Job, Result>): (job: Job) => Promise<Result | null> {
  // What is waiting for the worker, in the order of the requests; the last one is next.
  const queue: Waiting<Job, Result>[] = [];
  let worker: Worker | null = null;
  // The worker accepts requests.
  let ready = false;
  let sequence = 0;
  // What the worker is doing right now, and the timer that terminates it.
  let current: { id: number; waiting: Waiting<Job, Result>; limit: ReturnType<typeof setTimeout> } | null = null;

  const stop = () => {
    worker?.terminate();
    worker = null;
    ready = false;
    jobs.stopped?.();
    if (current !== null) {
      clearTimeout(current.limit);
      current = null;
    }
  };

  // The worker does not run: what waits for it fails, and the next job tries again.
  const giveUp = (reason: string) => {
    const all = queue.splice(0);
    if (current !== null) {
      all.push(current.waiting);
    }
    stop();
    for (const { fail } of all) {
      fail(new Error(`The worker that ${jobs.task} does not run: ${reason}`));
    }
  };

  const next = () => {
    const waiting = queue.at(-1);
    if (worker === null || !ready || current !== null || waiting === undefined) {
      return;
    }
    const needed = jobs.needs?.(waiting.job) ?? null;
    if (needed !== null) {
      ready = false;
      worker.postMessage(needed);
      return;
    }
    queue.pop();
    sequence += 1;
    current = { id: sequence, waiting, limit: setTimeout(expired, jobs.timeMaxMs) };
    worker.postMessage(jobs.request(sequence, waiting.job));
  };

  const receive = (data: unknown) => {
    const reply = jobs.reply(data);
    if (reply === null) {
      return;
    }
    if (reply.type === "ready") {
      ready = true;
    } else if (current !== null && reply.id === current.id) {
      clearTimeout(current.limit);
      const { waiting } = current;
      current = null;
      waiting.settle(reply.result);
    }
    next();
  };

  const start = () => {
    try {
      worker = jobs.start();
    } catch (error) {
      giveUp(String(error));
      return;
    }
    worker.onmessage = (event: MessageEvent<unknown>) => receive(event.data);
    // A worker that cannot be loaded reports only here, without a message; one that runs catches what a job sets off
    // itself.
    worker.onerror = (event) => giveUp(event.message || "it did not load");
  };

  // The job took too long: a new worker takes the rest, if anything is waiting.
  const expired = () => {
    const waiting = current?.waiting;
    stop();
    waiting?.settle(null);
    if (queue.length > 0) {
      start();
    }
  };

  return (job) =>
    new Promise((settle, fail) => {
      queue.push({ job, settle, fail });
      if (worker === null) {
        start();
      }
      next();
    });
}
