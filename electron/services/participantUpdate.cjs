const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { ensureUpdateBackup, verifyUpdateBackup } = require('./updateBackup.cjs');

const key = 'mdbParticipantCheckV1';
const none = { state: 'none', message: '', backup: false, corrected: 0 };
const mismatch = '연결된 MDB와 기존 명단의 신청 정보를 대조할 수 없습니다. 같은 사찰의 원본 파일인지 확인해 주세요.';
class Hold extends Error {}

// 기존 프로필은 저장소 초기화나 인덱스 재계산보다 먼저 백업한다.
// 새 계정은 생성 시 표식을 남기므로 첫 로그인 이후에도 기존 사용자로 오인하지 않는다.
function prepareUpdate(cwd) {
  const db = new DatabaseSync(path.join(cwd, 'members.db'), { readOnly: true });
  let saved;
  try {
    if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='sync_meta'").get()) {
      saved = db.prepare('SELECT value FROM sync_meta WHERE key=?').get(key)?.value;
    }
  } finally { db.close(); }
  if (saved !== undefined && saved !== 'pending') {
    const status = JSON.parse(saved);
    if (!['done', 'none'].includes(status?.state)) throw new Error('업데이트 검사 기록을 확인해 주세요.');
    return status;
  }
  // 보류 상태에서는 백업을 다시 만들지 않는다. 다시 로그인해도 명단은 볼 수
  // 있도록 실제 검증은 run 및 명단 변경 직전에 시행한다.
  if (saved !== 'pending') ensureUpdateBackup(cwd);
  return { state: 'checking', message: '기존 명단을 백업했습니다. MDB 동참자를 대조하고 있습니다.', backup: true, corrected: 0 };
}

function fileStamp(file) {
  try {
    const s = fs.statSync(file, { bigint: true });
    if (s.isFile() && s.size > 0n) return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join('/');
  } catch { /* 경로나 암호 등은 상태 메시지에 넣지 않는다. */ }
  throw new Hold('연결된 MDB를 읽을 수 없습니다. 원본 파일 위치와 접근 권한을 확인해 주세요.');
}

const text = v => String(v ?? '').trim();
const positive = v => Number.isSafeInteger(v) && v > 0;
const nonnegative = v => Number.isSafeInteger(v) && v >= 0;

function scanner(db) {
  db.exec(`CREATE TEMP TABLE checked_participants (
    source_key TEXT PRIMARY KEY, participant INTEGER, receipt INTEGER, member INTEGER,
    location INTEGER, hall TEXT, lamp TEXT, name TEXT, removed INTEGER, inactive INTEGER
  ) WITHOUT ROWID`);
  const insert = db.prepare('INSERT INTO checked_participants VALUES (?,?,?,?,?,?,?,?,?,?)');
  let count = 0;
  let hasFlag;
  return {
    stage(rows) {
      if (!Array.isArray(rows)) throw new Hold(mismatch);
      db.exec('BEGIN');
      try {
        for (const row of rows) {
          const id = row?.mdbReceiveMemberId;
          const flag = row?.mdbParticipantDeleted;
          if (!positive(id) || !nonnegative(row.mdbReceiveId) || !nonnegative(row.mdbMemberId) ||
              !nonnegative(row.mdbLocId) || typeof row.mdbDeleted !== 'boolean' ||
              (flag !== null && typeof flag !== 'boolean') || (flag && !row.mdbDeleted) ||
              (count && hasFlag !== (flag !== null))) throw new Hold(mismatch);
          hasFlag = flag !== null;
          insert.run('mdb:receive-member:' + id, id, row.mdbReceiveId, row.mdbMemberId, row.mdbLocId,
            text(row['위치명']), text(row['인등번호']), text(row['동참자']), Number(flag), Number(row.mdbDeleted));
          count++;
        }
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    compare(total) {
      if (!count || count !== total) throw new Hold('MDB가 비어 있거나 조회 건수가 맞지 않습니다. 원본 파일을 확인해 주세요.');
      const query = db.prepare(`
        SELECT m.id, m.data_json, c.* FROM members m
        LEFT JOIN checked_participants c ON c.source_key=m.source_key
        WHERE m.deleted=0 AND m.source='mdb'`);
      let active = 0;
      let corrected = 0;
      let matched = false;
      for (const row of query.iterate()) {
        const old = JSON.parse(row.data_json);
        // 구버전은 실제 인등번호가 없을 때 신청 번호를 대신 저장했다.
        const lamp = text(old['인등번호']);
        const oldFallback = !row.lamp && old.mdbHasLampNumber == null && lamp === String(row.participant);
        if (!row.participant || (old.sourceKey && old.sourceKey !== row.source_key) ||
            old.mdbReceiveMemberId !== row.participant ||
            old.mdbReceiveId !== row.receipt || old.mdbMemberId !== row.member) throw new Hold(mismatch);
        // 정상 신청의 이름·자리 변경은 기존 증분 동기화가 처리한다.
        // 삭제 후보와 회원번호가 없는 신청은 같은 사람·자리인지도 확인한다.
        const sameName = text(old['동참자']) === row.name;
        const sameSeat = old.mdbLocId === row.location && text(old['위치명']) === row.hall &&
          (lamp === row.lamp || oldFallback);
        if ((row.removed || !row.member || !row.receipt) && (!sameName || !sameSeat)) throw new Hold(mismatch);
        if (row.inactive && !row.removed) {
          throw new Hold('접수 또는 회원이 삭제된 신청이 남아 있습니다. 명단을 유지했으니 원본을 확인하고 전체 동기화해 주세요.');
        }
        // 다른 사찰의 자동 번호가 같아도 이름과 자리까지 일치하는 근거가 필요하다.
        const identifiable = Boolean(row.name || (row.hall && row.lamp));
        if (sameName && sameSeat && identifiable) matched = true;
        if (!row.inactive) active++;
        if (row.removed) {
          if (!identifiable || !positive(row.receipt) || (!row.member && !row.name)) throw new Hold(mismatch);
          corrected++;
        }
      }
      if (!active) throw new Hold('현재 MDB 명단 전체가 삭제 대상으로 나와 정정하지 않았습니다. 원본 파일을 확인해 주세요.');
      if (!matched) throw new Hold(mismatch);
      return { corrected, hasFlag };
    },
  };
}

// 정정한 행은 별도 표에 원형 그대로 보관한다. 직전 명단과 명패 연결은 교체하지 않는다.
function archiveRemoved(db, count) {
  if (!count) return;
  // 복원 후 다시 검사할 때도 이전 보관 행은 유지한다. 이번에 대조한 키만 대상으로 삼는다.
  db.exec('CREATE TABLE IF NOT EXISTS corrected_participants_v1 AS SELECT * FROM members WHERE 0');
  const target = `FROM members WHERE source='mdb' AND deleted=0 AND
    source_key IN (SELECT source_key FROM checked_participants WHERE removed=1)`;
  const archived = db.prepare('INSERT INTO corrected_participants_v1 SELECT * ' + target).run().changes;
  const logged = db.prepare(`INSERT INTO mdb_sync_logs(type,source_key,name,details_json)
    SELECT 'delete',source_key,name,data_json ${target}`).run().changes;
  if (archived !== count || logged !== count) throw new Hold(mismatch);
  if (db.prepare('DELETE ' + target).run().changes !== count) throw new Hold(mismatch);
}

function done(message, corrected = 0) {
  return { state: 'done', backup: true, checkedAt: new Date().toISOString(), message, corrected };
}

function createParticipantUpdate(repository, initial, autoPaused = false) {
  let status = initial;
  const cwd = path.dirname(repository.dbPath);
  const pending = () => status.state === 'checking' || status.state === 'waiting';
  const save = result => {
    repository.setMeta(key, JSON.stringify(result));
    status = result;
  };
  if (pending() && repository.getMeta(key) !== 'pending') repository.setMeta(key, 'pending');
  function verify() {
    try { verifyUpdateBackup(cwd); }
    catch {
      const message = '업데이트 백업이 누락되었거나 손상되었습니다. 백업과 저장 공간을 확인해 주세요.';
      status = { ...status, state: 'waiting', backup: false, message };
      throw new Hold(message);
    }
  }

  return {
    status: () => (typeof autoPaused === 'function' ? autoPaused() : autoPaused) ? { ...status, autoPaused: true } : { ...status },
    pending,
    verifyRestoreBackup: () => verifyUpdateBackup(cwd),
    beforeChange() {
      if (!pending()) return;
      if (status.state === 'checking') throw new Hold('업데이트 검사가 끝난 뒤 명단을 변경해 주세요.');
      verify();
    },
    replaced(restored = false) {
      if (restored && repository.getMeta('restoreNeedsMdbCheckV1') === '1') {
        status = { state: 'waiting', backup: true, corrected: 0, needsConnection: true,
          message: '복원한 명단에 미검증 MDB 신청이 있습니다. 원본을 확인하고 MDB 연동에서 전체 동기화해 주세요.' };
        return;
      }
      if (pending()) save(done('명단을 직접 변경해 이전 명단의 자동 정정을 종료했습니다. 업데이트 백업은 유지됩니다.'));
    },
    async run(config, read, current, pauseDetection) {
      if (!pending()) return;
      status = { ...status, state: 'checking', needsConnection: false, message: '백업한 명단과 MDB의 동참자 정보를 대조하고 있습니다.' };
      let db;
      try {
        verify();
        status.backup = true;
        db = new DatabaseSync(repository.dbPath);
        if (!db.prepare("SELECT 1 FROM members WHERE source='mdb' AND deleted=0 LIMIT 1").get()) {
          // 구버전이 파일 선택만으로 저장한 감시 설정으로 엑셀에 MDB 행을 섞지 않는다.
          if (config?.enabled) pauseDetection();
          save(done('기존 자료를 백업했습니다. 검사할 MDB 신청이 없습니다.' +
            (config?.enabled ? ' 기존 명단 보호를 위해 MDB 자동 감지를 껐습니다.' : '')));
          return;
        }
        if (!config?.filePath) {
          status.needsConnection = true;
          throw new Hold('기존 MDB 명단의 연결 정보가 없습니다. MDB 연동에서 원본을 선택하고 전체 동기화해 주세요.');
        }
        const stamp = fileStamp(config.filePath);
        const revision = repository.getRosterRevision();
        const scan = scanner(db);
        const total = await read(config, scan.stage);
        if (!current()) throw new Hold('로그인 또는 MDB 연결이 변경되어 검사를 중단했습니다. 다시 검사해 주세요.');
        verify();

        db.exec('BEGIN IMMEDIATE');
        try {
          const now = repository.getRosterRevision();
          if (now.external !== revision.external || now.local !== revision.local ||
              db.prepare('SELECT value FROM sync_meta WHERE key=?').get(key)?.value !== 'pending') {
            throw new Hold('검사 중 명단이 변경되었습니다. 다시 검사해 주세요.');
          }
          const { corrected, hasFlag } = scan.compare(total);
          archiveRemoved(db, corrected);
          const result = done(!hasFlag ? '이 MDB 형식에는 개별 삭제 표시가 없습니다. 기존 명단을 유지했습니다.'
            : corrected ? '삭제된 동참자 ' + corrected.toLocaleString() + '건을 명단에서 제외하고 별도로 보관했습니다.'
              : '기존 명단에 남아 있는 개별 삭제 신청이 없습니다.', corrected);
          db.prepare('UPDATE sync_meta SET value=? WHERE key=?').run(JSON.stringify(result), key);
          if (!current() || fileStamp(config.filePath) !== stamp) {
            throw new Hold('검사 중 MDB가 변경되었습니다. 저장이 끝난 뒤 다시 검사해 주세요.');
          }
          db.exec('COMMIT');
          status = result;
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
      } catch (error) {
        status = { ...status, state: 'waiting', message: error instanceof Hold ? error.message
          : 'MDB 검사를 완료하지 못했습니다. 파일 연결과 암호, 저장 공간을 확인한 뒤 다시 검사해 주세요.' };
      } finally { db?.close(); }
    },
  };
}

module.exports = { key, none, prepareUpdate, createParticipantUpdate };
