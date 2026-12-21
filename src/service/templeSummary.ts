import type { MdbSyncStatus } from '../types';
import type { TempleSummaryPatch } from './firebaseSyncService';

const interval = 30 * 60_000;
const batchDelay = 1500;

// Firestore maps can return keys in a different order from the local query.
function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  return Object.keys(a).length === Object.keys(b).length &&
    Object.entries(a).every(([key, value]) =>
      Object.hasOwn(b, key) && equal(value, (b as Record<string, unknown>)[key]));
}

function changes(current: TempleSummaryPatch, saved: TempleSummaryPatch) {
  const patch: TempleSummaryPatch = {};
  if (current.appVersion && current.appVersion !== saved.appVersion) patch.appVersion = current.appVersion;
  if (current.locationStats && !equal(current.locationStats, saved.locationStats)) patch.locationStats = current.locationStats;
  const status = current.mdbStatus;
  if (status && (Object.keys(status) as (keyof typeof status)[]).some(key => status[key] !== saved.mdbStatus?.[key])) {
    patch.mdbStatus = status;
  }
  return patch;
}

// One instance per authenticated dashboard. No cloud timer runs when nothing changed.
export function createTempleSummary(
  initial: TempleSummaryPatch | undefined,
  save: (patch: TempleSummaryPatch) => Promise<void>,
  report: (message: string) => void,
) {
  const saved = {...initial};
  const current: TempleSummaryPatch = {};
  const recentErrors = new Map<string, number>();
  const pendingErrors = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let online = false, disposed = false;
  let inFlight: Promise<void> | undefined;
  let closing: Promise<void> | undefined;
  let nextWrite = 0;
  let retryDelay = 60_000;

  function sendErrors() {
    if (!online || disposed) return;
    const now = Date.now();
    for (const [message, until] of recentErrors) if (until <= now) recentErrors.delete(message);
    for (const message of pendingErrors) {
      if (!recentErrors.has(message)) {
        recentErrors.set(message, now + interval);
        report(message);
      }
    }
    pendingErrors.clear();
  }

  function schedule() {
    if (disposed || !online || inFlight || closing || timer !== undefined) return;
    if (!Object.keys(changes(current, saved)).length) return;
    timer = setTimeout(flush, Math.max(batchDelay, nextWrite - Date.now()));
  }

  function cancelTimer() {
    clearTimeout(timer);
    timer = undefined;
  }

  function flush() {
    cancelTimer();
    if (disposed || !online || inFlight) return inFlight;
    const patch = changes(current, saved);
    if (!Object.keys(patch).length) return;
    inFlight = write(patch);
    return inFlight;
  }

  async function write(patch: TempleSummaryPatch) {
    const started = Date.now();
    try {
      await save(patch);
      Object.assign(saved, patch);
      retryDelay = 60_000;
      // An offline Firestore write can resolve much later, after other local changes.
      nextWrite = started + interval;
    } catch {
      // Keep the newest values, including updates received during a failed write.
      nextWrite = Date.now() + retryDelay;
      retryDelay = Math.min(interval, retryDelay * 2);
    } finally {
      inFlight = undefined;
      schedule();
    }
  }

  function finish() {
    if (closing) return closing;
    cancelTimer();
    // Never let a pending SDK request hold up sign-out indefinitely.
    closing = (async () => {
      if (disposed || !online) return;
      let limit: ReturnType<typeof setTimeout> | undefined;
      let expired = false;
      const deadline = new Promise<void>(resolve => {
        limit = setTimeout(() => { expired = true; resolve(); }, 1500);
      });
      try {
        if (inFlight) await Promise.race([inFlight, deadline]);
        if (!expired && !disposed && online) await Promise.race([flush(), deadline]);
      } finally {
        clearTimeout(limit);
      }
    })();
    return closing;
  }

  return {
    finish,
    setOnline(value: boolean) {
      online = value;
      if (!value) {
        cancelTimer();
      } else {
        sendErrors();
        schedule();
      }
    },
    version(value: string) {
      current.appVersion = value;
      schedule();
    },
    stats(value: NonNullable<TempleSummaryPatch['locationStats']>) {
      // During a restore the dashboard temporarily clears its cards.
      if (!Object.keys(value).length) return;
      current.locationStats = value;
      schedule();
    },
    status(value: MdbSyncStatus) {
      if (disposed || value.state === 'syncing') return;
      const message = value.state === 'error' ? value.error || value.message || '' : '';
      current.mdbStatus = {
        state: value.state, lastSyncAt: value.syncedAt ?? '', rowCount: value.rowCount ?? 0, lastError: message,
      };
      if (message) {
        pendingErrors.add(message);
        sendErrors();
      }
      schedule();
    },
    dispose() {
      disposed = true;
      clearTimeout(timer);
      pendingErrors.clear();
    },
  };
}
