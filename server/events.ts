// In-process event bus feeding the SSE stream, plus a ring buffer so a freshly opened
// monitor gets recent history.
import { EventEmitter } from "node:events";

export type LogLevel = "info" | "warn" | "error" | "debug";

export interface LogLine {
  at: number;
  level: LogLevel;
  msg: string;
  domain?: string;
  url?: string;
}

export class Bus extends EventEmitter {
  private ring: LogLine[] = [];
  private cap = 1000;

  log(level: LogLevel, msg: string, extra: Partial<LogLine> = {}) {
    const line: LogLine = { at: Date.now(), level, msg, ...extra };
    this.ring.push(line);
    if (this.ring.length > this.cap) this.ring.splice(0, this.ring.length - this.cap);
    this.emit("event", { type: "log", line });
    if (process.env.CRAWLER_QUIET !== "1" && level !== "debug") {
      const t = new Date(line.at).toISOString().slice(11, 19);
      console.log(`${t} ${level.padEnd(5)} ${msg}`);
    }
  }

  send(type: string, data: unknown) {
    this.emit("event", { type, ...((data as object) ?? {}) });
  }

  recent(n = 300): LogLine[] {
    return this.ring.slice(-n);
  }
}
