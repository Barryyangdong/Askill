import { randomUUID } from "node:crypto";

type Status = "waiting" | "verified" | "failed";

/** Only this running instance can issue and redeem a short-lived Skill handoff. */
export class WorkBuddyHandoffs {
  private entries = new Map<string, { status: Status; expires: number }>();

  begin(now = Date.now()) {
    for (const [id, entry] of this.entries) if (entry.expires <= now) this.entries.delete(id);
    const oldest = this.entries.keys().next().value;
    if (oldest && this.entries.size >= 32) this.entries.delete(oldest);
    const id = randomUUID();
    this.entries.set(id, { status: "waiting", expires: now + 30 * 60_000 });
    return id;
  }

  status(id: unknown, now = Date.now()) {
    if (typeof id !== "string") return "expired";
    const entry = this.entries.get(id);
    if (!entry || entry.expires <= now) { this.entries.delete(id); return "expired"; }
    return entry.status;
  }

  finish(id: string, status: "verified" | "failed", now = Date.now()) {
    if (this.status(id, now) === "waiting") this.entries.set(id, { status, expires: now + 5 * 60_000 });
  }

  claim(id: string) {
    const state = this.status(id);
    if (state !== "waiting") this.entries.delete(id);
    return { state };
  }
}
