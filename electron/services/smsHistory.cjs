const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { historyKey } = require('./smsPolicy.cjs');

const phoneOf = target => String(target?.phone || '').replace(/\D/g, '');
const nameOf = target => String(target?.name || '').trim();

function recordRecipients(update, item) {
  const status = item.deliveryStatus || (item.success ? 'success' : 'failed');
  if (!item.date || item.successCount === 0 || !['success', 'partial'].includes(status)) return;
  const targets = item.targets || [];
  const failed = new Set((item.failedTargets || []).map(phoneOf));
  // 집계와 명단이 모두 일치하고 실패 번호가 한 행에만 대응할 때만 개별 접수를 기록한다.
  if (status === 'partial') {
    if (!item.failedCount || failed.size !== item.failedCount || failed.has('') ||
        item.failedTargets.length !== failed.size || item.successCount + item.failedCount !== targets.length) return;
    const occurrences = new Map();
    for (const target of targets) {
      const phone = phoneOf(target);
      if (!phone) return;
      occurrences.set(phone, (occurrences.get(phone) || 0) + 1);
    }
    for (const phone of failed) if (occurrences.get(phone) !== 1) return;
  } else if (failed.size || item.failedCount || (item.successCount != null && item.successCount !== targets.length)) return;
  for (const target of targets) {
    const phone = phoneOf(target);
    if (!phone || failed.has(phone)) continue;
    update.run(phone, nameOf(target), target.memberIndex || 0, target.memberKey || '', item.date);
  }
}

const createRecent = `
  CREATE TABLE recent (phone TEXT, name TEXT, member INTEGER, identity TEXT, sent TEXT NOT NULL,
    PRIMARY KEY(phone, name, member, identity)) WITHOUT ROWID;
`;
function recipientWriter(db) {
  return db.prepare(`INSERT INTO recent VALUES (?,?,?,?,?)
    ON CONFLICT(phone,name,member,identity) DO UPDATE SET sent = MAX(sent,excluded.sent)`);
}

// 경로를 발송을 시작한 사찰에 고정한다. 로그아웃 뒤 도착한 응답도 같은 DB에 기록한다.
module.exports = function createSmsHistory(app, displayHistory) {
  const dir = app.getPath('userData');
  const legacy = path.join(dir, 'sms-history.json');
  const file = path.join(dir, 'sms-history.db');

  function open(work) {
    const db = new DatabaseSync(file);
    try {
      db.exec('PRAGMA busy_timeout=5000');
      const version = db.prepare('PRAGMA user_version').get().user_version;
      if (!version) {
        db.exec(`
          BEGIN IMMEDIATE;
          CREATE TABLE history (seq INTEGER PRIMARY KEY, accepted INTEGER NOT NULL, payload TEXT NOT NULL);
          CREATE INDEX history_filter ON history(accepted, seq);
          ${createRecent}
        `);
        if (fs.existsSync(legacy)) {
          const items = JSON.parse(fs.readFileSync(legacy, 'utf8'));
          if (!Array.isArray(items)) throw new Error('기존 문자 이력 형식이 올바르지 않습니다.');
          // 기존 JSON은 최신 순이다. 원본과 중복된 과거 ID도 보존한다.
          const append = writer(db);
          for (let i = items.length - 1; i >= 0; i--) append(items[i]);
        }
        db.exec('PRAGMA user_version=2; COMMIT');
      } else if (version === 1) {
        // 이전 집계의 모호한 부분 실패를 바로잡는다. 원본 history와 JSON은 수정하지 않는다.
        db.exec('BEGIN IMMEDIATE; DROP TABLE recent; ' + createRecent);
        const update = recipientWriter(db);
        for (const row of db.prepare('SELECT payload FROM history').iterate()) {
          recordRecipients(update, displayHistory(JSON.parse(row.payload)));
        }
        db.exec('PRAGMA user_version=2; COMMIT');
      }
      return work(db);
    } finally {
      // 오류 시 SQLite가 커밋되지 않은 가져오기/저장을 함께 롤백한다.
      db.close();
    }
  }

  function writer(db) {
    const insert = db.prepare('INSERT INTO history(accepted,payload) VALUES (?,?)');
    const update = recipientWriter(db);
    return raw => {
      const item = displayHistory(raw);
      const success = item.deliveryStatus ? item.deliveryStatus === 'success' : item.success;
      insert.run(success ? 1 : 0, JSON.stringify(raw));
      recordRecipients(update, item);
    };
  }

  function saveSmsHistory(item) {
    try {
      open(db => {
        db.exec('BEGIN IMMEDIATE');
        writer(db)(item);
        db.exec('COMMIT');
      });
      return true;
    } catch (error) {
      console.error('문자 발송 이력 저장 실패', error.code);
      app.historyWriteFailed?.();
      return false;
    }
  }

  function getSmsHistory(options) {
    return open(db => {
      if (Array.isArray(options?.latest)) {
        const select = db.prepare(`SELECT MAX(sent) AS date FROM recent WHERE phone=? AND name=? AND (
          (identity != '' AND identity=?) OR
          (identity = '' AND member != 0 AND member=?) OR
          (identity = '' AND member=0 AND ?='')
        )`);
        return options.latest.map(target => {
          const key = historyKey(target);
          return select.get(phoneOf(target), nameOf(target), key, target.index || 0, key).date;
        });
      }
      if (!options) {
        return db.prepare('SELECT payload FROM history ORDER BY seq DESC').all()
          .map(row => displayHistory(JSON.parse(row.payload)));
      }
      const where = options.filter === 'success' ? 'WHERE accepted=1' : options.filter === 'fail' ? 'WHERE accepted=0' : '';
      const totalCount = db.prepare('SELECT COUNT(*) AS n FROM history ' + where).get().n;
      const limit = Math.min(50, Math.max(1, Math.trunc(options.limit) || 10));
      const page = Math.max(1, Math.min(Math.ceil(totalCount / limit), Math.trunc(options.page) || 1));
      const items = db.prepare('SELECT seq,payload FROM history ' + where + ' ORDER BY seq DESC LIMIT ? OFFSET ?')
        .all(limit, (page - 1) * limit).map(row => {
          const item = displayHistory(JSON.parse(row.payload));
          // 제공사의 전체 응답(메시지 목록 등)은 디스크에만 둔다.
          const cost = item.result?.groupInfo?.cost || item.result?.cost;
          return { ...item, id: String(row.seq), result: cost ? { cost } : undefined };
        });
      return { items, totalCount, page };
    });
  }

  function clearSmsHistory() {
    return open(db => {
      db.exec('BEGIN IMMEDIATE; DELETE FROM history; DELETE FROM recent; COMMIT');
      return true;
    });
  }

  return { saveSmsHistory, getSmsHistory, clearSmsHistory, closeHistory() {} };
};
