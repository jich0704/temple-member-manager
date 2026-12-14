const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const version = 'mdb-participant-v1';
const databases = ['members.db', 'sms-history.db'];
// -shm은 SQLite가 다시 만드는 색인이다. MDB 원본이나 설정에 들어 있는 외부 경로는 열지 않는다.
const files = [
  'owner', 'members.json', 'settings.json', 'auto-sms-log.json', 'sms-history.json',
  ...databases.flatMap(name => [name, name + '-wal', name + '-journal']),
];
const info = file => fs.lstatSync(file, { throwIfNoEntry: false });

function checksum(file) {
  const fd = fs.openSync(file, 'r');
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(256 * 1024);
  try {
    let n;
    while ((n = fs.readSync(fd, buffer, 0, buffer.length, null))) hash.update(buffer.subarray(0, n));
    return hash.digest('hex');
  } finally {
    fs.closeSync(fd);
  }
}

function snapshot(directory) {
  const result = {};
  for (const name of files) {
    const file = path.join(directory, name);
    const stat = info(file);
    if (!stat) continue;
    if (!stat.isFile()) throw new Error('백업 대상 파일의 형식을 확인해 주세요.');
    result[name] = checksum(file);
  }
  if (!Object.keys(result).some(name => name !== 'owner')) throw new Error('백업할 기존 자료를 찾지 못했습니다.');
  for (const name of databases) {
    if (!result[name] && (result[name + '-wal'] || result[name + '-journal'])) {
      throw new Error('백업할 데이터베이스의 본 파일이 없습니다.');
    }
  }
  return result;
}

// SQLite는 손상된 프레임 앞까지만 복구해도 integrity_check를 통과할 수 있다.
// WAL 재사용 시에는 끝에 이전 세대의 프레임이 남으므로 크기만으로 판단하지 않는다.
function checkWal(db, file, size) {
  const invalid = new Error('백업할 WAL을 확인할 수 없습니다.');
  const page = db.prepare('PRAGMA page_size').get().page_size;
  const frame = 24 + page;
  const { busy, log, checkpointed } = db.prepare('PRAGMA wal_checkpoint(PASSIVE)').get();
  if (size < 32 || (size - 32) % frame || busy || log < 0 || checkpointed !== log ||
      (size > 32 && !log)) throw invalid;
  const fd = fs.openSync(file, 'r');
  try {
    const header = Buffer.alloc(32);
    if (fs.readSync(fd, header, 0, 32, 0) !== 32 || header.readUInt32BE(8) !== page ||
        ![0x377f0682, 0x377f0683].includes(header.readUInt32BE(0))) throw invalid;
    const next = 32 + log * frame;
    if (next < size) {
      const salt = Buffer.alloc(8);
      if (fs.readSync(fd, salt, 0, 8, next + 8) !== 8) throw invalid;
      // WAL 재사용 시 첫 salt는 1씩 증가하고 두 번째는 다시 생성된다.
      // 현재 세대의 salt 한쪽만 망가진 경우를 오래된 프레임으로 잘못 넘기지 않는다.
      const age = (header.readUInt32BE(16) - salt.readUInt32BE(0)) >>> 0;
      if (!age || age > header.readUInt32BE(12) || salt.readUInt32BE(4) === header.readUInt32BE(20)) throw invalid;
    }
  } finally {
    fs.closeSync(fd);
  }
}

// 원본 DB에 연결하지 않는다. 사본에서만 미완료 트랜잭션을 복구하고 WAL을 본 파일에 합친다.
function prepareCopy(stage, name) {
  const file = path.join(stage, name);
  if (name === 'owner') {
    if (!/^[a-f0-9]{64}$/.test(fs.readFileSync(file, 'utf8'))) throw new Error('사찰 정보가 올바르지 않습니다.');
  } else if (name.endsWith('.json')) {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) !== (name === 'sms-history.json')) {
      throw new Error('백업할 설정 또는 문자 기록의 형식이 올바르지 않습니다.');
    }
  } else if (databases.includes(name)) {
    if (!fs.statSync(file).size) throw new Error('백업할 데이터베이스가 비어 있습니다.');
    const walSize = info(file + '-wal')?.size || 0;
    const db = new DatabaseSync(file);
    try {
      const table = name === 'members.db' ? 'members' : 'history';
      if (walSize) checkWal(db, file + '-wal', walSize);
      if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table) ||
          db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get().busy ||
          db.prepare('PRAGMA journal_mode = DELETE').get().journal_mode !== 'delete' ||
          db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') {
        throw new Error('복사한 데이터베이스의 무결성 검사에 실패했습니다.');
      }
    } finally {
      db.close();
    }
  }
}

function verify(directory, cwd) {
  const manifest = path.join(directory, 'manifest.json');
  if (!info(directory)?.isDirectory() || !info(manifest)?.isFile()) throw new Error('업데이트 백업이 누락되었습니다.');
  const saved = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  const actual = snapshot(directory);
  const owner = path.join(cwd, 'owner');
  const currentOwner = info(owner);
  if (saved?.version !== version || JSON.stringify(saved.checksums) !== JSON.stringify(actual) ||
      (currentOwner ? !currentOwner.isFile() || checksum(owner) !== actual.owner : actual.owner)) {
    throw new Error('업데이트 백업의 파일 또는 소유 사찰이 일치하지 않습니다.');
  }
}

// 정정 직전에는 기존 백업만 검사한다. 마이그레이션이 끝난 현재 자료로 새 백업을 만들지 않는다.
function verifyUpdateBackup(cwd) {
  const parent = path.join(cwd, 'update-backups');
  try {
    if (!info(cwd)?.isDirectory() || !info(parent)?.isDirectory()) throw new Error('백업 위치를 확인해 주세요.');
    verify(path.join(parent, version), cwd);
    return true;
  } catch (cause) {
    throw new Error('업데이트 백업을 확인하지 못해 자동 정정을 중단했습니다. 기존 백업을 확인해 주세요.', { cause });
  }
}

function ensureUpdateBackup(cwd) {
  const parent = path.join(cwd, 'update-backups');
  const directory = path.join(parent, version);
  let stage;
  try {
    if (!info(cwd)?.isDirectory()) throw new Error('사찰 저장소를 확인해 주세요.');
    if (!info(parent)) fs.mkdirSync(parent, { mode: 0o700 });
    if (!info(parent).isDirectory()) throw new Error('백업 위치를 확인해 주세요.');
    if (info(directory)) {
      verify(directory, cwd);
      return { directory, created: false };
    }

    const before = snapshot(cwd);
    stage = fs.mkdtempSync(path.join(parent, '.preparing-'));
    for (const name of Object.keys(before)) {
      const dest = path.join(stage, name);
      fs.copyFileSync(path.join(cwd, name), dest, fs.constants.COPYFILE_EXCL);
      if (checksum(dest) !== before[name]) throw new Error('복사 중 데이터가 변경되었습니다.');
    }
    for (const name of Object.keys(before)) prepareCopy(stage, name);
    const checksums = snapshot(stage);
    if (databases.some(name => checksums[name + '-wal'] || checksums[name + '-journal'])) {
      throw new Error('백업 데이터베이스에 반영하지 못한 변경 내역이 있습니다.');
    }
    fs.writeFileSync(path.join(stage, 'manifest.json'), JSON.stringify({
      version, createdAt: new Date().toISOString(), checksums,
    }), { flag: 'wx', flush: true, mode: 0o600 });
    verify(stage, cwd);
    if (JSON.stringify(before) !== JSON.stringify(snapshot(cwd))) throw new Error('백업 도중 기존 자료가 바뀌었습니다.');
    fs.renameSync(stage, directory);
    return { directory, created: true };
  } catch (cause) {
    if (stage) {
      // 이번 시도에서 만든 임시 파일만 정리한다. 완성된 백업은 손상된 경우에도 덮어쓰지 않는다.
      for (const name of [...files, 'members.db-shm', 'sms-history.db-shm', 'manifest.json']) {
        try { fs.rmSync(path.join(stage, name), { force: true }); } catch {}
      }
      try { fs.rmdirSync(stage); } catch {}
    }
    throw new Error('업데이트 백업을 확인하지 못해 자동 정정을 중단했습니다. 저장 공간과 기존 자료를 확인해 주세요.', { cause });
  }
}

module.exports = { ensureUpdateBackup, verifyUpdateBackup };
