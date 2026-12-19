const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { ensureUpdateBackup } = require('./updateBackup.cjs');

const legacyFiles = [
  'members.db', 'members.db-wal', 'members.db-journal',
  'members.json', 'settings.json', 'auto-sms-log.json', 'sms-history.json',
  'sms-history.db', 'sms-history.db-wal', 'sms-history.db-journal',
];

function readLegacyWindowState(root) {
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(root, 'settings.json'), 'utf8')).windowState;
    if (!saved || typeof saved !== 'object') return;
    const { x, y, width, height, isMaximized } = saved;
    return { x, y, width, height, isMaximized: isMaximized !== false };
  } catch {
    // 이전 창 위치를 읽지 못해도 로그인과 사찰 선택은 가능해야 한다.
    return undefined;
  }
}

// 기존 owner 단일 표식 저장소는 읽기만 한다. 새로 만드는 복사본에만 DB 표식을 추가한다.
const OWNER_KEY = 'templeOwnerV1';
function checkDatabaseOwner(db, owner) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='sync_meta'").get()) return;
  const stored = db.prepare('SELECT value FROM sync_meta WHERE key = ?').get(OWNER_KEY);
  if (stored && stored.value !== owner) {
    throw new Error('owner 파일과 회원 DB의 소유 사찰이 다릅니다. 같은 백업의 자료인지 확인해 주세요.');
  }
}

function readOwner(directory) {
  const file = path.join(directory, 'owner');
  const value = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (!/^[a-f0-9]{64}$/.test(value)) {
    throw new Error('저장소의 소유 사찰 정보를 읽을 수 없습니다. 기존 자료와 함께 보관한 owner 파일을 확인해 주세요.');
  }
  const database = path.join(directory, 'members.db');
  if (!fs.statSync(database).size) throw new Error('회원 DB가 비어 있습니다. 기존 폴더를 확인해 주세요.');
  const db = new DatabaseSync(database, { readOnly: true });
  try {
    checkDatabaseOwner(db, value);
  } finally {
    db.close();
  }
  return value;
}

// 한 번도 회원을 저장하지 않은 빈 저장소에 한해서만 최초 선택을 바로잡을 수 있다.
// 나중에 모든 회원을 지운 명단은 비어 있더라도 이전 자료로 되돌리지 않는다.
function neverPopulated(directory, checkIntegrity = false) {
  const db = new DatabaseSync(path.join(directory, 'members.db'), { readOnly: true });
  try {
    if (checkIntegrity && db.prepare('PRAGMA quick_check').get().quick_check !== 'ok') return false;
    return !db.prepare('SELECT 1 FROM members LIMIT 1').get()
      && !db.prepare("SELECT 1 FROM sqlite_sequence WHERE name='members' AND seq>0").get();
  } finally {
    db.close();
  }
}

// 이전 버전에는 소유 사찰 정보가 없다. 한 번 확인한 자료는 한 사찰에만 연결한다.
// imported 폴더와 소유자 표식을 한 번에 공개해 복사 도중 앱이 종료돼도 재시도가 가능하다.
function locateStorage(root, templeId, local = false) {
  if (typeof templeId !== 'string' || !templeId.trim()) throw new Error('사찰 ID가 없습니다.');
  const key = createHash('sha256').update(templeId).digest('hex');
  const parent = path.join(root, local ? 'local-profiles' : 'temples');
  const imported = path.join(parent, 'imported');
  const fresh = path.join(parent, key);
  const archive = path.join(parent, 'before-import-' + key);
  let directory = fresh;
  const hasImport = fs.existsSync(imported);
  const hasLegacy = !local && !hasImport && legacyFiles.some(file => fs.existsSync(path.join(root, file)));
  // 빈 폴더를 보관하고 복사본을 공개하기 직전에 앱이 종료된 경우만 복원한다.
  // 복사본이 이미 공개된 경우에는 백업을 건드리지 않는다.
  if (!fs.existsSync(fresh) && !hasImport && fs.existsSync(archive)) {
    if (!hasLegacy || !fs.lstatSync(archive).isDirectory() || readOwner(archive) !== key ||
        !neverPopulated(archive, true)) {
      throw new Error('보관한 빈 저장소의 소유 사찰이나 상태를 확인할 수 없습니다. before-import 폴더를 확인해 주세요.');
    }
    fs.renameSync(archive, fresh);
  }
  // 별도 사찰 폴더는 다른 사찰의 owner 파일에 의존하지 않는다.
  if (!fs.existsSync(fresh) && hasImport && readOwner(imported) === key) directory = imported;
  const exists = fs.existsSync(directory);
  if (!exists && fs.existsSync(archive)) {
    throw new Error('이전 자료 연결이 완료되지 않았습니다. before-import 폴더와 기존 자료를 확인해 주세요.');
  }
  if (exists && directory === fresh && readOwner(directory) !== key) {
    throw new Error('사찰 저장소를 확인할 수 없습니다. 기존 폴더를 확인해 주세요.');
  }
  const needsChoice = hasLegacy && (!exists || neverPopulated(directory));
  return { directory, imported, archive, key, parent, exists, needsChoice };
}

function snapshot(root) {
  return legacyFiles.flatMap(name => {
    const info = fs.lstatSync(path.join(root, name), { throwIfNoEntry: false });
    if (info && !info.isFile()) throw new Error('이전 자료의 파일 형식을 확인해 주세요.');
    return info ? [{ name, size: info.size, modified: info.mtimeMs, ino: info.ino }] : [];
  });
}

// SQLite가 WAL을 정리하기 전의 사본과 공개 직전의 원본을 비교한다.
// 파일 목록과 크기는 별도로 비교하며, 대용량 DB도 한 번에 메모리에 올리지 않는다.
function legacyDigest(root, files) {
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(256 * 1024);
  for (const { name } of files) {
    const fd = fs.openSync(path.join(root, name), 'r');
    try {
      let n;
      while ((n = fs.readSync(fd, buffer, 0, buffer.length, null))) hash.update(buffer.subarray(0, n));
    } finally { fs.closeSync(fd); }
  }
  return hash.digest('hex');
}

function copyLegacy(root, stage) {
  const files = snapshot(root);
  const changed = () => new Error('복사 중 기존 데이터가 변경됐습니다. 이전 앱을 종료한 뒤 다시 시도해 주세요.');
  const metadataMatches = () => JSON.stringify(files) === JSON.stringify(snapshot(root));
  const hasDb = files.some(file => file.name === 'members.db' && file.size > 0);
  if (!hasDb && files.some(file => file.name.startsWith('members.db'))) {
    throw new Error('기존 회원 DB가 손상되었거나 파일이 누락되었습니다.');
  }
  for (const { name } of files) {
    const dest = path.join(stage, name);
    fs.copyFileSync(path.join(root, name), dest, fs.constants.COPYFILE_EXCL);
    if (name.endsWith('.json')) {
      const value = JSON.parse(fs.readFileSync(dest, 'utf8'));
      if (!value || typeof value !== 'object' || Array.isArray(value) !== (name === 'sms-history.json')) {
        throw new Error(name + ' 형식을 확인해 주세요.');
      }
    }
  }
  if (!metadataMatches()) throw changed();
  const copied = legacyDigest(stage, files);
  const verifySource = () => {
    if (!metadataMatches() || legacyDigest(root, files) !== copied || !metadataMatches()) throw changed();
  };
  // WAL은 SQLite가 사본을 처음 여는 순간 정리될 수 있으므로 그 전에 백업·검증한다.
  ensureUpdateBackup(stage);
  if (!hasDb) return { expected: null, verifySource };
  // 원본은 열지 않는다. 복사한 WAL을 복구한 뒤 행 수와 DB 무결성을 검사한다.
  const db = new DatabaseSync(path.join(stage, 'members.db'));
  try {
    if (db.prepare('PRAGMA quick_check').get().quick_check !== 'ok') {
      throw new Error('회원 DB 무결성 검사에 실패했습니다.');
    }
    return { expected: db.prepare('SELECT COUNT(*) AS n FROM members').get().n, verifySource };
  } finally {
    db.close();
  }
}

function prepareStorage(root, templeId, local, choice, initialize) {
  const location = locateStorage(root, templeId, local);
  if (location.exists && choice !== 'copy') return location.directory;
  if (location.needsChoice && choice !== 'copy' && choice !== 'empty') {
    throw new Error('이전 자료의 소유 사찰을 확인해 주세요.');
  }
  const copy = choice === 'copy';
  if (copy && !location.needsChoice) throw new Error('이전 자료를 중복 복사할 수 없습니다.');
  const destination = copy ? location.imported : location.directory;
  fs.mkdirSync(location.parent, { recursive: true });
  const stage = fs.mkdtempSync(path.join(location.parent, '.preparing-'));
  try {
    fs.writeFileSync(path.join(stage, 'owner'), location.key, { flag: 'wx', flush: true });
    const legacy = copy ? copyLegacy(root, stage) : null;
    const expected = legacy?.expected ?? null;
    // 기존 SQLite가 비어 있더라도 과거 members.json의 삭제된 명단을 되살리지 않는다.
    initialize(stage, copy && expected === null, copy);
    const db = new DatabaseSync(path.join(stage, 'members.db'));
    try {
      const actual = db.prepare('SELECT COUNT(*) AS n FROM members').get().n;
      if (expected !== null && expected !== actual) throw new Error('복사한 회원 수가 일치하지 않습니다.');
      db.prepare('INSERT OR IGNORE INTO sync_meta (key, value) VALUES (?, ?)').run(OWNER_KEY, location.key);
      checkDatabaseOwner(db, location.key);
    } finally {
      db.close();
    }
    if (location.exists) {
      // 재선택 시 설정·문자 이력 등이 남은 빈 폴더 전체를 보관한다. 원본과 병합하지 않는다.
      if (fs.existsSync(location.archive)) throw new Error('기존 보관 폴더가 있어 복사를 중단했습니다.');
      if (readOwner(location.directory) !== location.key || !neverPopulated(location.directory, true)) {
        throw new Error('복사 중 사찰 명단이 변경되어 기존 명단을 유지했습니다.');
      }
      fs.renameSync(location.directory, location.archive);
    }
    try {
      legacy?.verifySource();
      fs.renameSync(stage, destination);
    } catch (error) {
      if (location.exists) fs.renameSync(location.archive, location.directory);
      throw error;
    }
    return destination;
  } catch (error) {
    // 원본 및 완성된 사찰 폴더는 삭제 대상이 아니다.
    fs.rmSync(stage, { recursive: true, force: true });
    throw error;
  }
}

// Keep 1.0.7's existing storage (including unclaimed backups) in its original project.
// A new deployment must never offer another project's legacy files for import.
function projectStorageRoot(root, projectId) {
  if (projectId === 'temple-member-manager') return root;
  if (!projectId || typeof projectId !== 'string') throw Error('Firebase 프로젝트를 확인해 주세요.');
  return path.join(root, 'projects', createHash('sha256').update(projectId).digest('hex'));
}

module.exports = { locateStorage, prepareStorage, readLegacyWindowState, projectStorageRoot };
