const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { ensureUpdateBackup, verifyUpdateBackup } = require('../electron/services/updateBackup.cjs');
const { prepareStorage } = require('../electron/services/templeStorage.cjs');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'temple-backup-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'owner'), 'a'.repeat(64));
  return dir;
}

function savedFiles(dir) {
  return Object.fromEntries(fs.readdirSync(dir, { withFileTypes: true })
    .filter(file => file.isFile()).map(file => [file.name, fs.readFileSync(path.join(dir, file.name))]));
}

test('pre-update backup contains committed WAL, all roster tables, settings and SMS records, with untouched sources', t => {
  const dir = fixture(t);
  const members = new DatabaseSync(path.join(dir, 'members.db'));
  const history = new DatabaseSync(path.join(dir, 'sms-history.db'));
  try {
    members.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE members(id INTEGER); INSERT INTO members VALUES (1);
      CREATE TABLE previous_members AS SELECT 3 AS id;
      CREATE TABLE label_bindings AS SELECT 4 AS id;
      CREATE TABLE sync_meta AS SELECT 'keep' AS value;`);
    history.exec('PRAGMA journal_mode=WAL; CREATE TABLE history(id INTEGER); INSERT INTO history VALUES (5)');
    for (const [file, value] of Object.entries({
      'members.json': { autoSmsConfig: { enabled: true } },
      'settings.json': { mdbSync: { filePath: 'external.mdb' } },
      'sms-history.json': [{ id: 1 }], 'auto-sms-log.json': { sent: true },
    })) fs.writeFileSync(path.join(dir, file), JSON.stringify(value));
    fs.writeFileSync(path.join(dir, 'external.mdb'), 'should never be copied');
    const before = savedFiles(dir);
    assert.ok(before['members.db-wal'].length && before['sms-history.db-wal'].length);
    const { directory, created } = ensureUpdateBackup(dir);
    assert.equal(created, true);
    assert.deepEqual(savedFiles(dir), before);
    const backup = savedFiles(directory);
    for (const file of Object.keys(before).filter(f => f.endsWith('.json') || f === 'owner')) {
      assert.deepEqual(backup[file], before[file]);
    }
    assert.ok(!backup['external.mdb'] && !Object.keys(backup).some(f => /-(wal|journal|shm)$/.test(f)));
    const db = new DatabaseSync(path.join(directory, 'members.db'), { readOnly: true });
    const sms = new DatabaseSync(path.join(directory, 'sms-history.db'), { readOnly: true });
    try {
      assert.equal(db.prepare('SELECT id FROM members').get().id, 1);
      assert.equal(db.prepare('SELECT id FROM previous_members').get().id, 3);
      assert.equal(db.prepare('SELECT id FROM label_bindings').get().id, 4);
      assert.equal(db.prepare('SELECT value FROM sync_meta').get().value, 'keep');
      assert.equal(sms.prepare('SELECT id FROM history').get().id, 5);
    } finally { db.close(); sms.close(); }
    members.exec('UPDATE members SET id=2');
    assert.deepEqual(ensureUpdateBackup(dir), { directory, created: false });
    assert.equal(verifyUpdateBackup(dir), true);
    assert.deepEqual(savedFiles(directory), backup);
  } finally { history.close(); members.close(); }
});

test('legacy JSON backup survives DB migration but rejects changed owner, missing or corrupt backup files', t => {
  const dir = fixture(t);
  const file = path.join(dir, 'members.json');
  fs.writeFileSync(file, '{"members":[{"name":"fixture"}]}');
  const { directory } = ensureUpdateBackup(dir);
  const backup = path.join(directory, 'members.json');
  fs.writeFileSync(file, '{}');
  assert.equal(ensureUpdateBackup(dir).created, false);
  fs.writeFileSync(path.join(dir, 'owner'), 'b'.repeat(64));
  assert.throws(() => ensureUpdateBackup(dir), /백업/);
  fs.writeFileSync(path.join(dir, 'owner'), 'a'.repeat(64));
  fs.writeFileSync(backup, 'bad copy');
  assert.throws(() => ensureUpdateBackup(dir), /백업/);
  assert.throws(() => verifyUpdateBackup(dir), /백업/);
  assert.equal(fs.readFileSync(backup, 'utf8'), 'bad copy');
  fs.unlinkSync(backup);
  assert.throws(() => ensureUpdateBackup(dir), /백업/);
  assert.equal(fs.readFileSync(file, 'utf8'), '{}');
});

test('pre-correction check never recreates a missing pre-migration backup', t => {
  const dir = fixture(t);
  fs.writeFileSync(path.join(dir, 'settings.json'), '{}');
  assert.throws(() => verifyUpdateBackup(dir), /백업/);
  assert.equal(fs.existsSync(path.join(dir, 'update-backups')), false);
  const { directory } = ensureUpdateBackup(dir);
  fs.renameSync(directory, path.join(dir, 'earlier'));
  assert.throws(() => verifyUpdateBackup(dir), /백업/);
  assert.equal(fs.existsSync(directory), false);
});

test('a malformed source or an interrupted copy never publishes or changes any original files', t => {
  const dir = fixture(t);
  const parent = path.join(dir, 'update-backups');
  for (const [name, value] of [['members.db-wal', 'orphan'], ['sms-history.db', 'not SQLite'],
    ['members.db', ''], ['settings.json', '{'], ['auto-sms-log.json', '[]']]) {
    const file = path.join(dir, name);
    fs.writeFileSync(file, value);
    const original = savedFiles(dir);
    assert.throws(() => ensureUpdateBackup(dir), /백업/);
    assert.deepEqual(savedFiles(dir), original);
    assert.deepEqual(fs.readdirSync(parent), []);
    fs.unlinkSync(file);
  }
  fs.writeFileSync(path.join(dir, 'settings.json'), '{}');
  const original = savedFiles(dir);
  const mock = t.mock.method(fs, 'copyFileSync', () => { throw new Error('out of space'); });
  assert.throws(() => ensureUpdateBackup(dir), /백업/);
  assert.deepEqual(savedFiles(dir), original);
  assert.deepEqual(fs.readdirSync(parent), []);
  mock.mock.restore();
  assert.equal(ensureUpdateBackup(dir).created, true);
});

test('parallel source updates stop backup even if the first copy succeeded', t => {
  const dir = fixture(t);
  const file = path.join(dir, 'settings.json');
  fs.writeFileSync(file, '{"a":1}');
  const copy = fs.copyFileSync;
  t.mock.method(fs, 'copyFileSync', (src, ...args) => {
    copy(src, ...args);
    if (src === file) fs.writeFileSync(file, '{"a":2}');
  });
  assert.throws(() => ensureUpdateBackup(dir), /백업/);
  assert.equal(fs.readFileSync(file, 'utf8'), '{"a":2}');
  assert.deepEqual(fs.readdirSync(path.join(dir, 'update-backups')), []);
});

test('a truncated WAL never silently downgrades to a healthy but stale base DB', t => {
  const dir = fixture(t);
  const file = path.join(dir, 'members.db');
  const db = new DatabaseSync(file);
  try { db.exec('PRAGMA journal_mode=WAL; CREATE TABLE members(id INTEGER)'); }
  finally { db.close(); }
  fs.writeFileSync(file + '-wal', 'truncated');
  const before = savedFiles(dir);
  assert.throws(() => ensureUpdateBackup(dir), /백업/);
  assert.deepEqual(savedFiles(dir), before);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'update-backups')), []);
});

function stagedWal(dir, recycle) {
  const source = path.join(dir, 'writer.db');
  const file = path.join(dir, 'members.db');
  const db = new DatabaseSync(source);
  try {
    db.exec(`PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;
      CREATE TABLE members(id INTEGER); INSERT INTO members VALUES(1)`);
    if (recycle) db.exec('PRAGMA wal_checkpoint(RESTART)');
    db.exec('INSERT INTO members VALUES(2)');
    fs.copyFileSync(source, file);
    fs.copyFileSync(source + '-wal', file + '-wal');
  } finally { db.close(); }
  return file + '-wal';
}

test('a complete-sized WAL with a damaged final commit blocks legacy import before initialization', t => {
  const dir = fixture(t);
  const file = stagedWal(dir, false);
  const wal = fs.readFileSync(file);
  const lastFrame = wal.length - wal.readUInt32BE(8) - 24;
  for (const offset of [wal.length - 1, lastFrame + 8, lastFrame + 12]) {
    const bytes = Buffer.from(wal);
    bytes[offset] ^= 1;
    fs.writeFileSync(file, bytes);
    const original = savedFiles(dir);
    let initialized = false;
    assert.throws(() => prepareStorage(dir, 'example', false, 'copy', () => { initialized = true; }), /백업/);
    assert.equal(initialized, false);
    assert.deepEqual(savedFiles(dir), original);
    assert.deepEqual(fs.readdirSync(path.join(dir, 'temples')), []);
  }
});

test('a recycled WAL can include older frames after the latest checkpoint', t => {
  const dir = fixture(t);
  stagedWal(dir, true);
  const original = savedFiles(dir);
  const { directory } = ensureUpdateBackup(dir);
  const db = new DatabaseSync(path.join(directory, 'members.db'), { readOnly: true });
  try { assert.equal(db.prepare('SELECT COUNT(*) n FROM members').get().n, 2); }
  finally { db.close(); }
  assert.deepEqual(savedFiles(dir), original);
});
