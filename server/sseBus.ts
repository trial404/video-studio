import type { ServerResponse } from "node:http";

export type SseEventType =
  | "project_updated"
  | "projects_changed"
  | "job_progress"
  | "compute_telemetry"
  | "activity_event"
  | "lock_changed"
  | "orico_status"
  | "pipeline_paused";

interface SseClient {
  id: string;
  res: ServerResponse;
  projectId?: string;
}

interface LockEntry {
  expiresAt: number;
  holder: string;
}

class SseBus {
  private clients = new Map<string, SseClient>();
  private clientSeq = 0;
  private locks = new Map<string, Map<string, LockEntry>>();
  private unlockListeners = new Set<() => void>();
  private heartbeatTimer: NodeJS.Timeout | null = null;

  constructor() {
    this.heartbeatTimer = setInterval(() => {
      for (const client of this.clients.values()) {
        try {
          client.res.write(": keepalive\n\n");
        } catch {
          this.clients.delete(client.id);
        }
      }
      this.pruneAllExpiredLocks();
    }, 20_000);
    this.heartbeatTimer.unref?.();
  }

  addClient(res: ServerResponse, projectId?: string): string {
    const id = `sse_${++this.clientSeq}`;
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.write("retry: 2000\n");
    res.write(`: connected ${id}\n\n`);

    this.clients.set(id, { id, res, projectId });
    res.on("close", () => {
      this.clients.delete(id);
    });
    return id;
  }

  broadcast(event: SseEventType, payload: unknown, targetProjectId?: string): void {
    const frame = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const [id, client] of this.clients.entries()) {
      if (targetProjectId && client.projectId && client.projectId !== targetProjectId) {
        continue;
      }
      try {
        client.res.write(frame);
      } catch {
        this.clients.delete(id);
      }
    }
  }

  acquireLocks(
    projectId: string,
    itemIds: string[],
    ttlMs = 4000,
    holder = "user"
  ): string[] {
    let projLocks = this.locks.get(projectId);
    if (!projLocks) {
      projLocks = new Map();
      this.locks.set(projectId, projLocks);
    }

    const now = Date.now();
    // Prune expired first
    for (const [itemId, entry] of projLocks.entries()) {
      if (entry.expiresAt <= now) {
        projLocks.delete(itemId);
      }
    }

    // Replace locks held by this holder with the new set
    for (const [itemId, entry] of projLocks.entries()) {
      if (entry.holder === holder && !itemIds.includes(itemId)) {
        projLocks.delete(itemId);
      }
    }

    const clampedTtl = Math.max(500, Math.min(ttlMs, 30_000));
    for (const itemId of itemIds) {
      projLocks.set(itemId, { expiresAt: now + clampedTtl, holder });
    }

    const active = Array.from(projLocks.keys());
    this.broadcast("lock_changed", { projectId, lockedItemIds: active }, projectId);
    this.notifyUnlockListeners();
    return active;
  }

  releaseLocks(projectId: string, itemIds?: string[], holder?: string): string[] {
    const projLocks = this.locks.get(projectId);
    if (!projLocks) return [];

    if (!itemIds || itemIds.length === 0) {
      if (holder) {
        for (const [itemId, entry] of projLocks.entries()) {
          if (entry.holder === holder) projLocks.delete(itemId);
        }
      } else {
        projLocks.clear();
      }
    } else {
      for (const itemId of itemIds) {
        const entry = projLocks.get(itemId);
        if (entry && (!holder || entry.holder === holder)) {
          projLocks.delete(itemId);
        }
      }
    }

    const active = Array.from(projLocks.keys());
    this.broadcast("lock_changed", { projectId, lockedItemIds: active }, projectId);
    this.notifyUnlockListeners();
    return active;
  }

  getLockedItems(projectId: string): string[] {
    const projLocks = this.locks.get(projectId);
    if (!projLocks) return [];
    const now = Date.now();
    let changed = false;
    for (const [itemId, entry] of projLocks.entries()) {
      if (entry.expiresAt <= now) {
        projLocks.delete(itemId);
        changed = true;
      }
    }
    const active = Array.from(projLocks.keys());
    if (changed) {
      this.broadcast("lock_changed", { projectId, lockedItemIds: active }, projectId);
    }
    return active;
  }

  async waitForUnlock(
    projectId: string,
    targetItemIds: string[],
    maxWaitMs = 1500
  ): Promise<{ unlocked: boolean; lockedItemIds: string[] }> {
    if (targetItemIds.length === 0) {
      return { unlocked: true, lockedItemIds: [] };
    }

    const checkConflicts = (): string[] => {
      const active = new Set(this.getLockedItems(projectId));
      return targetItemIds.filter((id) => active.has(id));
    };

    const initialConflicts = checkConflicts();
    if (initialConflicts.length === 0) {
      return { unlocked: true, lockedItemIds: [] };
    }

    return new Promise((resolve) => {
      const deadline = Date.now() + maxWaitMs;
      let settled = false;

      const finish = (unlocked: boolean, lockedItemIds: string[]) => {
        if (settled) return;
        settled = true;
        this.unlockListeners.delete(onChange);
        clearInterval(pollTimer);
        resolve({ unlocked, lockedItemIds });
      };

      const onChange = () => {
        const remaining = checkConflicts();
        if (remaining.length === 0) {
          finish(true, []);
        } else if (Date.now() >= deadline) {
          finish(false, remaining);
        }
      };

      this.unlockListeners.add(onChange);
      const pollTimer = setInterval(onChange, 120);
    });
  }

  private pruneAllExpiredLocks(): void {
    const now = Date.now();
    for (const [projectId, projLocks] of this.locks.entries()) {
      let changed = false;
      for (const [itemId, entry] of projLocks.entries()) {
        if (entry.expiresAt <= now) {
          projLocks.delete(itemId);
          changed = true;
        }
      }
      if (changed) {
        const active = Array.from(projLocks.keys());
        this.broadcast("lock_changed", { projectId, lockedItemIds: active }, projectId);
        this.notifyUnlockListeners();
      }
    }
  }

  private notifyUnlockListeners(): void {
    for (const fn of this.unlockListeners) {
      try {
        fn();
      } catch {
        // ignore listener errors
      }
    }
  }
}

export const sseBus = new SseBus();
