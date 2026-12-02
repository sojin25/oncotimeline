/** Splits a stream of text chunks into complete lines. A line cut by a chunk boundary is kept until its newline arrives. */
export class LineSplitter {
  private buf = '';

  /** Feed a chunk; returns the complete non-empty lines it finished. */
  push(chunk: string): string[] {
    this.buf += chunk;
    const parts = this.buf.split('\n');
    this.buf = parts.pop() ?? '';
    return parts.map((l) => l.trim()).filter((l) => l !== '');
  }

  /** Call at end of stream: the last line may have no trailing newline. */
  flush(): string[] {
    const rest = this.buf.trim();
    this.buf = '';
    return rest === '' ? [] : [rest];
  }
}

/** Reads a streamed NDJSON body and calls onLine with each parsed JSON line, in order. */
export async function readNdjson(body: ReadableStream<Uint8Array>, onLine: (value: unknown) => void): Promise<void> {
  const reader = body.getReader();
  const dec = new TextDecoder();
  const split = new LineSplitter();
  const emit = (lines: string[]) => {
    for (const l of lines) {
      let v: unknown;
      try { v = JSON.parse(l); } catch { continue; } // skip a malformed line, keep the stream going
      onLine(v);
    }
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    emit(split.push(dec.decode(value, { stream: true })));
  }
  emit(split.push(dec.decode()));
  emit(split.flush());
}
