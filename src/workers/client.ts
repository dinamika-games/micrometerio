// The main thread's side of the vision worker: one request at a time per
// worker; live frames are dropped while the worker is busy.

import type { AnalyseOptions, Analysis } from "./analyse.ts";
import type { VisionRequest, VisionResponse } from "./vision-worker.ts";

export class VisionClient {
  private readonly worker = new Worker(new URL("./vision-worker.ts", import.meta.url), { type: "module" });
  private next = 1;
  private readonly pending = new Map<number, { resolve: (a: Analysis) => void; reject: (e: Error) => void }>();

  constructor() {
    this.worker.onmessage = (event: MessageEvent<VisionResponse>) => {
      const waiting = this.pending.get(event.data.id);
      if (waiting === undefined) return;
      this.pending.delete(event.data.id);
      if (event.data.analysis !== undefined) waiting.resolve(event.data.analysis);
      else waiting.reject(new Error(event.data.error));
    };
    this.worker.onerror = (event) => {
      for (const waiting of this.pending.values()) waiting.reject(new Error(event.message));
      this.pending.clear();
    };
  }

  get busy(): boolean {
    return this.pending.size > 0;
  }

  /** Analyse a picture; the bitmap is transferred (and closed by the worker). */
  analyse(bitmap: ImageBitmap, options: AnalyseOptions): Promise<Analysis> {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ id, bitmap, options } satisfies VisionRequest, [bitmap]);
    });
  }
}
