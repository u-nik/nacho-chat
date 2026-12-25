import { Worker as Thread } from "node:worker_threads";

// The browser's `Worker` in Node, as far as src/lib uses it: a module worker with `onmessage`, `postMessage` and
// `terminate`. The module runs in a thread of its own and really gets stuck there. A test waits for a worker that owes
// an answer and ends without one that has nothing left to do.
const BOOT = `
  const { parentPort, workerData } = require("node:worker_threads");
  globalThis.postMessage = (message) => parentPort.postMessage(message);
  import(workerData).then(() => parentPort.on("message", (data) => globalThis.onmessage({ data })));
`;

export class WebWorker {
  onmessage = null;
  onerror = null;
  #thread;

  constructor(url) {
    this.#thread = new Thread(BOOT, { eval: true, workerData: String(url) });
    this.#thread.on("message", (data) => {
      this.#thread.unref();
      this.onmessage?.({ data });
    });
    this.#thread.on("error", (error) => this.onerror?.({ message: String(error) }));
  }

  postMessage(message) {
    this.#thread.ref();
    this.#thread.postMessage(message);
  }

  terminate() {
    void this.#thread.terminate();
  }
}
