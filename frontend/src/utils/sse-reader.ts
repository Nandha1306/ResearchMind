/*
 * Shared reader for the app's POST + Server-Sent Events streams (the AI agent,
 * Phase 5, and the literature review, Phase 6). Framework-free, so it is unit-
 * tested directly (tests/client-agent-stream.test.ts, client-review-stream.test.ts).
 *
 * Wire format (ai-service controllers): `event: <name>\ndata: <json>\n\n`;
 * comment lines such as the `: ping` heartbeat carry no event.
 */

/** One event as it came off the wire: its name and parsed JSON payload. */
export interface RawSseEvent {
  name: string;
  data: unknown;
}

/** Incremental SSE parser: chunk boundaries may fall anywhere. */
export class SseEventParser {
  private buffer = "";

  push(chunk: string): RawSseEvent[] {
    this.buffer += chunk;
    const blocks = this.buffer.split(/\r?\n\r?\n/);
    this.buffer = blocks.pop() ?? "";
    const events: RawSseEvent[] = [];
    for (const block of blocks) {
      let name = "";
      const data: string[] = [];
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith("event:")) name = line.slice(6).trim();
        else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
      }
      if (!name || data.length === 0) continue;
      try {
        events.push({ name, data: JSON.parse(data.join("\n")) });
      } catch {
        // A malformed payload is skipped; a run's outcome comes from its last event.
      }
    }
    return events;
  }

  /** Parse a final event that was not followed by a blank line. */
  flush(): RawSseEvent[] {
    if (!this.buffer.trim()) return [];
    const rest = this.buffer;
    this.buffer = "";
    return this.push(`${rest}\n\n`);
  }
}

/** Typed events from raw ones; `toEvent` returns null for unknown or malformed events. */
export class TypedSseParser<E> {
  private readonly raw = new SseEventParser();
  private readonly toEvent: (name: string, data: unknown) => E | null;

  constructor(toEvent: (name: string, data: unknown) => E | null) {
    this.toEvent = toEvent;
  }

  private typed(events: RawSseEvent[]): E[] {
    const out: E[] = [];
    for (const { name, data } of events) {
      const event = this.toEvent(name, data);
      if (event) out.push(event);
    }
    return out;
  }

  push(chunk: string): E[] {
    return this.typed(this.raw.push(chunk));
  }

  flush(): E[] {
    return this.typed(this.raw.flush());
  }
}

export type SseStreamOutcome = { kind: "done" } | { kind: "incomplete" };

export interface ReadSseStreamOptions<E> {
  toEvent: (name: string, data: unknown) => E | null;
  onEvent: (event: E) => void;
  /** The last event of a complete stream (`done`); nothing after it is delivered. */
  isFinal: (event: E) => boolean;
  /** Turns false when the user stopped the run or started another. */
  isCurrent?: () => boolean;
}

/**
 * Read a stream to its end, handing each event to `onEvent` in order. Stops at
 * the final event. Returns null, without delivering anything more, once
 * `isCurrent` turns false; `incomplete` when the stream closed without its
 * final event.
 */
export const readSseStream = async <E>(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  { toEvent, onEvent, isFinal, isCurrent = () => true }: ReadSseStreamOptions<E>
): Promise<SseStreamOutcome | null> => {
  const parser = new TypedSseParser(toEvent);
  const decoder = new TextDecoder();
  let finished = false;

  const deliver = (events: E[]) => {
    for (const event of events) {
      if (finished) return;
      onEvent(event);
      if (isFinal(event)) finished = true;
    }
  };

  while (!finished) {
    const { done, value } = await reader.read();
    if (!isCurrent()) {
      reader.cancel().catch(() => undefined);
      return null;
    }
    if (done) break;
    if (value && value.length > 0) deliver(parser.push(decoder.decode(value, { stream: true })));
  }

  if (finished) {
    reader.cancel().catch(() => undefined);
    return { kind: "done" };
  }
  deliver(parser.push(decoder.decode()));
  deliver(parser.flush());
  return finished ? { kind: "done" } : { kind: "incomplete" };
};
