const MAX_ATTEMPTS = 3;
const DEBOUNCE_MS = 250;

export type KeyRevisions = ReadonlyMap<string, number>;
type WriteResult = "success" | "retry" | "capacity";
type Writer<Options> = (versions: KeyRevisions, options?: Options) => Promise<WriteResult>;

// Each storage backend owns a queue. Only the exact revisions accepted by
// that backend may be cleared, even if a key changes during an awaited write.
export class WriteQueue<Options = never> {
  private revisions = new Map<string, number>();
  private generation = 0;
  private attempts = 0;
  private blocked = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pending: Promise<WriteResult> | null = null;

  private readonly ready: () => boolean;
  private readonly write: Writer<Options>;

  constructor(ready: () => boolean, write: Writer<Options>) {
    this.ready = ready;
    this.write = write;
  }

  get revision() { return this.generation; }
  get dirty() { return this.revisions.size > 0; }
  get keys() { return this.revisions.keys(); }
  has(key: string) { return this.revisions.has(key); }

  mark(key: string) {
    this.revisions.set(key, ++this.generation);
    this.attempts = 0;
    this.blocked = false;
    if (this.ready()) this.schedule();
  }

  isCurrent(versions: KeyRevisions) {
    return [...versions].every(([key, revision]) => this.revisions.get(key) === revision);
  }

  acknowledge(versions: KeyRevisions) {
    for (const [key, revision] of versions) {
      if (this.revisions.get(key) === revision) this.revisions.delete(key);
    }
  }

  private cancelTimer() {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  schedule() {
    if (!this.dirty || !this.ready() || this.blocked || this.attempts >= MAX_ATTEMPTS) return;
    this.cancelTimer();
    this.timer = setTimeout(() => { void this.flush(); }, DEBOUNCE_MS);
  }

  async flush(options?: Options) {
    this.cancelTimer();
    while (this.pending) await this.pending;
    if (!this.ready() || !this.dirty) return;
    this.cancelTimer();
    const generation = this.generation;
    const write = this.write(new Map(this.revisions), options);
    this.pending = write;
    try {
      const status = await write;
      if (generation === this.generation) {
        this.blocked = status === "capacity";
        this.attempts = status === "success" ? 0 : this.attempts + 1;
      }
    } finally {
      if (this.pending === write) this.pending = null;
      this.schedule();
    }
  }

  async shutdown(delayMs = 0) {
    this.cancelTimer();
    for (let attempt = 0; attempt < MAX_ATTEMPTS; ++attempt) {
      if (this.blocked && this.dirty) return false;
      await this.flush();
      if (!this.pending && !this.dirty) return true;
      if (delayMs && !this.blocked) await new Promise(resolve => setTimeout(resolve, delayMs));
    }
    return !this.pending && !this.dirty;
  }

  reset() {
    this.cancelTimer();
    this.pending = null;
    this.revisions.clear();
    this.generation = 0;
    this.attempts = 0;
    this.blocked = false;
  }
}
