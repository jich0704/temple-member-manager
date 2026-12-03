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
    return handler(request.data, getFirestore().collection('temples'));
  });
}

function isTemple(data) {
  // 기존 UID 문서는 사찰 데이터의 저장 경로이기도 하다.
  return !!data && !data.templeId && !data.templeDeletedAt;
}

exports.createTemple = adminCall(async (data, temples) => {
  const templeName = requireText(data?.templeName, '사찰명');
  await temples.add({ templeName, kind: 'temple', createdAt: FieldValue.serverTimestamp() });
});

exports.createTempleAccount = adminCall(async (data, temples) => {
  const templeRef = temples.doc(requireId(data?.templeId));
  const loginId = requireText(data?.loginId, '아이디', 64);
  if (!LOGIN_ID_PATTERN.test(loginId)) {
    throw new HttpsError('invalid-argument', '아이디는 영문, 숫자, 점, 밑줄, 하이픈으로 3~64자여야 합니다.');
  }
  const password = typeof data?.password === 'string' ? data.password : '';
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new HttpsError('invalid-argument', `초기 비밀번호는 ${MIN_PASSWORD_LENGTH}자 이상이어야 합니다.`);
  }

  const temple = (await templeRef.get()).data();
  if (!isTemple(temple)) throw new HttpsError('not-found', '사찰을 찾을 수 없습니다.');

  const auth = getAuth();
  let user;
  try {
    user = await auth.createUser({
      email: `${loginId}@${EMAIL_DOMAIN}`,
      password,
      displayName: temple.templeName,
      emailVerified: true,
    });
  } catch (error) {
    if (error?.code === 'auth/email-already-exists') {
      throw new HttpsError('already-exists', '이미 사용 중인 아이디입니다.');
    }
    throw error;
  }

  try {
    await temples.firestore.runTransaction(async (transaction) => {
      const currentTemple = (await transaction.get(templeRef)).data();
      if (!isTemple(currentTemple)) throw new HttpsError('not-found', '사찰을 찾을 수 없습니다.');
      const solapiRef = templeRef.collection('config').doc('solapi');
      if (currentTemple.kind !== 'temple' && !(await transaction.get(solapiRef)).exists) {
        const legacyRef = templeRef.collection('config').doc('settings');
        const legacy = (await transaction.get(legacyRef)).data()?.settings;
        if (legacy?.solapiApiKey && legacy.solapiApiSecret) {
          transaction.set(solapiRef, {
            solapiApiKey: legacy.solapiApiKey,
            solapiApiSecret: legacy.solapiApiSecret,
            solapiSenderNumber: legacy.solapiSenderNumber || '',
            balance: currentTemple.solapiBalance ?? null,
          });
        }
      }
      transaction.create(temples.doc(user.uid), {
        loginId,
        templeId: templeRef.id,
        templeName: currentTemple.templeName,
        isActive: true,
        createdAt: FieldValue.serverTimestamp(),
      });
      transaction.update(templeRef, { updatedAt: FieldValue.serverTimestamp() });
    });
  } catch (error) {
    await auth.deleteUser(user.uid).catch((cleanupError) => {
      logger.error('Temple account rollback failed.', { uid: user.uid, error: cleanupError });
    });
    throw error;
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
    accounts.push({ uid: doc.id, loginId: data.loginId || doc.id, isActive: data.isActive === true });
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
        name: data.templeName || data.loginId || doc.id,
        solapiBalance: typeof balance === 'number' ? balance : null,
        accounts: (accountsByTemple.get(doc.id) || []).sort((a, b) => a.loginId.localeCompare(b.loginId)),
      };
    }).sort((a, b) => a.name.localeCompare(b.name, 'ko')),
  };
});

exports.deleteTempleAccount = adminCall(async (data, temples) => {
  const uid = requireId(data?.uid);
  const ref = temples.doc(uid);
  const auth = getAuth();
  const user = await auth.getUser(uid).catch((error) => {
    if (error?.code !== 'auth/user-not-found') throw error;
    return null;
  });
  if (user?.customClaims?.masterAdmin === true) {
    throw new HttpsError('failed-precondition', '마스터 관리자 계정은 삭제할 수 없습니다.');
  }

  // Auth 삭제가 실패해도 기존 토큰의 운영 데이터 접근은 차단하고 재시도를 허용한다.
  const exists = await temples.firestore.runTransaction(async (transaction) => {
    const profile = (await transaction.get(ref)).data();
    if (!profile || profile.kind === 'temple' || profile.accountDeletedAt) return false;
    transaction.update(ref, { isActive: false });
    return true;
  });
  if (!exists) return;
  await auth.deleteUser(uid).catch((error) => {
    if (error?.code !== 'auth/user-not-found') throw error;
  });
  await ref.update({ accountDeletedAt: FieldValue.serverTimestamp() });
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
