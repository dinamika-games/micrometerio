// The main thread's side of a vision worker: requests are answered in turn;
// live frames are dropped while the worker is busy.

import type { AnalyseOptions, Analysis } from "./analyse.ts";
import type { VisionRequest, VisionResponse } from "./vision-worker.ts";
import type { PreparedFrame, RecordRequest } from "../recording/frame.ts";
import type { FuseFrame, FusedRows, FuseStatistics } from "../recording/fuse.ts";

type Answer = Exclude<VisionResponse, { error: string }>;

export class VisionClient {
  private readonly worker = new Worker(new URL("./vision-worker.ts", import.meta.url), { type: "module" });
  private next = 1;
  private readonly pending = new Map<number, { resolve: (a: Answer) => void; reject: (e: Error) => void }>();

  constructor() {
    this.worker.onmessage = (event: MessageEvent<VisionResponse>) => {
      const waiting = this.pending.get(event.data.id);
      if (waiting === undefined) return;
      this.pending.delete(event.data.id);
      if ("error" in event.data) waiting.reject(new Error(event.data.error));
      else waiting.resolve(event.data);
    };
    this.worker.onerror = (event) => {
      for (const waiting of this.pending.values()) waiting.reject(new Error(event.message));
      this.pending.clear();
    };
  }

  get busy(): boolean {
    return this.pending.size > 0;
  }

  private send(request: VisionRequest, transfer: Transferable[]): Promise<Answer> {
    return new Promise((resolve, reject) => {
      this.pending.set(request.id, { resolve, reject });
      this.worker.postMessage(request, transfer);
    });
  }

  /** Analyse a picture; the bitmap is transferred (and closed by the worker). */
  async analyse(bitmap: ImageBitmap, options: AnalyseOptions): Promise<Analysis> {
    const answer = await this.send({ kind: "analyse", id: this.next++, bitmap, options }, [bitmap]);
    if (!("analysis" in answer)) throw new Error("Unexpected answer");
    return answer.analysis;
  }

  /** Analyse a frame of a recording and, if it is good, resample it into the reference picture. */
  async record(bitmap: ImageBitmap, options: AnalyseOptions, record: RecordRequest): Promise<{ analysis: Analysis; frame: PreparedFrame | null }> {
    const answer = await this.send({ kind: "analyse", id: this.next++, bitmap, options, record }, [bitmap]);
    if (!("analysis" in answer)) throw new Error("Unexpected answer");
    return { analysis: answer.analysis, frame: answer.frame };
  }

  /** Combine a band of rows of the frames of a recording; their pixels are transferred (unusable afterwards). */
  async fuse(frames: readonly FuseFrame[], width: number, rows: number, statistics: FuseStatistics): Promise<FusedRows> {
    const answer = await this.send({ kind: "fuse", id: this.next++, frames, width, rows, statistics }, frames.map((f) => f.data.buffer));
    if (!("fused" in answer)) throw new Error("Unexpected answer");
    return answer.fused;
  }

  terminate(): void {
    this.worker.terminate();
    for (const waiting of this.pending.values()) waiting.reject(new Error("Stopped"));
    this.pending.clear();
  }
}
