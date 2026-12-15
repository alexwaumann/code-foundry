// The text of three files. A real reader would get it from the app or its own backend.

const queue = `import { EventEmitter } from "node:events";

export interface Job<T> {
  id: string;
  run: (signal: AbortSignal) => Promise<T>;
  /** Higher goes first. */
  priority?: number;
}

type Waiting = { job: Job<unknown>; resolve: (value: unknown) => void; reject: (reason: Error) => void };

const DEFAULT_LIMIT = 4;

/** Runs a few jobs at once and keeps the rest in order. */
export class Queue extends EventEmitter {
  #running = new Map<string, AbortController>();
  #waiting: Waiting[] = [];

  constructor(private readonly limit = DEFAULT_LIMIT) {
    super();
    if (limit < 1) throw new RangeError(\`limit must be 1 or more, not \${limit}\`);
  }

  get size(): number {
    return this.#running.size + this.#waiting.length;
  }

  add<T>(job: Job<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      this.#waiting.push({ job, resolve: resolve as (value: unknown) => void, reject });
      // Stable, so jobs of one priority keep the order they came in.
      this.#waiting.sort((a, b) => (b.job.priority ?? 0) - (a.job.priority ?? 0));
      this.#next();
    });
  }

  cancel(id: string): boolean {
    const controller = this.#running.get(id);
    controller?.abort();
    const before = this.#waiting.length;
    this.#waiting = this.#waiting.filter((entry) => entry.job.id !== id);
    return controller !== undefined || this.#waiting.length < before;
  }

  #next(): void {
    while (this.#running.size < this.limit) {
      const entry = this.#waiting.shift();
      if (!entry) break;
      const { job, resolve, reject } = entry;
      const controller = new AbortController();
      this.#running.set(job.id, controller);
      this.emit("start", job.id);
      job.run(controller.signal).then(resolve, reject).finally(() => {
        this.#running.delete(job.id);
        this.emit("end", job.id);
        this.#next();
      });
    }
    if (this.size === 0) this.emit("idle");
  }
}
`

const readme = `<img src="docs/logo.svg" alt="Three lines of text" width="48">

# Queue

A small job queue. It runs **four** jobs at once unless you say otherwise, and the rest wait
by priority. The whole of it is [one file](src/queue.ts).

\`\`\`sh
npm install --save job-queue # needs Node 22
\`\`\`

## Usage

\`\`\`ts
const queue = new Queue(2);
queue.on("idle", () => console.log("all done"));
await queue.add({ id: "build", priority: 1, run: (signal) => build({ signal }) });
\`\`\`

| Call | What it does |
| --- | --- |
| [\`add\`](src/queue.ts#L28-L35) | Adds a job and resolves with its result. |
| [\`cancel\`](src/queue.ts#L37-L43) | Ends a running job, or takes a waiting one out. |

- [x] Keep the order of equal jobs
- [ ] Say which job is next

A long run writes [its events](log/events.ts#L15000) to one file. This one is
[not here](docs/gone.md), and the [TypeScript handbook](https://www.typescriptlang.org/docs/)
is on the web.
`

/** 30,000 lines, a little over 1 MiB. */
function events() {
  const lines = []
  for (let i = 1; lines.length < 30000; i++) {
    lines.push(
      `export function onEvent${i}(at: number, job: string) {`,
      `  // The ${i}th event of the run, as it was written down.`,
      `  const name: string = job.padEnd(24) + ":event-${i}";`,
      `  return { name, at: at + ${i}, kind: ${i % 3 ? '"start"' : '"end"'} } as const;`,
      '}',
      '',
    )
  }
  return lines.slice(0, 30000).join('\n') + '\n'
}

/** @type {Readonly<Record<string, string>>} */
export const files = { 'README.md': readme, 'src/queue.ts': queue, 'log/events.ts': events() }
