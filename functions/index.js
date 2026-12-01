const { initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { FieldValue, getFirestore } = require('firebase-admin/firestore');
const { HttpsError, onCall } = require('firebase-functions/v2/https');
const { logger } = require('firebase-functions');

initializeApp();

const EMAIL_DOMAIN = 'temple-manager.app';
const LOGIN_ID_PATTERN = /^[A-Za-z0-9._-]{3,64}$/;
const MIN_PASSWORD_LENGTH = 10;

function requireText(value, label, maxLength = 100) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length > maxLength) {
    throw new HttpsError('invalid-argument', `${label}을(를) 확인해 주세요.`);
  }
  return text;
}

exports.createTempleAccount = onCall({ region: 'asia-northeast3' }, async (request) => {
  if (request.auth?.token?.masterAdmin !== true) {
    throw new HttpsError('permission-denied', '마스터 관리자만 사찰 계정을 만들 수 있습니다.');
  }

  const loginId = requireText(request.data?.loginId, '사찰 아이디', 64);
  if (!LOGIN_ID_PATTERN.test(loginId)) {
    throw new HttpsError('invalid-argument', '사찰 아이디는 영문, 숫자, 점, 밑줄, 하이픈으로 3~64자여야 합니다.');
  }
  const templeName = requireText(request.data?.templeName, '사찰명', 100);
  const password = typeof request.data?.password === 'string' ? request.data.password : '';
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new HttpsError('invalid-argument', `초기 비밀번호는 ${MIN_PASSWORD_LENGTH}자 이상이어야 합니다.`);
  }

  const auth = getAuth();
  const db = getFirestore();
  const email = `${loginId}@${EMAIL_DOMAIN}`;
  let user;
  try {
    user = await auth.createUser({
      email,
      password,
      displayName: templeName,
      emailVerified: true,
      disabled: false,
    });
  } catch (error) {
    if (error?.code === 'auth/email-already-exists') {
      throw new HttpsError('already-exists', '이미 사용 중인 사찰 아이디입니다.');
    }
    logger.error('Temple account creation failed.', error);
    throw new HttpsError('internal', '사찰 인증 계정을 만들지 못했습니다.');
  }

  try {
    await db.collection('temples').doc(user.uid).set({
      loginId,
      templeName,
      isActive: true,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
      createdBy: request.auth.uid,
    });
  } catch (error) {
    // Auth만 남은 고아 계정은 즉시 되돌린다.
    await auth.deleteUser(user.uid).catch(() => {});
    logger.error('Temple profile creation failed.', error);
    throw new HttpsError('internal', '사찰 승인 정보를 저장하지 못했습니다.');
  }

  logger.info('Temple account created by master administrator.', { createdUid: user.uid, creatorUid: request.auth.uid });
  return { uid: user.uid, loginId, templeName, email };
});

function toIsoStringOrNull(value) {
  if (!value) return null;
  if (typeof value === 'string') return value;
  if (typeof value.toDate === 'function') return value.toDate().toISOString();
  return null;
}

exports.listTempleAccounts = onCall({ region: 'asia-northeast3' }, async (request) => {
  if (request.auth?.token?.masterAdmin !== true) {
    throw new HttpsError('permission-denied', '마스터 관리자만 사찰 계정 목록을 조회할 수 있습니다.');
  }

  const db = getFirestore();
  const snapshot = await db.collection('temples').get();
  const accounts = snapshot.docs.map((docSnap) => {
    const data = docSnap.data() || {};
    return {
      uid: docSnap.id,
      loginId: typeof data.loginId === 'string' ? data.loginId : '',
      templeName: typeof data.templeName === 'string' ? data.templeName : '',
      isActive: data.isActive === true,
      createdAt: toIsoStringOrNull(data.createdAt),
      lastLoginAt: toIsoStringOrNull(data.lastLoginAt),
      appVersion: typeof data.appVersion === 'string' ? data.appVersion : null,
    };
  });

  accounts.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  return { accounts };
});

exports.setTempleAccountActive = onCall({ region: 'asia-northeast3' }, async (request) => {
  if (request.auth?.token?.masterAdmin !== true) {
    throw new HttpsError('permission-denied', '마스터 관리자만 사찰 계정 상태를 변경할 수 있습니다.');
  }

  const uid = requireText(request.data?.uid, '사찰 UID', 128);
  const isActive = request.data?.isActive;
  if (typeof isActive !== 'boolean') {
    throw new HttpsError('invalid-argument', '활성 상태 값이 올바르지 않습니다.');
  }

  const auth = getAuth();
  const db = getFirestore();

  await auth.updateUser(uid, { disabled: !isActive });
  if (!isActive) {
    await auth.revokeRefreshTokens(uid).catch(() => {});
  }
  await db.collection('temples').doc(uid).set(
    {
      isActive,
      updatedAt: FieldValue.serverTimestamp(),
      updatedBy: request.auth.uid,
    },
    { merge: true }
  );

  logger.info('Temple account status updated by master administrator.', { targetUid: uid, isActive, actorUid: request.auth.uid });
  return { uid, isActive };
});
