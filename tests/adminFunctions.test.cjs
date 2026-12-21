const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { Script } = require('node:vm');
const { createHash, randomUUID } = require('node:crypto');

// Run the shipped handlers, with no Firebase packages, environment or network.
const source = new Script(readFileSync(join(__dirname, '../functions/index.js'), 'utf8'), {
  filename: 'functions/index.js',
});
const admin = { uid: 'master', token: { masterAdmin: true } };
const temple = { kind: 'temple', templeName: '가람사' };
const input = { templeId: 'group', loginId: 'qa.user', password: 'qa-only' };
const timestamp = 'server-time';
class HttpsError extends Error {
  constructor(code, message = code) { super(message); this.code = code; }
}

function fixture(seed = { group: temple }) {
  const docs = structuredClone(seed);
  const users = {};
  const faults = {};
  const auth = {
    async createUser({ uid, email, displayName, emailVerified }) {
      assert.ok(uid);
      if (users[uid]) throw new HttpsError('auth/uid-already-exists');
      if (Object.values(users).some(user => user.email === email)) throw new HttpsError('auth/email-already-exists');
      await faults.beforeCreate?.(uid);
      users[uid] = { uid, email, displayName, emailVerified };
      faults.afterCreate?.();
      return { ...users[uid] };
    },
    async getUser(uid) {
      if (!users[uid]) throw new HttpsError('auth/user-not-found');
      return { ...users[uid] };
    },
    async deleteUser(uid) {
      faults.deleteUser?.(uid);
      if (!users[uid]) throw new HttpsError('auth/user-not-found');
      delete users[uid];
    },
  };
  const snapshot = ref => ({
    id: ref.id, ref, exists: Object.hasOwn(docs, ref.path), data: () => structuredClone(docs[ref.path]),
  });
  function write(target, kind, ref, fields) {
    assert.ok(!Object.values(fields).includes(undefined), 'Firestore does not accept undefined fields');
    if (kind === 'create' && target[ref.path]) throw new HttpsError('already-exists');
    if (kind === 'update' && !target[ref.path]) throw new HttpsError('not-found');
    target[ref.path] = { ...(kind === 'update' ? target[ref.path] : {}), ...structuredClone(fields) };
  }
  function collection(prefix = '', parent = null) {
    const col = {
      parent, firestore: db,
      doc(id) {
        const ref = {
          id, path: prefix + id, parent: col, firestore: db,
          collection: name => collection(ref.path + '/' + name + '/', ref),
          async get() { return snapshot(ref); },
          async update(fields) { write(docs, 'update', ref, fields); },
        };
        return ref;
      },
      async get() { return { docs: Object.keys(docs).filter(id => !id.includes('/')).map(id => snapshot(col.doc(id))) }; },
      where(field, op, value) {
        assert.equal(op, '==');
        return { get: async () => ({ docs: (await col.get()).docs.filter(doc => doc.data()[field] === value) }) };
      },
    };
    return col;
  }
  const db = {
    collection(name) { assert.equal(name, 'temples'); return collection(); },
    async getAll(...refs) { return refs.map(snapshot); },
    async runTransaction(fn) {
      // Keep staged writes invisible, including when a later write fails.
      const staged = structuredClone(docs);
      const tx = { get: ref => ref.get(), delete: ref => { delete staged[ref.path]; } };
      for (const kind of ['create', 'set', 'update']) {
        tx[kind] = (ref, fields) => write(staged, kind, ref, fields);
      }
      const result = await fn(tx);
      faults.beforeCommit?.(staged);
      for (const key of Object.keys(docs)) if (!Object.hasOwn(staged, key)) delete docs[key];
      Object.assign(docs, staged);
      faults.afterCommit?.(docs);
      return result;
    },
  };
  const modules = new Map([
    ['node:crypto', { createHash, randomUUID }],
    ['firebase-admin/app', { initializeApp() {} }],
    ['firebase-admin/auth', { getAuth: () => auth }],
    ['firebase-admin/firestore', { getFirestore: () => db, FieldValue: { serverTimestamp: () => timestamp } }],
    ['firebase-functions/v2/https', { HttpsError, onCall: (_, handler) => handler }],
    ['firebase-functions', { logger: { error() {}, warn() {} } }],
  ]);
  const handlers = {};
  source.runInNewContext({ exports: handlers, require(name) {
    assert.ok(modules.has(name), 'Unexpected dependency ' + name);
    return modules.get(name);
  } });
  async function call(name, data, identity = admin) {
    return structuredClone(await handlers[name]({ auth: identity, data }));
  }
  return { call, docs, users, faults, handlers };
}

test('master list reads only current balance without mutating settings or exposing credentials', async () => {
  const config = {solapiApiKey:'demo-only',solapiApiSecret:'fake-only',solapiSenderNumber:'00000000',balance:77};
  const {call,docs} = fixture({group:temple,'group/config/solapiV2':config,
    other:temple,'other/config/solapiV2':{balance:0}});
  const before=structuredClone(docs);
  const result=await call('listTemples');
  assert.equal(result.temples.find(t=>t.id==='group').solapiBalance,77);
  assert.equal(result.temples.find(t=>t.id==='other').solapiBalance,0);
  assert.ok(!JSON.stringify(result).includes('fake-only'));
  assert.deepEqual(before,docs);
});

test('all administrative calls require a boolean master claim and old calls stay disabled', async () => {
  const { call, handlers, docs, users } = fixture();
  for (const name of Object.keys(handlers)) {
    for (const auth of [null, { uid: 'regular', token: {} }, { uid: 'regular', token: { masterAdmin: 'true' } }]) {
      await assert.rejects(call(name, { ...input, masterAdmin: true }, auth), { code: 'permission-denied' });
    }
  }
  for (const name of ['listTempleAccounts', 'setTempleAccountActive', 'updateTempleAccount']) {
    await assert.rejects(call(name), { code: 'failed-precondition' });
  }
  assert.deepEqual(docs, { group: temple });
  assert.deepEqual(users, {});
});

test('labels default off, are scoped to one temple and preserve other features', async () => {
  const { call, docs } = fixture({
    group: { ...temple, features: { other: true } }, legacy: { loginId: 'old' },
    child: { templeId: 'group', loginId: 'child' }, deleted: { templeDeletedAt: timestamp },
  });
  const flags = async () => Object.fromEntries((await call('listTemples')).temples.map(t => [t.id, t.electronicLabel]));
  const set = (templeId, enabled) => call('setTempleElectronicLabel', { templeId, enabled });
  assert.deepEqual(await flags(), { group: false, legacy: false });
  for (const id of ['child', 'deleted', 'missing']) await assert.rejects(set(id, true), { code: 'not-found' });
  await assert.rejects(set('group', 'true'), { code: 'invalid-argument' });
  await set('group', true);
  assert.deepEqual(await flags(), { group: true, legacy: false });
  await set('group', false);
  assert.deepEqual(docs.group.features, { other: true, electronicLabel: false });
});

test('request ID makes retries safe without conflating distinct same-name temples', async () => {
  const { call, docs } = fixture({});
  const request = { templeName: ' 가람사 ', requestId: randomUUID() };
  await call('createTemple', request);
  const first = structuredClone(docs);
  await call('createTemple', { ...request, templeName: '가람사' });
  await assert.rejects(call('createTemple', { ...request, templeName: '다른 사찰' }), { code: 'already-exists' });
  await assert.rejects(call('createTemple', { ...request, requestId: 'invalid' }), { code: 'invalid-argument' });
  assert.deepEqual(docs, first);
  await call('createTemple', { ...request, requestId: randomUUID() });
  await call('createTemple', { templeName: '가람사' }); // Older clients have no request ID.
  const { temples } = await call('listTemples');
  assert.deepEqual(temples.map(t => t.name), ['가람사', '가람사', '가람사']);
  assert.ok(temples.every(t => t.electronicLabel === false));
  assert.equal(new Set(temples.map(t => t.id)).size, 3);
  const [templeId] = Object.keys(first);
  await call('deleteTemple', { templeId });
  await assert.rejects(call('createTemple', request), { code: 'failed-precondition' });
  assert.ok(docs[templeId].templeDeletedAt);
});

test('invalid account requests leave no reservation or login', async () => {
  const { call, docs, users } = fixture();
  for (const patch of [{ requestId: 'bad' }, { templeId: 'a/b' }, { loginId: 'bad id' }, { password: '12345' }]) {
    await assert.rejects(call('createTempleAccount', { ...input, ...patch }), { code: 'invalid-argument' });
  }
  await assert.rejects(call('createTempleAccount', { ...input, templeId: 'missing' }), { code: 'not-found' });
  assert.deepEqual(docs, { group: temple });
  assert.deepEqual(users, {});
});

test('legacy numbers sort as text and missing names resolve consistently during account creation', async () => {
  const { call, docs, users } = fixture({
    group: { loginId: 'legacy', isActive: true, solapiBalance: 80 },
    mixed: { templeName: 123, loginId: 456 },
    linked: { templeId: 'group', loginId: 789 },
    'group/config/settings': { settings: { solapiApiKey: 'fixture', solapiApiSecret: 'fake', unrelated: true } },
  });
  const { temples } = await call('listTemples');
  assert.equal(temples.length, 2);
  assert.equal(temples.find(t => t.id === 'mixed').name, '123');
  assert.equal(temples.flatMap(t => t.accounts).find(a => a.uid === 'linked').loginId, '789');
  assert.equal(temples.find(t => t.id === 'group').name, 'legacy');
  assert.equal(docs.mixed.templeName, 123);
  await call('createTempleAccount', input);
  const [uid] = Object.keys(users);
  assert.equal(users[uid].displayName, 'legacy');
  assert.equal(docs[uid].templeName, 'legacy');
  assert.equal(docs['group/config/solapiV2'],undefined);
  assert.equal(docs['group/config/settings'].settings.unrelated, true);
});

test('a pending reservation blocks competing requests before Auth creation', async () => {
  const { call, docs, faults } = fixture();
  const request = { ...input, requestId: randomUUID() };
  faults.beforeCreate = async uid => {
    delete faults.beforeCreate;
    assert.equal(docs[uid].isActive, false);
    assert.equal(docs[uid].creationPending, true);
    await assert.rejects(call('createTempleAccount', request), { code: 'aborted' });
    await assert.rejects(call('deleteTempleAccount', { uid }), { code: 'aborted' });
    await assert.rejects(call('deleteTemple', input), { code: 'failed-precondition' });
  };
  await call('createTempleAccount', request);
  assert.equal(faults.beforeCreate, undefined);
  await assert.rejects(call('createTempleAccount', { ...request, loginId: 'another' }), { code: 'already-exists' });
});

test('new account is linked once and blocks temple deletion, master cannot be removed', async () => {
  const { call, users, docs } = fixture();
  await call('createTempleAccount', input);
  const [uid] = Object.keys(users);
  assert.equal(users[uid].displayName, temple.templeName);
  assert.equal(docs[uid].templeId, input.templeId);
  assert.deepEqual((await call('listTemples')).temples, [{
    id: 'group', name: temple.templeName, electronicLabel: false, solapiBalance: null,
    accounts: [{ uid, loginId: input.loginId, isActive: true, creationPending: false, deletionPending: false }],
  }]);
  await assert.rejects(call('createTempleAccount', input), { code: 'already-exists' });
  assert.deepEqual(Object.keys(docs).sort(), ['group', uid].sort());
  await assert.rejects(call('deleteTemple', input), { code: 'failed-precondition' });
  users[uid].customClaims = { masterAdmin: true };
  await assert.rejects(call('deleteTempleAccount', { uid }), { code: 'failed-precondition' });
  assert.equal(docs[uid].isActive, true);
});

test('interrupted activation remains inactive and retry with the same request completes it', async () => {
  const { call, docs, users, faults } = fixture();
  const request = { ...input, requestId: randomUUID() };
  faults.beforeCommit = staged => {
    if (Object.values(staged).some(row => row.isActive)) throw new Error('commit failed');
  };
  await assert.rejects(call('createTempleAccount', request), { code: 'unavailable' });
  const [uid] = Object.keys(users);
  assert.equal(docs[uid].isActive, false);
  assert.equal(docs[uid].creationPending, true);
  assert.equal(docs[uid].creationUntil, 0);
  assert.equal((await call('listTemples')).temples[0].accounts[0].creationPending, true);
  assert.ok(!JSON.stringify(docs).includes(input.password));
  delete faults.beforeCommit;
  await call('createTempleAccount', request);
  assert.deepEqual(Object.keys(users), [uid]);
  assert.equal(docs[uid].isActive, true);
  assert.ok(!docs[uid].creationPending);
});

for (const [step, operation] of [['afterCreate', 'Auth creation'], ['afterCommit', 'activation']]) {
  test('lost response after ' + operation + ' leaves a single usable account', async () => {
    const { call, docs, users, faults } = fixture();
    const request = { ...input, requestId: randomUUID() };
    faults[step] = () => {
      if (step === 'afterCreate' || Object.values(docs).some(row => row.isActive)) {
        delete faults[step];
        throw new Error('response lost');
      }
    };
    await call('createTempleAccount', request);
    assert.equal(faults[step], undefined);
    await call('createTempleAccount', request);
    const [uid] = Object.keys(users);
    assert.equal(Object.keys(users).length, 1);
    assert.equal(docs[uid].isActive, true);
    assert.equal(docs[uid].templeId, input.templeId);
  });
}

test('interrupted removal deactivates first, then retries without deleting account history', async () => {
  const { call, users, docs, faults } = fixture();
  await call('createTempleAccount', input);
  const [uid] = Object.keys(users);
  const history = uid + '/sms_history/entry';
  docs[history] = { count: 2 };
  faults.deleteUser = () => {
    assert.equal(docs[uid].isActive, false);
    throw new HttpsError('auth/internal-error');
  };
  await assert.rejects(call('deleteTempleAccount', { uid }), { code: 'auth/internal-error' });
  assert.ok(users[uid]);
  assert.equal(docs[uid].deletionPending, true);
  assert.equal((await call('listTemples')).temples[0].accounts[0].deletionPending, true);
  assert.equal(docs[uid].accountDeletedAt, undefined);
  await assert.rejects(call('deleteTemple', input), { code: 'failed-precondition' });
  delete faults.deleteUser;
  await call('deleteTempleAccount', { uid });
  await call('deleteTempleAccount', { uid });
  assert.equal(users[uid], undefined);
  assert.equal(docs[uid].accountDeletedAt, timestamp);
  await call('deleteTemple', input);
  assert.equal(docs.group.templeDeletedAt, timestamp);
  assert.deepEqual((await call('listTemples')).temples, []);
  assert.deepEqual(docs[history], { count: 2 });
});
