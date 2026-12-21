import { doc, onSnapshot, runTransaction, serverTimestamp, type Firestore } from 'firebase/firestore';

export const checkWindow = 10_000;
const checkRef = (db: Firestore, templeId: string) => doc(db, 'temples', templeId, 'config', 'pcCheck');

export function requestPcCheck(db: Firestore, templeId: string, cancelled: () => boolean) {
  const ref = checkRef(db, templeId);
  const id = crypto.randomUUID().replaceAll('-', '');
  // Transactions fail offline instead of queueing a request for a later reconnect.
  return runTransaction(db, async tx => {
    const previous = (await tx.get(ref)).data();
    if (cancelled()) throw new Error('접속 확인이 취소되었습니다.');
    const age = Date.now() - previous?.at?.toMillis();
    // 서버 시각보다 PC가 조금 느려도 10초 이내의 요청을 덮어쓰지 않는다.
    if (previous && age > -checkWindow && age < checkWindow) {
      return {id: previous.id as string, remaining: checkWindow - Math.max(0, age)};
    }
    tx.set(ref, {id, at: serverTimestamp()});
    return {id, remaining: checkWindow};
  });
}

export function watchPcChecks(db: Firestore, templeId: string, reply: (id: string) => Promise<boolean>) {
  type Check = { id: string; expires: number; attempts: number; busy: boolean; sent: boolean };
  let current: Check | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;

  // Retry only a live, server-confirmed request. Never poll while idle.
  const respond = async () => {
    const check = current;
    if (!check || check.sent || check.busy || check.attempts >= 4 || Date.now() >= check.expires) return;
    clearTimeout(retry);
    check.busy = true;
    check.attempts++;
    try { check.sent = await reply(check.id); }
    catch { /* Session changes and transient IPC failures are local to this check. */ }
    finally { check.busy = false; }
    if (current !== check || check.sent || check.attempts >= 4) return;
    const delay = 1000 * check.attempts;
    if (Date.now() + delay < check.expires) retry = setTimeout(respond, delay);
  };
  const reset = () => {
    current = undefined;
    clearTimeout(retry);
  };
  const stop = onSnapshot(checkRef(db, templeId), {includeMetadataChanges:true}, snap => {
    if (snap.metadata.fromCache || snap.metadata.hasPendingWrites) return;
    const data = snap.data();
    const at = data?.at?.toMillis();
    if (!data || typeof data.id !== 'string' || !Number.isFinite(at)) return reset();
    if (current?.id !== data.id) {
      reset();
      const age = Date.now() - at;
      if (age >= checkWindow || age < -checkWindow) return;
      current = {id:data.id, expires:at+checkWindow, attempts:0, busy:false, sent:false};
    }
    void respond();
  }, reset);
  globalThis.addEventListener?.('online', respond);
  return () => {
    reset();
    stop();
    globalThis.removeEventListener?.('online', respond);
  };
}
