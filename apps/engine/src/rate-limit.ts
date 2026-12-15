/**
 * Server-key protection: `5` runs per IP per rolling hour AND a global daily cap
 * (`MAX_DAILY_SERVER_RUNS = 80`, UTC day). BYOK requests bypass both.
 */
import { MAX_DAILY_SERVER_RUNS, RUNS_PER_IP_PER_HOUR } from "./config.js";

const HOUR_MS = 60 * 60 * 1000;

export type RateLimitDecision =
  | { allowed: true }
  | { allowed: false; scope: "ip" | "global"; retryAfterSeconds: number; message: string };

export class ServerKeyRateLimiter {
  private readonly perIp = new Map<string, number[]>();
  private dayKey = "";
  private dayCount = 0;

  constructor(
    private readonly perIpPerHour = RUNS_PER_IP_PER_HOUR,
    private readonly dailyCap = MAX_DAILY_SERVER_RUNS,
    private readonly now: () => number = Date.now,
  ) {}

  private rollDay(nowMs: number): void {
    const key = new Date(nowMs).toISOString().slice(0, 10);
    if (key !== this.dayKey) {
      this.dayKey = key;
      this.dayCount = 0;
    }
  }

  /** Checks both limits and, if allowed, consumes one run for `ip`. */
  tryConsume(ip: string): RateLimitDecision {
    const nowMs = this.now();
    this.rollDay(nowMs);
    if (this.dayCount >= this.dailyCap) {
      const nextDay = Date.parse(`${this.dayKey}T00:00:00.000Z`) + 24 * HOUR_MS;
      return {
        allowed: false,
        scope: "global",
        retryAfterSeconds: Math.max(1, Math.ceil((nextDay - nowMs) / 1000)),
        message: `Global daily cap of ${this.dailyCap} server-key runs reached. Provide your own Fireworks key (X-Fireworks-Api-Key) or watch the recorded replay.`,
      };
    }
    const recent = (this.perIp.get(ip) ?? []).filter((t) => nowMs - t < HOUR_MS);
    if (recent.length >= this.perIpPerHour) {
      this.perIp.set(ip, recent);
      return {
        allowed: false,
        scope: "ip",
        retryAfterSeconds: Math.max(1, Math.ceil((recent[0]! + HOUR_MS - nowMs) / 1000)),
        message: `Rate limit: ${this.perIpPerHour} server-key runs per IP per hour. Provide your own Fireworks key (X-Fireworks-Api-Key) or watch the recorded replay.`,
      };
    }
    recent.push(nowMs);
    this.perIp.set(ip, recent);
    this.dayCount += 1;
    return { allowed: true };
  }

  get dailyUsed(): number {
    this.rollDay(this.now());
    return this.dayCount;
  }
}
