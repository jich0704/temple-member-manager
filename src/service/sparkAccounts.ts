import { initializeApp, deleteApp, type FirebaseOptions } from 'firebase/app';
import { createUserWithEmailAndPassword, initializeAuth, inMemoryPersistence, signOut, type Auth } from 'firebase/auth';
import {
  collection, doc, getDocFromServer, getDocsFromServer, query, where, runTransaction, serverTimestamp,
  type Firestore, type DocumentData,
} from 'firebase/firestore';
import type { ManagedTemple } from './firebaseSyncService';

const domain = 'temple-manager.app';
const canonical = (value: string) => value.trim().toLowerCase();
const label = (value: unknown) => typeof value === 'string' ? value.trim() : Number.isFinite(value) ? String(value) : '';
const legacyId = (data: DocumentData, uid: string) => label(data.loginId) || uid;
const validId = (value: string) => /^[a-zA-Z0-9_.-]{3,64}$/.test(value);
const isTemple = (data?: DocumentData) => !!data && !data.templeId && !data.templeDeletedAt;
const conflict = '다른 관리자가 계정 상태를 변경했습니다. 목록을 새로고침해 주세요.';
function reject(message: string): never {
  throw Object.assign(new Error(message), {code: 'failed-precondition'});
}

async function keyFor(login: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical(login)));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

// Only the opaque route is readable before authentication. Never fall back on a failed read.
export async function resolveLogin(db: Firestore, originalEmail: string) {
  const email = canonical(originalEmail);
  if (!email.endsWith('@' + domain)) return originalEmail;
  const key = await keyFor(email.split('@')[0]);
  const route = await getDocFromServer(doc(db, 'loginRoutes', key));
  if (!route.exists()) return originalEmail;
  const alias = route.get('alias');
  if (typeof alias !== 'string' || !/^[a-f0-9]{32}$/.test(alias)) {
    throw new Error('사용할 수 없는 계정입니다.');
  }
  return alias + '@reissue.' + domain;
}

type Issue = { templeId: string; loginId: string; password: string; requestId: string; replaces?: string };
type Integration = {create: (email: string, password: string) => Promise<string>};

// A secondary Auth instance must never replace the master's session or persist a member login.
export function isolatedSignup(options: FirebaseOptions, configure?: (auth: Auth) => void): Integration {
  return {async create(email, password) {
    const app = initializeApp(options, 'issue-' + crypto.randomUUID());
    try {
      const auth = initializeAuth(app, {persistence: inMemoryPersistence});
      configure?.(auth);
      try {
        return (await createUserWithEmailAndPassword(auth, email, password)).user.uid;
      } finally {
        await signOut(auth).catch(() => {});
      }
    } finally {
      await deleteApp(app);
    }
  }};
}

export function sparkAdmin(db: Firestore, auth: Auth, signup: Integration) {
  const temples = collection(db, 'temples');
  async function master() {
    const user = auth.currentUser;
    if (!user || (await user.getIdTokenResult()).claims.masterAdmin !== true) reject('관리자 인증이 필요합니다.');
    return user.uid;
  }

  async function listTemples() {
    await master();
    const snapshot = await getDocsFromServer(temples);
    const result: ManagedTemple[] = [];
    for (const group of snapshot.docs.filter(d => isTemple(d.data()))) {
      const data = group.data();
      let balance: unknown = null;
      let failed = false;
      try {
        const config = (await getDocFromServer(doc(group.ref,'config','solapiV2'))).data();
        balance = config ? config.balance : data.solapiBalance;
      } catch {
        failed = true;
      }
      const item: ManagedTemple = {
        ...(failed ? {solapiReadFailed:true} : {}),
        id: group.id, name: label(data.templeName) || legacyId(data, group.id),
        electronicLabel: data.features?.electronicLabel === true,
        solapiBalance: typeof balance === 'number' ? balance : null, accounts: [], retired: [],
      };
      for (const profile of snapshot.docs) {
        const member = profile.data();
        if (member.kind === 'temple' || (member.templeId || profile.id) !== group.id) continue;
        const loginId = legacyId(member, profile.id);
        if (member.accountDeletedAt) {
          if (member.retired && !member.replacedBy) item.retired!.push({uid: profile.id, loginId,
            unavailable: !validId(label(member.loginId))});
          continue;
        }
        item.accounts.push({uid: profile.id, loginId, isActive: member.isActive === true,
          creationPending: !!member.creationPending, deletionPending: !!member.deletionPending});
      }
      item.accounts.sort((a,b) => a.loginId.localeCompare(b.loginId, 'ko'));
      result.push(item);
    }
    return {temples: result.sort((a,b) => a.name.localeCompare(b.name, 'ko'))};
  }

  async function retire(uid: string) {
    const actor = await master();
    const ref = doc(temples, uid);
    await runTransaction(db, async tx => {
      const old = (await tx.get(ref)).data();
      if (!old || uid === actor || old.kind === 'temple' || old.masterAdmin || old.creationPending ||
          old.deletionPending || old.templeDeletedAt) reject('계정 상태를 먼저 확인해 주세요.');
      if (old.retired) return;
      const loginId = label(old.loginId);
      const retirement = {isActive: false, retired: true, accountDeletedAt: serverTimestamp(), retiredBy: actor};
      if (!validId(loginId)) {
        // A missing legacy ID must never create a login route from a UID or an email label.
        tx.update(ref, retirement);
        return;
      }
      const key = await keyFor(loginId);
      const record = doc(db, 'loginOwners', key);
      const owner = (await tx.get(record)).data();
      if (owner && owner.uid !== uid) reject(conflict);
      tx.update(ref, retirement);
      tx.set(record, {uid, templeId: old.templeId || uid, retired: true});
      tx.set(doc(db, 'loginRoutes', key), {alias: null});
    });
  }

  async function issue(input: Issue) {
    const actor = await master();
    const {templeId, loginId, password, requestId, replaces} = input;
    if (!validId(loginId) || password.length < 6 || !requestId) reject('아이디와 비밀번호를 확인해 주세요.');
    const key = await keyFor(loginId);
    const record = doc(db, 'loginOwners', key);
    const group = doc(temples, templeId);
    const prior = replaces ? doc(temples, replaces) : null;
    function check(owner?: DocumentData) {
      if (owner?.requestId === requestId && owner.actor === actor && owner.templeId === templeId && !owner.retired) return true;
      if (replaces ? !owner?.retired || owner.uid !== replaces || owner.templeId !== templeId : !!owner) {
        reject('이미 등록된 아이디입니다. 사용 종료된 계정은 원래 사찰에서 재발급해 주세요.');
      }
      return false;
    }
    if (check((await getDocFromServer(record)).data())) return;
    if (!isTemple((await getDocFromServer(group)).data())) reject('사찰을 확인해 주세요.');
    if (!prior) {
      // Legacy profiles predate loginOwners. Never shadow an existing login with a new route.
      const requested = canonical(loginId);
      const existing = await getDocsFromServer(temples);
      if (canonical(auth.currentUser?.email || '') === requested + '@' + domain ||
          existing.docs.some(d => d.get('kind') !== 'temple' &&
            canonical(legacyId(d.data(), d.id)) === requested) ||
          (await getDocFromServer(doc(db, 'loginRoutes', key))).exists()) {
        reject('이미 등록된 아이디입니다. 기존 계정을 확인해 주세요.');
      }
    }
    // An interrupted signup may leave Auth without a profile. Never adopt that UID.
    // Only the winning transaction publishes a route. A retry always has a fresh address.
    const alias = crypto.randomUUID().replaceAll('-', '');
    const email = alias + '@reissue.' + domain;
    // Only a fresh Auth creation supplies the UID. Never bind a pre-existing email or UID.
    const uid = await signup.create(email, password).catch(error => {
      if (error.code === 'auth/email-already-in-use') reject('이미 사용 중인 인증 아이디입니다. 계정 상태를 확인해 주세요.');
      throw error;
    });
    if (auth.currentUser?.uid !== actor) reject('관리자 세션이 변경되었습니다.');
    const ref = doc(temples, uid);
    await runTransaction(db, async tx => {
      const owner = (await tx.get(record)).data();
      if (check(owner)) return;
      const temple = (await tx.get(group)).data();
      const old = prior ? (await tx.get(prior)).data() : undefined;
      if (!isTemple(temple) || (await tx.get(ref)).exists()) reject(conflict);
      if (prior) {
        if (!old?.retired || old.isActive !== false || old.replacedBy ||
            (old.templeId || prior.id) !== templeId || canonical(label(old.loginId)) !== canonical(loginId)) reject(conflict);
        if (prior.id !== group.id) tx.update(prior, {replacedBy: uid});
      }
      tx.set(doc(db, 'loginRoutes', key), {alias});
      tx.set(ref, {loginId, templeId, templeName: label(temple!.templeName) || templeId,
        isActive: true, createdAt: serverTimestamp(), ...(replaces ? {replaces} : {reviewSms: true})});
      tx.set(record, {uid, templeId, retired: false, actor, requestId});
      tx.update(group, {membershipVersion: (temple!.membershipVersion ?? 0) + 1,
        ...(prior?.id === group.id ? {replacedBy: uid} : {})});
    });
  }

  async function createTemple(name: string, id: string) {
    await master();
    const ref = doc(temples, 'temple-' + id);
    await runTransaction(db, async tx => {
      const data = (await tx.get(ref)).data();
      if (data) {
        if (!isTemple(data) || data.templeName !== name) reject(conflict);
        return;
      }
      tx.set(ref, {kind: 'temple', templeName: name, features: {electronicLabel: false}, createdAt: serverTimestamp()});
    });
  }
  async function changeTemple(id: string, enabled?: boolean) {
    await master();
    const ref = doc(temples, id);
    await runTransaction(db, async tx => {
      const data = (await tx.get(ref)).data();
      // A retried deletion may already have committed. Never rewrite its timestamp.
      if (enabled === undefined && data?.templeDeletedAt && !data.templeId) return;
      if (!data || !isTemple(data)) reject(conflict);
      if (enabled === undefined) {
        // Issuance also updates this temple's membershipVersion. A concurrent
        // issuance forces a transaction retry and a fresh membership query.
        const members = await getDocsFromServer(query(temples, where('templeId', '==', id)));
        if ((data.kind !== 'temple' && !data.accountDeletedAt) ||
            members.docs.some(d => !d.data().accountDeletedAt)) {
          reject('소속 계정을 먼저 정리해 주세요.');
        }
      }
      tx.update(ref, enabled === undefined ? {templeDeletedAt: serverTimestamp()} : {'features.electronicLabel': enabled});
    });
  }
  return {listTemples, createTemple, createTempleAccount: issue, deleteTempleAccount: retire,
    deleteTemple: (id: string) => changeTemple(id), setTempleElectronicLabel: changeTemple};
}
