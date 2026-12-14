import {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
  type Unsubscribe,
  type User,
} from 'firebase/auth';
import {
  doc,
  getDoc,
  setDoc,
  collection,
  addDoc,
  onSnapshot,
  runTransaction,
} from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import {
  auth,
  configureAuthPersistence,
  db,
  functions,
  isFirebaseConfigured,
  isLocalAuthBypassAllowed,
} from './firebaseConfig';
import type { Settings, SmsHistoryItem } from '../types/member';

export interface TempleAccount {
  uid: string;
  loginId: string;
  templeName: string;
  isActive: boolean;
  isLocalMode?: boolean;
  isMasterAdmin?: boolean;
  templeId?: string;
}

export type ErrorLogCategory = 'MDB_SYNC' | 'SMS_SEND' | 'AUTO_SMS' | 'APP_RUNTIME';

export interface TempleSummaryPatch {
  appVersion?: string;
  lastActiveAt?: string;

  mdbStatus?: {
    state: 'idle' | 'syncing' | 'error';
    filePath?: string;
    lastSyncAt?: string;
    rowCount?: number;
    lastError?: string;
  };
  locationStats?: Record<string, {
    total: number;
    active: number;
    oneMonth: number;
    twoWeeks: number;
    expired: number;
  }>;
}

const DEFAULT_EMAIL_DOMAIN = 'temple-manager.app';
const SESSION_STORAGE_KEY = 'temple_auth_session';

export type TempleAuthState =
  | { status: 'loading' }
  | { status: 'signed-out'; message?: string }
  | { status: 'verification-error'; message: string }
  | { status: 'configuration-error'; message: string }
  | { status: 'authenticated'; account: TempleAccount };

/**
 * 일반 아이디('jogyesa')를 입력해도 Firebase 이메일 로그인에 사용할 수 있도록 변환
 */
export function toFirebaseEmail(loginId: string): string {
  const trimmed = loginId.trim();
  if (trimmed.includes('@')) return trimmed;
  return `${trimmed}@${DEFAULT_EMAIL_DOMAIN}`;
}

export function getSavedSession(): TempleAccount | null {
  // 실제 Firebase 계정의 로그인 상태는 localStorage가 아니라 onAuthStateChanged로만 복원한다.
  // 이 저장값은 Firebase 없이 화면을 확인하는 개발 전용 우회 모드에서만 사용한다.
  if (!isLocalAuthBypassAllowed) {
    try {
      localStorage.removeItem(SESSION_STORAGE_KEY);
    } catch {
      // ignore storage errors
    }
    return null;
  }
  try {
    const raw = localStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const account = JSON.parse(raw) as TempleAccount;
    return account.isLocalMode ? account : null;
  } catch {
    return null;
  }
}

/** ErrorBoundary 등 React 훅 밖에서 현재 실제 Firebase 사용자만 조회할 때 사용한다. */
export function getCurrentAuthenticatedUid(): string | undefined {
  return auth?.currentUser?.uid;
}

export function saveSession(account: TempleAccount | null, remember: boolean = true) {
  try {
    if (!isLocalAuthBypassAllowed || !account || !account.isLocalMode || !remember) {
      localStorage.removeItem(SESSION_STORAGE_KEY);
      return;
    }
    localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(account));
  } catch {
    // ignore storage errors
  }
}

function configurationErrorMessage(): string {
  return 'Firebase 연결 설정이 없습니다. 운영 배포본은 Firebase 환경변수와 사찰 계정이 반드시 필요합니다.';
}

function legacyLabel(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  return Number.isFinite(value) ? String(value) : '';
}

async function getApprovedTempleAccount(user: User): Promise<TempleAccount | null> {
  if (!db) return null;

  const token = await user.getIdTokenResult();
  if (token.claims.masterAdmin === true) {
    return {
      uid: user.uid,
      loginId: user.email?.split('@')[0] || user.uid,
      templeName: user.displayName || '마스터 관리자',
      isActive: true,
      isMasterAdmin: true,
    };
  }

  const templeRef = doc(db, 'temples', user.uid);
  const templeSnap = await getDoc(templeRef);
  if (!templeSnap.exists()) return null;

  const data = templeSnap.data();
  if (data.isActive !== true) return null;

  const templeId = typeof data.templeId === 'string' ? data.templeId : user.uid;
  const temple = templeId === user.uid ? data : (await getDoc(doc(db, 'temples', templeId))).data();
  if (!temple || temple.templeDeletedAt) return null;

  return {
    uid: user.uid,
    templeId,
    loginId: legacyLabel(data.loginId) || user.email?.split('@')[0] || user.uid,
    templeName: legacyLabel(temple.templeName) || legacyLabel(temple.loginId) || templeId,
    isActive: true,
    isLocalMode: false,
  };
}

/**
 * 운영 환경의 유일한 로그인 복원 경로.
 * localStorage 값만으로 대시보드에 진입하지 못하도록 Firebase 세션과 사찰 승인 문서를 함께 확인한다.
 */
export function observeTempleAuthState(
  onChange: (state: TempleAuthState) => void
): Unsubscribe {
  const firebaseAuth = auth;
  const firestoreDb = db;
  if (!isFirebaseConfigured || !firebaseAuth || !firestoreDb) {
    if (isLocalAuthBypassAllowed) {
      const saved = getSavedSession();
      onChange(saved ? { status: 'authenticated', account: saved } : { status: 'signed-out' });
    } else {
      onChange({ status: 'configuration-error', message: configurationErrorMessage() });
    }
    return () => {};
  }

  let disposed = false;
  let generation = 0;
  let profileUnsubscribe: Unsubscribe | null = null;
  const stopProfileObserver = () => {
    profileUnsubscribe?.();
    profileUnsubscribe = null;
  };
  const unsubscribe = onAuthStateChanged(firebaseAuth, async (user) => {
    const current = ++generation;
    const stale = () => disposed || current !== generation || firebaseAuth.currentUser?.uid !== user?.uid;
    stopProfileObserver();
    if (!user) {
      onChange({ status: 'signed-out' });
      return;
    }

    onChange({ status: 'loading' });
    try {
      const account = await getApprovedTempleAccount(user);
      if (stale()) return;
      if (!account) {
        await signOut(firebaseAuth);
        if (!disposed) {
          onChange({ status: 'signed-out', message: '승인되지 않았거나 비활성화된 사찰 계정입니다.' });
        }
        return;
      }

      if (account.isMasterAdmin) {
        onChange({ status: 'authenticated', account });
        return;
      }

      profileUnsubscribe = onSnapshot(doc(firestoreDb, 'temples', account.uid), async (snapshot) => {
        if (stale()) return;
        const profile = snapshot.data();
        if (profile?.isActive === true && !profile.templeDeletedAt &&
            (profile.templeId ?? account.uid) === account.templeId) return;
        onChange({ status: 'loading' });
        await signOut(firebaseAuth);
        if (!disposed) {
          onChange({ status: 'signed-out', message: '계정의 사찰 소속 또는 사용 권한이 변경되었습니다.' });
        }
      }, () => {
        // 네트워크 일시 장애는 이미 열린 로컬 화면을 즉시 로그아웃시키지 않는다.
      });
      onChange({ status: 'authenticated', account });
    } catch {
      if (!stale()) {
        // UID가 남아 있으면 같은 계정으로 다시 로그인해도 인증 상태 변경 이벤트가 오지 않는다.
        // 인증 세션은 유지하되, 승인 문서 확인이 끝날 때까지 저장소를 열지 않는다.
        onChange({ status: 'verification-error', message: '사찰 계정 정보를 확인하지 못했습니다. 네트워크 연결을 확인하고 다시 시도해 주세요.' });
      }
    }
  });

  return () => {
    disposed = true;
    stopProfileObserver();
    unsubscribe();
  };
}

/**
 * 사찰 계정 로그인. Firebase 없는 로그인은 개발 전용 환경변수를 켠 경우에만 가능하다.
 */
export async function loginTempleAccount(
  loginId: string,
  password: string,
  rememberMe: boolean = true
): Promise<{ ok: boolean; account?: TempleAccount; error?: string }> {
  const cleanId = loginId.trim();
  if (!cleanId || !password) {
    return { ok: false, error: '아이디와 비밀번호를 모두 입력해 주세요.' };
  }

  // 1) 개발 서버에서 명시적으로 허용한 경우에만 로컬 화면 점검 모드로 동작
  if (!isFirebaseConfigured || !auth || !db) {
    if (!isLocalAuthBypassAllowed) {
      return { ok: false, error: configurationErrorMessage() };
    }
    const localAccount: TempleAccount = {
      uid: `local-${cleanId}`,
      loginId: cleanId,
      templeName: cleanId,
      isActive: true,
      isLocalMode: true,
    };
    saveSession(localAccount, rememberMe);
    return { ok: true, account: localAccount };
  }

  // 2) Firebase Auth 로그인 및 관리자가 사전에 만든 사찰 승인 문서 확인
  try {
    await configureAuthPersistence(rememberMe);
    const email = toFirebaseEmail(cleanId);
    const cred = await signInWithEmailAndPassword(auth, email, password);
    const nowIso = new Date().toISOString();

    const account = await getApprovedTempleAccount(cred.user);
    if (auth.currentUser?.uid !== cred.user.uid) return { ok: false, error: '로그인 세션이 변경되었습니다.' };
    if (!account) {
      await signOut(auth);
      return { ok: false, error: '승인되지 않았거나 비활성화된 사찰 계정입니다. 관리자에게 문의해 주세요.' };
    }

    // 마스터 계정은 사찰 프로필을 소유하지 않으며 Firestore 규칙상 temples/{uid}를
    // 갱신할 권한도 없다. 일반 사찰의 활동 시각만 기록해야 로그인 성공 결과와
    // 보안 규칙이 충돌하지 않는다.
    if (!account.isMasterAdmin) {
      await setDoc(doc(db, 'temples', account.uid), {
        lastLoginAt: nowIso,
        lastActiveAt: nowIso,
      }, { merge: true });
    }
    return { ok: true, account };
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : '';
    let message = '로그인에 실패했습니다. 아이디와 비밀번호를 확인해 주세요.';
    if (code === 'auth/invalid-credential' || code === 'auth/wrong-password' || code === 'auth/user-not-found') {
      message = '아이디 또는 비밀번호가 일치하지 않습니다.';
    } else if (code === 'auth/too-many-requests') {
      message = '로그인 시도가 너무 많습니다. 잠시 후 다시 시도해 주세요.';
    }
    return { ok: false, error: message };
  }
}

export async function logoutTempleAccount(): Promise<void> {
  saveSession(null, false);
  if (isFirebaseConfigured && auth) {
    try {
      await signOut(auth);
    } catch {
      // ignore
    }
  }
}

export function watchLabelAccess(account: TempleAccount, apply: (enabled: boolean) => void): Unsubscribe {
  let disposed = false;
  let version = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const templeId = account.templeId;
  if (!window.api) return () => {};
  if (account.isLocalMode || !templeId || !db) {
    void window.api.electronicLabelEnabled().then(value => {
      if (!disposed) apply(value);
    }).catch(() => {});
    return () => { disposed = true; };
  }

  let previous: boolean | undefined;
  const update = async (enabled: boolean) => {
    if (disposed) return;
    const current = ++version;
    clearTimeout(retry);
    if (!enabled) apply(false);
    try {
      const token = enabled ? await auth?.currentUser?.getIdToken() : null;
      if (disposed || current !== version) return;
      const verified = await window.api.refreshLabelAccess(token ?? null);
      if (disposed || current !== version) return;
      apply(verified);
      if (verified === enabled) return;
    } catch {
      if (disposed || current !== version) return;
    }
    retry = setTimeout(() => void update(enabled), 10000);
  };
  const unsubscribe = onSnapshot(doc(db, 'temples', templeId), { includeMetadataChanges: true }, snapshot => {
    if (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) return;
    const data = snapshot.data();
    const enabled = !data?.templeDeletedAt && data?.features?.electronicLabel === true;
    if (previous === enabled) return;
    previous = enabled;
    void update(enabled);
  }, () => void update(false));
  return () => {
    disposed = true;
    clearTimeout(retry);
    unsubscribe();
  };
}

export interface ManagedTemple {
  id: string;
  name: string;
  electronicLabel: boolean;
  solapiBalance: number | null;
  accounts: {
    uid: string;
    loginId: string;
    isActive: boolean;
    creationPending?: boolean;
    deletionPending?: boolean;
  }[];
}

async function callAdmin<Input, Output = void>(name: string, data: Input): Promise<Output> {
  if (!functions) throw new Error('Firebase 관리자 기능이 설정되지 않았습니다.');
  const result = await httpsCallable<Input, Output>(functions, name)(data);
  return result.data;
}

export const listTemples = () => callAdmin<undefined, { temples: ManagedTemple[] }>('listTemples', undefined);
export const createTemple = (templeName: string, requestId: string) => callAdmin('createTemple', { templeName, requestId });
export const createTempleAccount = (input: { templeId: string; loginId: string; password: string; requestId: string }) =>
  callAdmin('createTempleAccount', input);
export const deleteTempleAccount = (uid: string) => callAdmin('deleteTempleAccount', { uid });
export const deleteTemple = (templeId: string) => callAdmin('deleteTemple', { templeId });
export const setTempleElectronicLabel = (templeId: string, enabled: boolean) =>
  callAdmin('setTempleElectronicLabel', { templeId, enabled });

export type SolapiSettings = Pick<Settings, 'solapiApiKey' | 'solapiApiSecret' | 'solapiSenderNumber'>;

export function getSolapiSettings(settings?: SolapiSettings) {
  return {
    solapiApiKey: settings?.solapiApiKey || '',
    solapiApiSecret: settings?.solapiApiSecret || '',
    solapiSenderNumber: settings?.solapiSenderNumber || '',
  };
}

export type TempleSolapi = ReturnType<typeof getSolapiSettings> & { balance: number | null };

export function watchTempleSolapi(templeId: string, onChange: (config: TempleSolapi | null) => void) {
  if (!db) return () => {};
  return onSnapshot(doc(db, 'temples', templeId, 'config', 'solapi'), (snapshot) => {
    const data = snapshot.data();
    onChange(data ? { ...getSolapiSettings(data), balance: typeof data.balance === 'number' ? data.balance : null } : null);
  }, () => onChange(null));
}

export async function initializeLegacyTempleSolapi(templeId: string, settings: SolapiSettings) {
  if (!db || !settings.solapiApiKey || !settings.solapiApiSecret) return;
  const ref = doc(db, 'temples', templeId, 'config', 'solapi');
  await runTransaction(db, async (transaction) => {
    if (!(await transaction.get(ref)).exists()) {
      transaction.set(ref, { ...getSolapiSettings(settings), balance: null });
    }
  });
}

export async function saveTempleSolapi(templeId: string, settings: SolapiSettings) {
  if (!db) throw new Error('Firebase 연결 설정이 없습니다.');
  await setDoc(doc(db, 'temples', templeId, 'config', 'solapi'), {
    ...getSolapiSettings(settings),
    balance: null,
  });
}

export async function saveTempleSolapiBalance(templeId: string, settings: SolapiSettings, balance: number | null) {
  if (!db) return;
  const ref = doc(db, 'temples', templeId, 'config', 'solapi');
  await runTransaction(db, async (transaction) => {
    const current = (await transaction.get(ref)).data();
    if (current && current.solapiApiKey === settings.solapiApiKey
      && current.solapiApiSecret === settings.solapiApiSecret
      && current.solapiSenderNumber === settings.solapiSenderNumber && current.balance !== balance) {
      transaction.update(ref, { balance });
    }
  });
}

/**
 * 1. 사찰 실시간 요약 상태 동기화 (temples/{uid})
 * - 48만 건 원본 대신 요약 통계(locationStats), MDB 동기화 상태만 가볍게 업데이트
 */
export async function syncTempleSummary(uid: string, patch: TempleSummaryPatch): Promise<void> {
  if (!isFirebaseConfigured || !db || !uid || uid.startsWith('local-')) return;
  try {
    const templeRef = doc(db, 'temples', uid);
    await setDoc(
      templeRef,
      {
        ...patch,
        lastActiveAt: new Date().toISOString(),
      },
      { merge: true }
    );
  } catch (error) {
    console.warn('[Firebase] 사찰 요약 상태 업데이트 실패:', error);
  }
}

/**
 * 2. 사찰 환경설정 불러오기 / 저장하기 (temples/{uid}/config/settings)
 */
export async function loadCloudSettings(uid: string): Promise<{
  settings?: Partial<Settings>;
  autoSmsConfig?: unknown;
  mdbConfig?: unknown;
} | null> {
  if (!isFirebaseConfigured || !db || !uid || uid.startsWith('local-')) return null;
  try {
    const settingsRef = doc(db, 'temples', uid, 'config', 'settings');
    const snap = await getDoc(settingsRef);
    if (!snap.exists()) return null;
    return snap.data();
  } catch (error) {
    console.warn('[Firebase] 클라우드 설정 로드 실패:', error);
    return null;
  }
}

export async function saveCloudSettings(
  uid: string,
  payload: {
    settings?: Partial<Settings>;
    autoSmsConfig?: unknown;
    mdbConfig?: unknown;
  }
): Promise<void> {
  if (!isFirebaseConfigured || !db || !uid || uid.startsWith('local-')) return;
  try {
    const settingsRef = doc(db, 'temples', uid, 'config', 'settings');
    await setDoc(
      settingsRef,
      {
        ...payload,
        updatedAt: new Date().toISOString(),
      },
      { merge: true }
    );
  } catch (error) {
    console.warn('[Firebase] 클라우드 설정 저장 실패:', error);
  }
}

/**
 * 3. 문자 발송 이력 클라우드 기록 (temples/{uid}/sms_history/{id})
 */
export async function syncSmsHistoryToCloud(uid: string, item: SmsHistoryItem): Promise<void> {
  if (!isFirebaseConfigured || !db || !uid || uid.startsWith('local-')) return;
  try {
    const historyRef = doc(db, 'temples', uid, 'sms_history', String(item.id));
    await setDoc(historyRef, {
      ...item,
      syncedAt: new Date().toISOString(),
    });
  } catch (error) {
    console.warn('[Firebase] 문자 발송 이력 동기화 실패:', error);
  }
}

/**
 * 4. 통합 오류 이력 기록 (temples/{uid}/error_logs/{autoId})
 * - MDB 동기화 오류, 문자 발송 실패, 자동 발송 오류, 런타임 에러 등을 중앙 기록
 */
export async function logTempleError(
  uid: string | undefined,
  category: ErrorLogCategory,
  message: string,
  detail?: Record<string, unknown> | string
): Promise<void> {
  if (!isFirebaseConfigured || !db || !uid || uid.startsWith('local-')) return;
  try {
    const errorColRef = collection(db, 'temples', uid, 'error_logs');
    await addDoc(errorColRef, {
      category,
      message,
      detail: detail ?? null,
      createdAt: new Date().toISOString(),
    });
  } catch (error) {
    console.warn('[Firebase] 오류 이력 기록 실패:', error);
  }
}
