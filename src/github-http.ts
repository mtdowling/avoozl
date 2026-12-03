import {
  MessageChannel,
  receiveMessageOnPort,
  Worker,
  type MessagePort,
} from "node:worker_threads";

/** One HTTP request to GitHub. */
export interface Sent {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: string;
}
/** GitHub's answer, or the reason the request never got one. */
export type Received =
  | { status: number; headers: [string, string][]; text: string }
  | { error: string };

// The worker runs on its own thread and keeps its connections open between
// requests. It shares only the module text, so it reads everything it needs
// from workerData.
function serve() {
  const { workerData } = require("node:worker_threads");
  const flag: Int32Array = workerData.flag,
    port: MessagePort = workerData.port;
  port.on(
    "message",
    async ({ requests, limit }: { requests: Sent[]; limit: number }) => {
      const out: Received[] = new Array(requests.length);
      let next = 0;
      const lane = async () => {
        while (next < requests.length) {
          const i = next++,
            r = requests[i];
          try {
            const res = await fetch(r.url, {
              method: r.method,
              headers: r.headers,
              body: r.body,
              signal: AbortSignal.timeout(60000),
            });
            out[i] = {
              status: res.status,
              headers: [...res.headers],
              text: await res.text(),
            };
          } catch (e) {
            const err = e as Error & { cause?: Error };
            out[i] = { error: String(err.cause?.message ?? err.message ?? e) };
          }
        }
      };
      await Promise.all(
        Array.from({ length: Math.min(limit, requests.length) }, lane),
      );
      port.postMessage(out);
      Atomics.store(flag, 0, 1);
      Atomics.notify(flag, 0);
    },
  );
}

let client: { port: MessagePort; flag: Int32Array } | undefined;
/**
 * Sends `requests`, at most `limit` at a time, and blocks until every one
 * is answered, so callers stay synchronous.
 */
export function exchange(requests: Sent[], limit = 6): Received[] {
  if (!requests.length) return [];
  if (!client) {
    const flag = new Int32Array(new SharedArrayBuffer(4)),
      { port1, port2 } = new MessageChannel();
    new Worker(`(${serve})()`, {
      eval: true,
      workerData: { flag, port: port2 },
      transferList: [port2],
    }).unref();
    client = { port: port1, flag };
  }
  const { port, flag } = client;
  Atomics.store(flag, 0, 0);
  port.postMessage({ requests, limit });
  const waited = Atomics.wait(
    flag,
    0,
    0,
    65000 * Math.ceil(requests.length / limit),
  );
  const reply = receiveMessageOnPort(port);
  if (waited === "timed-out" || !reply) {
    // A late answer must not reach the next caller.
    client = undefined;
    throw Error("GitHub did not answer in time.");
  }
  return reply.message as Received[];
}
