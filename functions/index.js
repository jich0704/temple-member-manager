const { createHash, randomUUID } = require('node:crypto');
const { initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { FieldValue, getFirestore } = require('firebase-admin/firestore');
const { HttpsError, onCall } = require('firebase-functions/v2/https');
const { logger } = require('firebase-functions');

initializeApp();

const EMAIL_DOMAIN = 'temple-manager.app';
const LOGIN_ID_PATTERN = /^[A-Za-z0-9._-]{3,64}$/;
const MIN_PASSWORD_LENGTH = 6;

function requireText(value, label, maxLength = 100) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length > maxLength) {
    throw new HttpsError('invalid-argument', `${label}을(를) 확인해 주세요.`);
  }
  return text;
}

function requireId(value) {
  const id = requireText(value, '대상 ID', 128);
  if (id.includes('/') || id === '.' || id === '..') {
    throw new HttpsError('invalid-argument', '대상 ID가 올바르지 않습니다.');
  }
  return id;
}

function adminCall(handler) {
  return onCall({ region: 'asia-northeast3' }, async (request) => {
    if (request.auth?.token?.masterAdmin !== true) {
      throw new HttpsError('permission-denied', '마스터 관리자 권한이 필요합니다.');
    }
    return handler(request.data, getFirestore().collection('temples'), request.auth.uid);
  });
}

function isTemple(data) {
  // 기존 UID 문서는 사찰 데이터의 저장 경로이기도 하다.
  return !!data && !data.templeId && !data.templeDeletedAt;
}

// 구형 문서는 수정하지 않고 표시할 때만 값을 보완한다.
function label(value) {
  if (typeof value === 'string') return value.trim();
  return Number.isFinite(value) ? String(value) : '';
}

function templeLabel(data, id) {
  return label(data.templeName) || label(data.loginId) || id;
}

// 같은 관리자가 재전송한 한 작업만 재사용한다. 사찰명은 고유 키가 아니다.
function operationId(kind, actor, requestId = randomUUID()) {
  if (typeof requestId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)) {
    throw new HttpsError('invalid-argument', '등록 요청 번호가 올바르지 않습니다.');
  }
  const key = JSON.stringify([kind, actor, requestId.toLowerCase()]);
  return kind + '-' + createHash('sha256').update(key).digest('hex').slice(0, 32);
}

exports.createTemple = adminCall(async (data, temples, actor) => {
  const templeName = requireText(data?.templeName, '사찰명');
  const ref = temples.doc(operationId('temple', actor, data.requestId));
  await temples.firestore.runTransaction(async (tx) => {
    const current = (await tx.get(ref)).data();
    if (!current) {
      tx.create(ref, { templeName, kind: 'temple', features: { electronicLabel: false }, createdAt: FieldValue.serverTimestamp() });
    } else if (current.kind !== 'temple' || current.templeName !== templeName) {
      throw new HttpsError('already-exists', '다른 사찰 등록에 사용된 요청 번호입니다.');
    } else if (current.templeDeletedAt) {
      throw new HttpsError('failed-precondition', '이미 삭제된 사찰입니다. 목록을 새로고침해 주세요.');
    }
  });
});

async function findUser(auth, uid) {
  try {
    return await auth.getUser(uid);
  } catch (error) {
    if (error?.code === 'auth/user-not-found') return null;
    throw error;
  }
}

function matchesAccount(user, uid, email) {
  return user?.uid === uid && user.email?.toLowerCase() === email.toLowerCase()
    && user.customClaims?.masterAdmin !== true;
}

// 인증 계정 생성에 앞서 비활성 프로필을 예약한다. 동시 삭제·재시도는 처리 중인
// 예약을 가져갈 수 없고 함수가 강제 종료돼도 잠금이 계속 남지 않는다.
async function reserveAccount(templeRef, ref, loginId, user) {
  return ref.firestore.runTransaction(async (tx) => {
    const temple = (await tx.get(templeRef)).data();
    if (!isTemple(temple)) throw new HttpsError('not-found', '사찰을 찾을 수 없습니다.');
    const current = (await tx.get(ref)).data();
    const templeName = templeLabel(temple, templeRef.id);
    const until = Date.now() + 90_000;
    if (!current) {
      if (user) throw new HttpsError('already-exists', '다른 계정에 사용된 요청 번호입니다.');
      tx.create(ref, {
        templeId: templeRef.id, templeName, loginId, isActive: false,
        creationPending: true, creationUntil: until, createdAt: FieldValue.serverTimestamp(),
      });
    } else {
      if (current.templeId !== templeRef.id || current.loginId !== loginId) {
        throw new HttpsError('already-exists', '다른 계정 등록에 사용된 요청 번호입니다.');
      }
      if (current.accountDeletedAt || current.deletionPending || (!current.isActive && !current.creationPending)) {
        throw new HttpsError('failed-precondition', '삭제 또는 비활성 처리된 계정입니다.');
      }
      if (current.isActive === true) return null;
      if (current.creationUntil > Date.now()) {
        throw new HttpsError('aborted', '계정 등록 중입니다. 잠시 후 목록을 새로고침해 주세요.');
      }
      tx.update(ref, { creationUntil: until });
    }
    return { until, templeName };
  });
}

async function activateAccount(templeRef, ref, until) {
  await ref.firestore.runTransaction(async (tx) => {
    const temple = (await tx.get(templeRef)).data();
    const profile = (await tx.get(ref)).data();
    if (!isTemple(temple) || !profile?.creationPending || profile.creationUntil !== until
      || profile.deletionPending || profile.accountDeletedAt || profile.templeId !== templeRef.id) {
      throw new HttpsError('failed-precondition', '계정 등록 상태가 변경됐습니다. 목록을 새로고침해 주세요.');
    }
    const solapiRef = templeRef.collection('config').doc('solapi');
    if (temple.kind !== 'temple' && !(await tx.get(solapiRef)).exists) {
      const legacyRef = templeRef.collection('config').doc('settings');
      const legacy = (await tx.get(legacyRef)).data()?.settings;
      if (legacy?.solapiApiKey && legacy.solapiApiSecret) {
        tx.set(solapiRef, {
          solapiApiKey: legacy.solapiApiKey,
          solapiApiSecret: legacy.solapiApiSecret,
          solapiSenderNumber: legacy.solapiSenderNumber || '',
          balance: temple.solapiBalance ?? null,
        });
      }
    }
    tx.update(ref, {
      isActive: true, creationPending: false, creationUntil: 0,
      templeName: templeLabel(temple, templeRef.id),
    });
    tx.update(templeRef, { updatedAt: FieldValue.serverTimestamp() });
  });
}

exports.createTempleAccount = adminCall(async (data, temples, actor) => {
  const templeRef = temples.doc(requireId(data?.templeId));
  const loginId = requireText(data?.loginId, '아이디', 64);
  if (!LOGIN_ID_PATTERN.test(loginId)) {
    throw new HttpsError('invalid-argument', '아이디는 영문, 숫자, 점, 밑줄, 하이픈으로 3~64자여야 합니다.');
  }
  const password = typeof data?.password === 'string' ? data.password : '';
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new HttpsError('invalid-argument', `초기 비밀번호는 ${MIN_PASSWORD_LENGTH}자 이상이어야 합니다.`);
  }

  const auth = getAuth();
  const ref = temples.doc(operationId('member', actor, data.requestId));
  const email = `${loginId}@${EMAIL_DOMAIN}`;
  let user = await findUser(auth, ref.id);
  const reservation = await reserveAccount(templeRef, ref, loginId, user);
  if (!reservation) {
    if (matchesAccount(user || await findUser(auth, ref.id), ref.id, email)) return;
    throw new HttpsError('failed-precondition', '인증 계정과 등록 정보가 다릅니다. 관리자 확인이 필요합니다.');
  }

  let rejected = false;
  try {
    if (!user) {
      try {
        user = await auth.createUser({
          uid: ref.id, email, password, displayName: reservation.templeName, emailVerified: true,
        });
      } catch (error) {
        // 생성 응답이 유실되면 방금 예약한 UID로만 확인한다. 이메일로 기존 계정을 연결하지 않는다.
        user = await findUser(auth, ref.id);
        if (!user) {
          if (error?.code === 'auth/email-already-exists') {
            rejected = true;
            throw new HttpsError('already-exists', '이미 사용 중인 아이디입니다.');
          }
          if (['auth/invalid-email', 'auth/invalid-password'].includes(error?.code)) {
            rejected = true;
            throw new HttpsError('invalid-argument', '아이디와 초기 비밀번호를 확인해 주세요.');
          }
          throw error;
        }
      }
    }
    if (!matchesAccount(user, ref.id, email) || user.disabled) {
      throw new HttpsError('failed-precondition', '인증 정보를 확인할 수 없어 등록을 중지했습니다.');
    }
    await activateAccount(templeRef, ref, reservation.until);
  } catch (error) {
    // 저장 성공 후 응답만 누락될 수 있으므로 인증 계정은 자동 삭제하지 않는다.
    const state = await ref.get().catch(() => null);
    const profile = state?.data();
    if (profile?.isActive === true && !profile.accountDeletedAt && !profile.deletionPending
      && profile.templeId === templeRef.id && profile.loginId === loginId && matchesAccount(user, ref.id, email)) return;
    if (profile?.creationPending && profile.creationUntil === reservation.until) {
      try {
        await ref.firestore.runTransaction(async (tx) => {
          const pending = (await tx.get(ref)).data();
          if (!pending?.creationPending || pending.creationUntil !== reservation.until ||
            pending.isActive || pending.deletionPending || pending.accountDeletedAt) return;
          // 인증 서비스가 확정적으로 거부한 미사용 예약만 해제한다.
          if (rejected) tx.delete(ref);
          else tx.update(ref, { creationUntil: 0 });
        });
      } catch (cleanupError) {
        logger.error('Pending account requires review.', { uid: ref.id, code: cleanupError?.code });
        throw new HttpsError('unavailable', '등록 상태 확인이 지연되고 있습니다. 잠시 후 목록을 새로고침해 주세요.');
      }
    }
    if (error instanceof HttpsError) throw error;
    throw new HttpsError('unavailable', '계정 등록을 확인하지 못했습니다. 같은 요청을 다시 시도하거나 목록을 새로고침해 주세요.');
  }
});

exports.listTemples = adminCall(async (_, temples) => {
  const snapshot = await temples.get();
  const accountsByTemple = new Map();
  for (const doc of snapshot.docs) {
    const data = doc.data();
    if (data.kind === 'temple' || data.accountDeletedAt) continue;
    const templeId = data.templeId || doc.id;
    const accounts = accountsByTemple.get(templeId) || [];
    accounts.push({
      uid: doc.id,
      loginId: label(data.loginId) || doc.id,
      isActive: data.isActive === true,
      creationPending: data.creationPending === true && !data.deletionPending,
      deletionPending: data.deletionPending === true,
    });
    accountsByTemple.set(templeId, accounts);
  }

  const groups = snapshot.docs.filter((doc) => isTemple(doc.data()));
  const configs = groups.length
    ? await temples.firestore.getAll(...groups.map((doc) => doc.ref.collection('config').doc('solapi')))
    : [];
  const configsByTemple = new Map(configs.map((config) => [config.ref.parent.parent.id, config.data()]));
  return {
    temples: groups.map((doc) => {
      const data = doc.data();
      const config = configsByTemple.get(doc.id);
      const balance = config ? config.balance : data.solapiBalance;
      return {
        id: doc.id,
        name: templeLabel(data, doc.id),
        electronicLabel: data.features?.electronicLabel === true,
        solapiBalance: typeof balance === 'number' ? balance : null,
        accounts: (accountsByTemple.get(doc.id) || []).sort((a, b) => a.loginId.localeCompare(b.loginId)),
      };
    }).sort((a, b) => a.name.localeCompare(b.name, 'ko')),
  };
});

exports.setTempleElectronicLabel = adminCall(async (data, temples) => {
  const ref = temples.doc(requireId(data?.templeId));
  if (typeof data.enabled !== 'boolean') throw new HttpsError('invalid-argument', '사용 여부를 확인해 주세요.');
  await temples.firestore.runTransaction(async (tx) => {
    const temple = (await tx.get(ref)).data();
    if (!isTemple(temple)) throw new HttpsError('not-found', '사찰을 찾을 수 없습니다.');
    tx.update(ref, { features: { ...temple.features, electronicLabel: data.enabled } });
  });
});

exports.deleteTempleAccount = adminCall(async (data, temples) => {
  const uid = requireId(data?.uid);
  const ref = temples.doc(uid);
  const auth = getAuth();
  const user = await findUser(auth, uid);
  if (user?.customClaims?.masterAdmin === true) {
    throw new HttpsError('failed-precondition', '마스터 관리자 계정은 삭제할 수 없습니다.');
  }

  // Auth 삭제가 실패해도 기존 토큰의 운영 데이터 접근은 차단하고 재시도를 허용한다.
  const exists = await temples.firestore.runTransaction(async (transaction) => {
    const profile = (await transaction.get(ref)).data();
    if (!profile || profile.kind === 'temple' || profile.accountDeletedAt) return false;
    if (profile.creationPending) {
      if (profile.creationUntil > Date.now()) {
        throw new HttpsError('aborted', '계정 등록 중입니다. 잠시 후 다시 시도해 주세요.');
      }
      if (user && !matchesAccount(user, uid, `${profile.loginId}@${EMAIL_DOMAIN}`)) {
        throw new HttpsError('failed-precondition', '등록 정보가 다른 인증 계정은 삭제할 수 없습니다.');
      }
    }
    transaction.update(ref, { isActive: false, deletionPending: true });
    return true;
  });
  if (!exists) return;
  await auth.deleteUser(uid).catch((error) => {
    if (error?.code !== 'auth/user-not-found') throw error;
  });
  await ref.update({ accountDeletedAt: FieldValue.serverTimestamp(), deletionPending: false, creationPending: false });
});

exports.deleteTemple = adminCall(async (data, temples) => {
  const id = requireId(data?.templeId);
  const ref = temples.doc(id);
  await temples.firestore.runTransaction(async (transaction) => {
    const temple = (await transaction.get(ref)).data();
    if (!isTemple(temple)) return;
    const members = await transaction.get(temples.where('templeId', '==', id));
    if ((temple.kind !== 'temple' && !temple.accountDeletedAt)
      || members.docs.some((doc) => !doc.data().accountDeletedAt)) {
      throw new HttpsError('failed-precondition', '소속 계정을 모두 삭제한 뒤 사찰을 삭제해 주세요.');
    }
    transaction.update(ref, { templeDeletedAt: FieldValue.serverTimestamp() });
  });
});

// 기존 배포의 엔드포인트를 새 권한 모델에서 닫는다.
for (const name of ['listTempleAccounts', 'setTempleAccountActive', 'updateTempleAccount']) {
  exports[name] = adminCall(() => {
    throw new HttpsError('failed-precondition', '최신 앱에서 사찰 계정 관리를 열어 주세요.');
  });
}
