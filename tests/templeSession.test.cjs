const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const createRepository = require('../electron/services/memberRepository.cjs');
const { locateStorage, prepareStorage, readLegacyWindowState } = require('../electron/services/templeStorage.cjs');
const { registerTempleSessions, verifyAccount } = require('../electron/services/templeSession.cjs');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'temple-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function initialize(dir, fromJson) {
  const repo = createRepository(dir);
  try {
    if (fromJson) {
      const data = JSON.parse(fs.readFileSync(path.join(dir, 'members.json')));
      repo.migrateFromStore({ get: key => data[key] });
    }
  } finally {
    repo.close();
  }
}
function rows(dir) {
  const repo = createRepository(dir);
  try { return repo.loadAll(); } finally { repo.close(); }
}

test('WAL, members, settings and histories copied once without writing original files', t => {
  const root = fixture(t);
  const source = createRepository(root);
  try {
    source.addMembers([{ name: 'one' }, { name: 'two' }]);
    source.setMeta('cursor', 42);
    for (const [name, obj] of Object.entries({
      'members.json': { autoSmsConfig: { enabled: true } },
      'settings.json': { mdbSync: { filePath: 'sample.mdb' } },
      'sms-history.json': [{ id: 1 }], 'auto-sms-log.json': { key: 'sent' },
    })) fs.writeFileSync(path.join(root, name), JSON.stringify(obj));
    const originalRows = source.loadAll();
    const originals = fs.readdirSync(root).map(name => [name, fs.readFileSync(path.join(root, name))]);
    assert.ok(fs.statSync(path.join(root, 'members.db-wal')).size);
    assert.throws(() => prepareStorage(root, 'a', false, null, initialize));
    const other = prepareStorage(root, 'b', false, 'empty', initialize);
    assert.deepEqual(rows(other), []);
    const imported = prepareStorage(root, 'a', false, 'copy', initialize);
    assert.deepEqual(rows(imported), originalRows);
    const db = createRepository(imported);
    assert.equal(db.getMeta('cursor'), '42');
    db.deleteMembers(db.loadAll());
    db.close();
    for (const [name, bytes] of originals) {
      assert.deepEqual(fs.readFileSync(path.join(root, name)), bytes);
      if (name.endsWith('.json')) assert.deepEqual(fs.readFileSync(path.join(imported, name)), bytes);
    }
    assert.deepEqual(rows(prepareStorage(root, 'a', false, 'empty', initialize)), []);
    assert.equal(locateStorage(root, 'c').needsChoice, false);
    assert.throws(() => prepareStorage(root, 'c', false, 'copy', initialize));
    assert.notEqual(locateStorage(root, 'a', true).directory, imported);
    assert.notEqual(locateStorage(root, 'A').directory, imported);
  } finally { source.close(); }
});

test('failed import is retryable and never publishes partial files or overwrites existing data', t => {
  const root = fixture(t);
  const file = path.join(root, 'members.json');
  fs.writeFileSync(file, '{"members":');
  assert.throws(() => prepareStorage(root, 'a', false, 'copy', initialize));
  assert.equal(fs.readFileSync(file, 'utf8'), '{"members":');
  fs.writeFileSync(file, JSON.stringify({ members: [{ name: 'legacy', index: 19 }] }));
  assert.throws(() => prepareStorage(root, 'a', false, 'copy', (dir, migrate) => {
    initialize(dir, migrate);
    throw new Error('disk full');
  }), /disk full/);
  assert.equal(locateStorage(root, 'a').needsChoice, true);
  const dir = prepareStorage(root, 'a', false, 'copy', initialize);
  assert.equal(rows(dir)[0].index, 19);
  fs.renameSync(path.join(dir, 'members.db'), path.join(dir, 'moved.db'));
  assert.throws(() => prepareStorage(root, 'a', false, 'empty', initialize));
});

test('a same-length legacy edit with preserved mtime during initialization cancels publication and is retryable', t => {
  const root = fixture(t);
  const file = path.join(root, 'members.json');
  const modified = new Date('2026-01-01T00:00:00Z');
  const write = name => {
    fs.writeFileSync(file, JSON.stringify({ members: [{ name, index: 19 }] }));
    fs.utimesSync(file, modified, modified);
  };
  write('before');
  const before = fs.statSync(file);
  assert.throws(() => prepareStorage(root, 'a', false, 'copy', (dir, fromJson) => {
    initialize(dir, fromJson);
    write('edited');
    const after = fs.statSync(file);
    assert.equal(after.mtimeMs, before.mtimeMs);
    assert.equal(after.size, before.size);
    assert.equal(after.ino, before.ino);
  }), /기존 데이터가 변경/);
  assert.equal(locateStorage(root, 'a').needsChoice, true);
  assert.equal(JSON.parse(fs.readFileSync(file)).members[0].name, 'edited');
  const dir = prepareStorage(root, 'a', false, 'copy', initialize);
  assert.equal(rows(dir)[0].name, 'edited');
});

test('a new legacy log immediately before publish restores the old empty profile and keeps the log', t => {
  const root = fixture(t);
  initialize(root, false);
  const empty = prepareStorage(root, 'a', false, 'empty', initialize);
  const { imported, archive } = locateStorage(root, 'a');
  const settings = path.join(empty, 'settings.json');
  fs.writeFileSync(settings, '{"menuFontSize":17}');
  const log = path.join(root, 'auto-sms-log.json');
  const rename = fs.renameSync;
  const stub = t.mock.method(fs, 'renameSync', (src, dst) => {
    rename(src, dst);
    if (dst === archive) fs.writeFileSync(log, '{"new":true}');
  });
  try {
    assert.throws(() => prepareStorage(root, 'a', false, 'copy', initialize), /기존 데이터가 변경/);
  } finally { stub.mock.restore(); }
  assert.equal(fs.existsSync(imported), false);
  assert.equal(fs.existsSync(archive), false);
  assert.equal(fs.readFileSync(settings, 'utf8'), '{"menuFontSize":17}');
  assert.equal(fs.readFileSync(log, 'utf8'), '{"new":true}');
  const dir = prepareStorage(root, 'a', false, 'copy', initialize);
  assert.equal(fs.readFileSync(path.join(dir, 'auto-sms-log.json'), 'utf8'), '{"new":true}');
});

test('an initially empty profile that receives members during migration cannot be replaced', t => {
  const root = fixture(t);
  initialize(root, false);
  const empty = prepareStorage(root, 'a', false, 'empty', initialize);
  const { imported, archive } = locateStorage(root, 'a');
  assert.throws(() => prepareStorage(root, 'a', false, 'copy', (dir, fromJson) => {
    initialize(dir, fromJson);
    const db = createRepository(empty);
    try { db.addMembers([{ name: 'concurrent' }]); } finally { db.close(); }
  }), /사찰 명단이 변경/);
  assert.equal(fs.existsSync(imported), false);
  assert.equal(fs.existsSync(archive), false);
  assert.equal(rows(empty)[0].name, 'concurrent');
  assert.equal(locateStorage(root, 'a').needsChoice, false);
});

test('an empty SQLite DB remains empty even with stale JSON members', t => {
  const root = fixture(t);
  initialize(root, false);
  fs.writeFileSync(path.join(root, 'members.json'), JSON.stringify({ members: [{ name: 'deleted' }] }));
  assert.deepEqual(rows(prepareStorage(root, 'a', false, 'copy', initialize)), []);
});

test('a mistaken blank choice can be corrected without losing the current settings or SMS history', t => {
  const root = fixture(t);
  const original = createRepository(root);
  original.addMembers([{ name: 'prior' }]);
  original.close();
  const empty = prepareStorage(root, 'a', false, 'empty', initialize);
  fs.writeFileSync(path.join(empty, 'settings.json'), '{"menuFontSize":17}');
  fs.writeFileSync(path.join(empty, 'sms-history.db'), 'history');
  const { needsChoice, archive } = locateStorage(root, 'a');
  assert.equal(needsChoice, true);
  assert.equal(prepareStorage(root, 'a', false, 'empty', initialize), empty);
  assert.throws(() => prepareStorage(root, 'a', false, 'copy', () => { throw new Error('disk full'); }));
  assert.equal(fs.existsSync(archive), false);
  assert.deepEqual(rows(empty), []);
  const imported = prepareStorage(root, 'a', false, 'copy', initialize);
  assert.equal(rows(imported)[0].name, 'prior');
  assert.equal(locateStorage(root, 'a').directory, imported);
  assert.equal(locateStorage(root, 'a').needsChoice, false);
  assert.equal(fs.readFileSync(path.join(archive, 'settings.json'), 'utf8'), '{"menuFontSize":17}');
  assert.equal(fs.readFileSync(path.join(archive, 'sms-history.db'), 'utf8'), 'history');
  assert.equal(rows(root)[0].name, 'prior');
});

test('a populated or later emptied profile never offers to overwrite itself with prior data', t => {
  const root = fixture(t);
  initialize(root, false);
  const dir = prepareStorage(root, 'a', false, 'empty', initialize);
  const db = createRepository(dir);
  db.addMembers([{ name: 'new' }]);
  db.close();
  assert.equal(locateStorage(root, 'a').needsChoice, false);
  assert.throws(() => prepareStorage(root, 'a', false, 'copy', initialize));
  const reopened = createRepository(dir);
  reopened.deleteMembers(reopened.loadAll());
  reopened.close();
  assert.equal(locateStorage(root, 'a').needsChoice, false);
});

test('an interrupted publish restores the empty profile and leaves the original available for retry', t => {
  const root = fixture(t);
  initialize(root, false);
  const empty = prepareStorage(root, 'a', false, 'empty', initialize);
  const { imported, archive } = locateStorage(root, 'a');
  fs.writeFileSync(path.join(empty, 'settings.json'), '{"menuFontSize":17}');
  const rename = fs.renameSync;
  const stub = t.mock.method(fs, 'renameSync', (src, dst) => {
    if (dst === imported) throw new Error('publish failed');
    return rename(src, dst);
  });
  try {
    assert.throws(() => prepareStorage(root, 'a', false, 'copy', initialize), /publish failed/);
  } finally {
    stub.mock.restore();
  }
  assert.equal(fs.existsSync(archive), false);
  assert.equal(fs.readFileSync(path.join(empty, 'settings.json'), 'utf8'), '{"menuFontSize":17}');
  assert.equal(locateStorage(root, 'a').needsChoice, true);
});

test('invalid and missing owner markers do not open blank profiles or block existing independent ones', t => {
  const root = fixture(t);
  initialize(root, false);
  const independent = prepareStorage(root, 'b', false, 'empty', initialize);
  const imported = prepareStorage(root, 'a', false, 'copy', initialize);
  const owner = path.join(imported, 'owner');
  const wrongKey = locateStorage(root, 'c').key;
  fs.writeFileSync(owner, wrongKey);
  assert.throws(() => prepareStorage(root, 'c', false, 'empty', initialize), /owner/);
  assert.throws(() => locateStorage(root, 'a'), /owner/);
  assert.equal(locateStorage(root, 'b').directory, independent);
  fs.writeFileSync(owner, 'bad');
  assert.throws(() => prepareStorage(root, 'a', false, 'empty', initialize), /owner/);
  assert.equal(locateStorage(root, 'b').directory, independent);
  fs.renameSync(owner, path.join(imported, 'damaged'));
  assert.throws(() => locateStorage(root, 'a'), /owner/);
  assert.equal(locateStorage(root, 'b').directory, independent);
});

test('owner-only profiles remain readable with no automatic write of owner metadata', t => {
  const root = fixture(t);
  const { key, imported } = locateStorage(root, 'a');
  const repo = createRepository(imported);
  repo.addMembers([{ name: 'previous' }]);
  repo.close();
  fs.writeFileSync(path.join(imported, 'owner'), key);
  const file = path.join(imported, 'members.db');
  const before = fs.readFileSync(file);
  assert.equal(prepareStorage(root, 'a', false, 'empty', initialize), imported);
  assert.deepEqual(fs.readFileSync(file), before);
  assert.equal(rows(imported)[0].name, 'previous');
});

test('after forced exit between directory renames, the same unused profile returns with its settings', t => {
  const root = fixture(t);
  initialize(root, false);
  const empty = prepareStorage(root, 'a', false, 'empty', initialize);
  const { archive, imported } = locateStorage(root, 'a');
  fs.writeFileSync(path.join(empty, 'settings.json'), '{"menuFontSize":19}');
  fs.renameSync(empty, archive);
  const recovered = locateStorage(root, 'a');
  assert.equal(recovered.directory, empty);
  assert.equal(recovered.exists, true);
  assert.equal(recovered.needsChoice, true);
  assert.equal(fs.readFileSync(path.join(empty, 'settings.json'), 'utf8'), '{"menuFontSize":19}');
  assert.equal(prepareStorage(root, 'a', false, 'copy', initialize), imported);
  assert.equal(locateStorage(root, 'a').directory, imported);
  assert.equal(fs.readFileSync(path.join(archive, 'settings.json'), 'utf8'), '{"menuFontSize":19}');
});

test('an archived profile with mismatched ownership or a prior member is never auto-restored', t => {
  const root = fixture(t);
  initialize(root, false);
  const empty = prepareStorage(root, 'a', false, 'empty', initialize);
  const { archive, key } = locateStorage(root, 'a');
  const wrongKey = locateStorage(root, 'b').key;
  fs.renameSync(empty, archive);
  fs.writeFileSync(path.join(archive, 'owner'), wrongKey);
  assert.throws(() => locateStorage(root, 'a'), /owner/);
  assert.equal(fs.existsSync(empty), false);
  fs.writeFileSync(path.join(archive, 'owner'), key);
  const db = createRepository(archive);
  db.addMembers([{ name: 'protected' }]);
  db.close();
  assert.throws(() => locateStorage(root, 'a'), /before-import/);
  assert.equal(fs.existsSync(empty), false);
  assert.equal(rows(archive)[0].name, 'protected');
});

test('window bounds can be restored before login without exposing or changing account preferences', t => {
  const root = fixture(t);
  const file = path.join(root, 'settings.json');
  const bounds = { width: 1024, height: 808, x: 34, y: 122, isMaximized: false };
  const original = JSON.stringify({ windowState: { ...bounds, other: true }, private: 'secret' });
  fs.writeFileSync(file, original);
  assert.deepEqual(readLegacyWindowState(root), bounds);
  assert.equal(fs.readFileSync(file, 'utf8'), original);
  fs.writeFileSync(file, '{');
  assert.equal(readLegacyWindowState(root), undefined);
});

test('Firestore profile must belong to the verified account and requested temple', async () => {
  const token = 'x.' + Buffer.from(JSON.stringify({ sub: 'user', aud: 'test' })).toString('base64url') + '.x';
  const creds = { uid: 'user', templeId: 'a', token, electronicLabel: true };
  const parent = { templeName: { stringValue: 'A' } };
  const options = { projectId: 'test', fetch: async (url, init) => {
    assert.equal(init.headers.Authorization, 'Bearer ' + token);
    const fields = url.endsWith('/user') ? { isActive: { booleanValue: true }, templeId: { stringValue: 'a' } }
      : parent;
    return { ok: true, json: async () => ({ fields }) };
  } };
  assert.equal((await verifyAccount(creds, options)).name, 'A');
  assert.equal((await verifyAccount(creds, options)).electronicLabel, false);
  parent.features = { mapValue: { fields: { electronicLabel: { booleanValue: true } } } };
  assert.equal((await verifyAccount(creds, options)).electronicLabel, true);
  for (const status of [
    { creationPending: { booleanValue: true } }, { deletionPending: { booleanValue: true } },
    { retired: { booleanValue: true } }, { accountDeletedAt: { timestampValue: '2026-01-01T00:00:00Z' } },
    { templeDeletedAt: { timestampValue: '2026-01-01T00:00:00Z' } }, { kind: { stringValue: 'temple' } },
  ]) {
    await assert.rejects(verifyAccount(creds, { ...options, fetch: async (url, init) => {
      const { fields } = await (await options.fetch(url, init)).json();
      return Response.json({fields: {...fields, ...status}});
    }}), /비활성화/);
  }
  for (const patch of [{ uid: 'other' }, { templeId: 'b' }, { local: true }]) {
    await assert.rejects(verifyAccount({ ...creds, ...patch }, options));
  }
  await assert.rejects(verifyAccount(creds, { ...options, fetch: async () => ({ ok: false }) }));
});

test('logout revokes pending opens, handlers, and old leases even on the same window', async t => {
  const root = fixture(t);
  const handlers = new Map();
  const event = { sender: {} };
  let resolvePending;
  let closed = 0;
  const close = registerTempleSessions({
    root, initialize, trusted: e => e.sender === event.sender,
    ipcMain: { handle: (k, fn) => handlers.set(k, fn), removeHandler: k => handlers.delete(k) },
    verify: id => id === 'pending' ? new Promise(resolve => { resolvePending = resolve; }) : { templeId: id },
    mount(ipc, directory) {
      ipc.handle('path', () => directory);
      return () => { closed++; };
    },
  });
  const open = handlers.get('open-temple');
  const waiting = open(event, 'p', 'pending');
  handlers.get('close-temple')(event, 'p');
  resolvePending({ templeId: 'a' });
  assert.equal(await waiting, false);
  assert.equal(handlers.has('path'), false);
  await open(event, 'first', 'a');
  const old = handlers.get('path');
  const dir = old(event, 'first');
  await open(event, 'second', 'b');
  assert.equal(closed, 1);
  assert.throws(() => old(event, 'first'));
  assert.throws(() => handlers.get('path')(event, 'first'));
  assert.notEqual(handlers.get('path')(event, 'second'), dir);
  handlers.get('close-temple')(event, 'first');
  assert.equal(closed, 1);
  close();
  assert.equal(closed, 2);
  assert.equal(handlers.has('path'), false);
});

test('preload discards delayed replies and events after switching accounts', async () => {
  const ipc = new EventEmitter();
  let finish;
  ipc.invoke = async channel => channel === 'get-members-page'
    ? new Promise(resolve => { finish = resolve; })
    : channel === 'open-temple';
  let api;
  const contextBridge = { exposeInMainWorld: (_, exposed) => { api = exposed; } };
  const code = fs.readFileSync(require.resolve('../electron/preload.cjs'), 'utf8');
  vm.compileFunction(code, ['require', 'crypto'])(() => ({ contextBridge, ipcRenderer: ipc }), require('node:crypto'));
  const opening = api.openTemple({ uid: 'a' });
  assert.equal(api.sessionId(), undefined);
  await opening;
  const a = api.sessionId();
  const delayed = api.getMembersPage({});
  const updates = [];
  const stopA = api.onMdbSyncStatus(status => updates.push('a-' + status));
  await api.closeTemple();
  assert.equal(api.sessionId(), undefined);
  await api.openTemple({ uid: 'b' });
  assert.notEqual(api.sessionId(), a);
  const stopB = api.onMdbSyncStatus(status => updates.push('b-' + status));
  finish({ members: ['previous'] });
  await assert.rejects(delayed, /세션/);
  ipc.emit('mdb-sync-status', {}, 'old', a);
  ipc.emit('mdb-sync-status', {}, 'current', api.sessionId());
  assert.deepEqual(updates, ['b-current']);
  stopA();
  stopB();
  assert.equal(ipc.listenerCount('mdb-sync-status'), 0);
});

test('live parent flags ignore cache, duplicate snapshots and a late enable after disable', async () => {
  const ts = require('typescript');
  const source = fs.readFileSync(path.join(__dirname, '../src/service/firebaseSyncService.ts'), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  let publish, finish;
  const deps = {
    'firebase/auth': {}, 'firebase/functions': {},
    './firebaseConfig': { db: {}, auth: { currentUser: { getIdToken: async () => 'token' } } },
    'firebase/firestore': {
      doc: (_, collection, id) => collection + '/' + id,
      onSnapshot(ref, _, callback) {
        assert.equal(ref, 'temples/parent');
        publish = (enabled, fromCache = false) => callback({
          metadata: { fromCache }, data: () => ({ features: { electronicLabel: enabled } }),
        });
        return () => { publish = null; };
      },
    },
  };
  const service = {};
  const api = { refreshLabelAccess: token => token ? new Promise(resolve => { finish = resolve; }) : false };
  vm.compileFunction(outputText, ['require', 'exports', 'window'])(name => deps[name], service, { api });
  const states = [];
  const stop = service.watchLabelAccess({ uid: 'child', templeId: 'parent' }, value => states.push(value));
  const tick = () => new Promise(resolve => setImmediate(resolve));
  publish(true, true);
  await tick();
  assert.equal(finish, undefined);
  publish(true);
  await tick();
  publish(false);
  finish(true);
  await tick();
  assert.equal(states.includes(true), false);
  publish(true);
  await tick();
  finish(true);
  await tick();
  assert.equal(states.at(-1), true);
  const last = finish;
  publish(true);
  await tick();
  assert.equal(last, finish);
  stop();
  assert.equal(publish, null);
});

test('temporary profile failure allows verification retry with the same Firebase UID', async () => {
  const ts = require('typescript');
  const source = fs.readFileSync(path.join(__dirname, '../src/service/firebaseSyncService.ts'), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  const user = { uid: 'id', getIdTokenResult: async () => ({ claims: {} }) };
  const auth = { currentUser: user };
  let callback;
  let online = false;
  let watchers = 0;
  const deps = {
    'firebase/auth': {
      onAuthStateChanged: (_, check) => { callback = check; return () => {}; },
    },
    'firebase/firestore': {
      doc: () => ({}),
      getDoc: async () => {
        if (!online) throw new Error('offline');
        return { exists: () => true, data: () => ({ isActive: true }) };
      },
      onSnapshot: () => { ++watchers; return () => { --watchers; }; },
    },
    'firebase/functions': {},
    './firebaseConfig': { auth, db: {}, isFirebaseConfigured: true },
  };
  const service = {};
  vm.compileFunction(outputText, ['require', 'exports'])(name => deps[name], service);
  const states = [];
  const subscribe = () => service.observeTempleAuthState(state => states.push(state.status));
  const first = subscribe();
  await callback(user);
  assert.deepEqual(states, ['loading', 'verification-error']);
  assert.equal(watchers, 0);
  first();
  online = true;
  const second = subscribe();
  await callback(user);
  assert.equal(states.at(-1), 'authenticated');
  assert.equal(watchers, 1);
  second();
  assert.equal(watchers, 0);
});

test('Spark reissue replaces the signed-out store before routing, approval and listeners', async () => {
  const ts = require('typescript');
  const {outputText} = ts.transpileModule(fs.readFileSync(path.join(__dirname,'../src/service/firebaseSyncService.ts'),'utf8'),
    {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}});
  for (const mode of ['active','denied','inactive','deleted']) {
    let observe, resets = 0;
    const api = {}, states = [], watched = [], writes = [];
    const user = uid => ({uid, getIdTokenResult:async()=>({claims:{}})});
    const auth = {currentUser:user('old')};
    const config = {auth,db:{id:1},isFirebaseConfigured:true,sparkAccounts:true,
      configureAuthPersistence:async()=>{},
      resetSignedOutStore:async()=>{assert.equal(auth.currentUser,null);resets++;config.db={id:2};}};
    const deps = {
      './firebaseConfig':config,
      './sparkAccounts':{resolveLogin:async db=>{assert.equal(db.id,2);return 'fixture@example.com';}},
      'firebase/auth':{
        onAuthStateChanged:(_,cb)=>{observe=cb;return ()=>{};},
        signInWithEmailAndPassword:async()=>({user:auth.currentUser=user('new')}),
        signOut:async()=>{auth.currentUser=null;}},
      'firebase/firestore':{
        doc:(db,path,id)=>({db,id}),
        onSnapshot:ref=>{watched.push(ref.db.id);return ()=>{};},
        setDoc:async ref=>writes.push(ref.db.id),
        getDocFromServer:async ({id,db})=>{
          if (id==='site' && db.id===2 && mode==='denied') throw Object.assign(new Error(),{code:'permission-denied'});
          return {exists:()=>true,data:()=>id==='site'
            ? (db.id===2 && mode==='deleted'?{templeDeletedAt:true}:{})
            : {isActive:id==='old'||mode!=='inactive',templeId:'site'}};
        }},
    };
    vm.compileFunction(outputText,['require','exports','window'])(name=>deps[name],api,new EventTarget());
    const stop=api.observeTempleAuthState(state=>states.push(state.status));
    try {
      await observe(auth.currentUser);
      assert.deepEqual(watched,[1,1]);
      await api.logoutTempleAccount();
      await observe(null);
      const result=await api.loginTempleAccount('tester','fixture');
      assert.equal(resets,1);
      assert.equal(result.ok,mode==='active');
      if (mode==='denied') assert.match(result.error,/권한/);
      await observe(auth.currentUser);
      assert.deepEqual(watched,mode==='active'?[1,1,2,2]:[1,1]);
      assert.deepEqual(writes,mode==='active'?[2]:[]);
      assert.equal(states.at(-1)==='authenticated',mode==='active');
    } finally { stop(); }
  }
});

test('Spark keeps both revocation listeners live without per-minute online document reads', async () => {
  const ts = require('typescript');
  const source = fs.readFileSync(path.join(__dirname, '../src/service/firebaseSyncService.ts'), 'utf8');
  const {outputText} = ts.transpileModule(source, {
    compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS},
  });
  const user = {uid:'member', getIdTokenResult:async()=>({claims:{}})};
  const events = new EventTarget(), subscriptions = new Map(), states = [];
  let login, tick, reads=0;
  const deps = {
    './firebaseConfig': {auth:{currentUser:user}, db:{}, isFirebaseConfigured:true, sparkAccounts:true},
    'firebase/auth': {onAuthStateChanged: (_, cb) => {login=cb; return ()=>{};}},
    'firebase/firestore': {
      doc: (_, path, id)=>id,
      getDocFromServer: async id=>{
        reads++;
        return {exists:()=>true,data:()=>id==='member'?{templeId:'group',isActive:true}:{kind:'temple'}};
      },
      onSnapshot: (id,cb)=>{subscriptions.set(id,cb);return ()=>subscriptions.delete(id);},
    },
  };
  const api={};
  vm.compileFunction(outputText,['require','exports','window','setInterval','clearInterval'])(
    name=>deps[name],api,events,(cb,ms)=>{assert.equal(ms,60000); tick=cb;return 1;},()=>{tick=null;});
  const stop=api.observeTempleAuthState(state=>states.push(state));
  await login(user);
  assert.equal(subscriptions.size,2);
  const settle=()=>new Promise(resolve=>setImmediate(resolve));
  for(let i=0;i<600;i++){tick();await settle();}
  assert.equal(reads,42);
  events.dispatchEvent(new Event('offline'));
  assert.equal(states.at(-1).account.offline,true);
  tick();
  await settle();
  assert.equal(reads,44);
  assert.equal(states.at(-1).account.offline,false);
  subscriptions.get('group')({metadata:{fromCache:false},exists:()=>true,data:()=>({templeDeletedAt:true})});
  assert.equal(states.at(-1).status,'verification-error');
  assert.equal(subscriptions.size,0);
  assert.equal(tick,null);
  stop();
});
