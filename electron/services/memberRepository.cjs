const fs = require('fs');
const path = require('path');
const { randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const phoneDigits = "replace(replace(replace(replace(phone, '-', ''), ' ', ''), '(', ''), ')', '')";

function asText(value) {
  if (value === null || value === undefined) return '';
  return String(value);
}

function firstText(member, keys) {
  for (const key of keys) {
    const value = member[key];
    if (value !== null && value !== undefined && String(value).trim() !== '') {
      return String(value).trim();
    }
  }
  return '';
}

function isTruthyAccessValue(value) {
  return value === true || value === 1 || value === -1 || value === 'True' || value === 'true' || value === '1' || value === '-1';
}

function normalizeMembers(rawMembers) {
  if (Array.isArray(rawMembers)) return rawMembers.filter(Boolean);
  if (rawMembers && typeof rawMembers === 'object') return Object.values(rawMembers).filter(Boolean);
  return [];
}

function getSourceKey(member) {
  if (member.sourceKey) return asText(member.sourceKey);
  if (member.source === 'mdb' && member.mdbReceiveMemberId !== undefined && member.mdbReceiveMemberId !== null) {
    return `mdb:receive-member:${member.mdbReceiveMemberId}`;
  }
  return null;
}

function paymentMonth(member) {
  const primary = asText(member['최종납부월']).trim();
  const raw = !primary || primary === '-' ? asText(member['납부만료월']).trim() : primary;
  if (raw === '-') return '';
  const match = raw.match(/^(\d{4})[-./](\d{1,2})(?:[-./](\d{1,2}))?$/)
    || raw.match(/^(\d{4})(\d{2})(\d{2})?$/);
  if (!match) return raw;
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3] ?? 1);
  if (year < 1000 || month < 1 || month > 12 || day < 1 || day > new Date(year, month, 0).getDate()) return raw;
  return match[1] + '-' + match[2].padStart(2, '0');
}

function indexedMonth(member) {
  const month = paymentMonth(member);
  return !month || /^[1-9]\d{3}-(0[1-9]|1[012])$/.test(month) ? month : 'invalid';
}

function extractFields(member) {
  return {
    source: firstText(member, ['source']) || 'manual',
    sourceKey: getSourceKey(member),
    name: firstText(member, ['name', '동참자', '대주', '이름']),
    phone: firstText(member, ['phone', '휴대폰', '전화번호', '연락처']),
    locationName: firstText(member, ['위치명', '인등위치']),
    lastPaymentMonth: indexedMonth(member),
    updatedAt: firstText(member, ['mdbUpdatedAt', 'updatedAt']) || new Date().toISOString(),
  };
}

function createMemberRepository(userDataPath) {
  fs.mkdirSync(userDataPath, { recursive: true });
  const dbPath = path.join(userDataPath, 'members.db');
  const db = new DatabaseSync(dbPath);

  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS members (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source TEXT NOT NULL DEFAULT 'manual',
      source_key TEXT UNIQUE,
      data_json TEXT NOT NULL,
      name TEXT,
      phone TEXT,
      location_name TEXT,
      last_payment_month TEXT,
      updated_at TEXT,
      deleted INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      synced_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS sync_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mdb_sync_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      timestamp TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      type TEXT NOT NULL,
      source_key TEXT,
      name TEXT,
      details_json TEXT
    );

    CREATE TABLE IF NOT EXISTS mdb_sync_staging (
      sync_id TEXT NOT NULL,
      source_key TEXT NOT NULL,
      data_json TEXT NOT NULL,
      name TEXT,
      phone TEXT,
      location_name TEXT,
      last_payment_month TEXT,
      updated_at TEXT,
      PRIMARY KEY (sync_id, source_key)
    );

    CREATE INDEX IF NOT EXISTS idx_members_source ON members(source);
    CREATE INDEX IF NOT EXISTS idx_members_deleted ON members(deleted);
    CREATE INDEX IF NOT EXISTS idx_members_location ON members(location_name);
    CREATE INDEX IF NOT EXISTS idx_members_last_payment ON members(last_payment_month);
    CREATE INDEX IF NOT EXISTS idx_members_phone ON members(phone);
    CREATE INDEX IF NOT EXISTS idx_members_updated ON members(updated_at);
    CREATE INDEX IF NOT EXISTS idx_members_shindo_number ON members(CAST(json_extract(data_json, '$.신도번호') AS INTEGER));
    -- Keep substring matching, including household head, without parsing every
    -- member JSON. The leading fields match the default list order exactly.
    CREATE INDEX IF NOT EXISTS idx_member_page_v1 ON members(
      CAST(json_extract(data_json, '$.신도번호') AS INTEGER) DESC,
      json_extract(data_json, '$.신도번호') DESC, id DESC,
      location_name, last_payment_month, name, phone, json_extract(data_json, '$.대주'),
      ${phoneDigits}
    ) WHERE deleted = 0;
    CREATE INDEX IF NOT EXISTS idx_sync_logs_timestamp ON mdb_sync_logs(timestamp);
    CREATE INDEX IF NOT EXISTS idx_mdb_sync_staging_sync_id ON mdb_sync_staging(sync_id);
  `);

  const insertMember = db.prepare(`
    INSERT INTO members (id, source, source_key, data_json, name, phone, location_name, last_payment_month, updated_at, deleted, synced_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, CURRENT_TIMESTAMP)
  `);

  const insertMemberAuto = db.prepare(`
    INSERT INTO members (source, source_key, data_json, name, phone, location_name, last_payment_month, updated_at, deleted, synced_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, CURRENT_TIMESTAMP)
  `);

  const upsertBySourceKey = db.prepare(`
    INSERT INTO members (source, source_key, data_json, name, phone, location_name, last_payment_month, updated_at, deleted, synced_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, CURRENT_TIMESTAMP)
    ON CONFLICT(source_key) DO UPDATE SET
      data_json = excluded.data_json,
      name = excluded.name,
      phone = excluded.phone,
      location_name = excluded.location_name,
      last_payment_month = excluded.last_payment_month,
      updated_at = excluded.updated_at,
      deleted = 0,
      synced_at = CURRENT_TIMESTAMP
  `);

  const updateById = db.prepare(`
    UPDATE members
    SET source = ?, source_key = ?, data_json = ?, name = ?, phone = ?, location_name = ?, last_payment_month = ?, updated_at = ?, deleted = 0, synced_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `);

  const deleteById = db.prepare('DELETE FROM members WHERE id = ?');
  const deleteMdbBySourceKey = db.prepare('DELETE FROM members WHERE source_key = ?');
  const deleteAllMembers = db.prepare('DELETE FROM members');
  const deleteMdbMembers = db.prepare("DELETE FROM members WHERE source = 'mdb'");
  const loadAllRows = db.prepare('SELECT id, data_json FROM members WHERE deleted = 0 ORDER BY id DESC');
  const countRows = db.prepare('SELECT COUNT(*) AS count FROM members WHERE deleted = 0');
  const maxIdRow = db.prepare('SELECT COALESCE(MAX(id), 0) AS maxId FROM members');
  const findById = db.prepare('SELECT id, data_json FROM members WHERE id = ? AND deleted = 0');
  const getMetaStmt = db.prepare('SELECT value FROM sync_meta WHERE key = ?');
  const setMetaStmt = db.prepare(`
    INSERT INTO sync_meta (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `);

  const insertSyncLog = db.prepare(`
    INSERT INTO mdb_sync_logs (type, source_key, name, details_json)
    VALUES (?, ?, ?, ?)
  `);
  const cleanupSyncLogs = db.prepare(`
    DELETE FROM mdb_sync_logs WHERE timestamp < datetime('now', '-30 days')
  `);
  const getExistingData = db.prepare('SELECT data_json FROM members WHERE source = ? AND source_key = ?');
  const clearStaging = db.prepare('DELETE FROM mdb_sync_staging');
  const deleteStagingBySyncId = db.prepare('DELETE FROM mdb_sync_staging WHERE sync_id = ?');
  const stageMdbRow = db.prepare(`
    INSERT INTO mdb_sync_staging (sync_id, source_key, data_json, name, phone, location_name, last_payment_month, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const countStagingBySyncId = db.prepare('SELECT COUNT(*) AS count FROM mdb_sync_staging WHERE sync_id = ?');
  const copyStagingToMembers = db.prepare(`
    INSERT INTO members (source, source_key, data_json, name, phone, location_name, last_payment_month, updated_at, deleted, synced_at)
    SELECT 'mdb', source_key, data_json, name, phone, location_name, last_payment_month, updated_at, 0, CURRENT_TIMESTAMP
    FROM mdb_sync_staging
    WHERE sync_id = ?
  `);

  // 같은 연결의 쓰기는 PRAGMA data_version에 나타나지 않는다. 명단을 바꿀 수 있는
  // 커밋만 구분한다. MDB 적재 중에는 실제 회원 명단이 바뀌지 않는다.
  let rosterRevision = 0;
  function withTransaction(work, changesRoster = true) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      if (changesRoster) rosterRevision++;
      return result;
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch {}
      throw error;
    }
  }

  function withStaging(work) {
    return withTransaction(work, false);
  }

  // 검사 보류를 명단 교체로 해소하면 이전 예약이 새 명단으로 나가지 않도록 한다.
  function pauseScheduleOnPendingReplacement(sourceChanged = false) {
    if (sourceChanged || getMetaStmt.get('mdbParticipantCheckV1')?.value === 'pending') {
      setMetaStmt.run('pendingRestoreSmsPause', '1');
    }
  }

  // 엑셀과 수동 MDB 전체 교체 직전의 명단 한 세대를 남긴다.
  // 새 명단 저장과 한 트랜잭션이므로 실패하면 이전 보관본도 그대로 남는다.
  function preserveBeforeReplacement() {
    const count = countRows.get().count;
    if (!count) return;
    db.exec(`
      DROP TABLE IF EXISTS previous_members;
      CREATE TABLE previous_members AS SELECT * FROM members;
    `);
    setMetaStmt.run('previousMembersSavedAt', new Date().toISOString());
    setMetaStmt.run('previousMembersCount', String(count));
    // 검사 전 명단을 엑셀로 교체했다가 복원해도 미검증 상태를 잃지 않는다.
    const check = getMetaStmt.get('mdbParticipantCheckV1')?.value;
    if (check) setMetaStmt.run('previousMdbUnverifiedV1', check === 'pending' ? '1' : '0');
  }

  // 같은 연결에서 발생한 변경과 다른 연결의 커밋을 모두 검사한다.
  // 토큰은 현재 로그인에서 연 이 DB 연결과 마지막 미리보기에만 유효하다.
  let restorePreview = null;
  function restoreRevision() {
    const local = db.prepare('SELECT total_changes() AS n').get().n;
    const external = db.prepare('PRAGMA data_version').get().data_version;
    return local + ':' + external;
  }

  function restoreTransaction(work, changesRoster) {
    try {
      return withTransaction(work, changesRoster);
    } catch (error) {
      if (error.code !== 'ERR_SQLITE_ERROR') throw error;
      throw new Error('명단 복원을 진행하지 못했습니다. DB 상태와 디스크 여유 공간을 확인해 주세요.', { cause: error });
    }
  }

  function rosterSummary(table) {
    const { count, first, last } = db.prepare(`
      SELECT COUNT(*) AS count, MIN(source) AS first, MAX(source) AS last
      FROM ${table} WHERE deleted = 0
    `).get();
    const source = first !== last ? 'mixed' : first === 'mdb' || first === 'excel' ? first : 'other';
    const names = db.prepare(`
      SELECT COALESCE(NULLIF(TRIM(name), ''), json_extract(data_json, '$.성명')) AS name FROM ${table}
      WHERE deleted = 0 AND (TRIM(name) <> '' OR TRIM(json_extract(data_json, '$.성명')) <> '')
      ORDER BY id LIMIT 3
    `).all().map(row => String(row.name).trim()).filter(name => name.replace(/\D/g, '').length < 8);
    return { count, source, names };
  }

  function restoreInfo() {
    const current = rosterSummary('members');
    const exists = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='previous_members'").get();
    if (!exists) return { current, previous: null, same: false };

    // 이전 버전의 CREATE TABLE AS 보관본에는 제약 조건과 보관 시각이 없다.
    const columns = table => db.prepare('SELECT name FROM pragma_table_info(?) ORDER BY cid')
      .all(table).map(row => row.name);
    const fields = columns('members');
    if (JSON.stringify(fields) !== JSON.stringify(columns('previous_members'))) {
      throw new Error('직전 명단의 저장 형식이 달라 복원할 수 없습니다.');
    }
    const invalid = db.prepare(`
      SELECT 1 FROM previous_members
      WHERE typeof(id) <> 'integer' OR id <= 0 OR deleted IS NULL OR deleted NOT IN (0, 1)
         OR typeof(source) <> 'text' OR created_at IS NULL OR synced_at IS NULL
         OR typeof(data_json) <> 'text'
         OR CASE WHEN json_valid(data_json) THEN json_type(data_json) <> 'object' ELSE 1 END
      LIMIT 1
    `).get();
    const totals = db.prepare(`
      SELECT COUNT(*) AS n, COUNT(DISTINCT id) AS ids,
        COUNT(source_key) AS keys, COUNT(DISTINCT source_key) AS uniqueKeys
      FROM previous_members
    `).get();
    if (invalid || totals.n !== totals.ids || totals.keys !== totals.uniqueKeys) {
      throw new Error('직전 명단의 내용이 올바르지 않아 복원을 중단했습니다.');
    }
    const previous = rosterSummary('previous_members');
    const savedCount = getMetaStmt.get('previousMembersCount')?.value;
    if (savedCount !== undefined && Number(savedCount) !== previous.count) {
      throw new Error('직전 명단의 건수가 올바르지 않아 복원을 중단했습니다.');
    }
    if (!previous.count) return { current, previous: null, same: false };
    previous.savedAt = getMetaStmt.get('previousMembersSavedAt')?.value || null;

    // 빈 명단에 복원할 때 보관본을 없애지 않는다. 두 명단이 같으면 재실행만 막는다.
    const matches = fields.map(name => {
      const field = '"' + name.replaceAll('"', '""') + '"';
      return 'm.' + field + ' IS p.' + field;
    }).join(' AND ');
    const sameRows = table => totals.n === db.prepare('SELECT COUNT(*) AS n FROM members').get().n &&
      !db.prepare(`SELECT 1 FROM ${table} p LEFT JOIN members m ON m.id = p.id
        WHERE m.id IS NULL OR NOT (${matches}) LIMIT 1`).get();
    return { current, previous, same: current.count === previous.count && sameRows('previous_members'), sameRows };
  }

  // 기존 자료는 원본 JSON을 건드리지 않고 필터·통계용 날짜 인덱스만 다시 만든다.
  if (!getMetaStmt.get('paymentMonthIndexV2')) {
    withTransaction(() => {
      const updateMonth = db.prepare('UPDATE members SET last_payment_month = ? WHERE id = ?');
      const readMonths = db.prepare('SELECT id, data_json, last_payment_month FROM members WHERE id > ? ORDER BY id LIMIT 1000');
      let lastId = Number.MIN_SAFE_INTEGER;
      while (true) {
        const batch = readMonths.all(lastId);
        if (!batch.length) break;
        for (const row of batch) {
          const month = indexedMonth(JSON.parse(row.data_json));
          if (month !== row.last_payment_month) updateMonth.run(month, row.id);
          lastId = row.id;
        }
      }
      setMetaStmt.run('paymentMonthIndexV2', '1');
    });
  }

  function toStoredMember(member, id) {
    const month = paymentMonth(member);
    if (month) member['최종납부월'] = month;
    return { ...member, index: Number(id) };
  }

  function saveAuto(member) {
    const fields = extractFields(member);
    const dataJson = JSON.stringify({ ...member, source: fields.source });
    const result = insertMemberAuto.run(
      fields.source,
      fields.sourceKey,
      dataJson,
      fields.name,
      fields.phone,
      fields.locationName,
      fields.lastPaymentMonth,
      fields.updatedAt,
    );
    return Number(result.lastInsertRowid);
  }

  function saveWithId(id, member) {
    const fields = extractFields(member);
    const dataJson = JSON.stringify({ ...member, source: fields.source, index: Number(id) });
    insertMember.run(
      Number(id),
      fields.source,
      fields.sourceKey,
      dataJson,
      fields.name,
      fields.phone,
      fields.locationName,
      fields.lastPaymentMonth,
      fields.updatedAt,
    );
    return Number(id);
  }

  function updateExisting(id, member) {
    const fields = extractFields(member);
    const dataJson = JSON.stringify({ ...member, source: fields.source, index: Number(id) });
    updateById.run(
      fields.source,
      fields.sourceKey,
      dataJson,
      fields.name,
      fields.phone,
      fields.locationName,
      fields.lastPaymentMonth,
      fields.updatedAt,
      Number(id),
    );
    return Number(id);
  }

  function findDuplicateMemberId(member) {
    const newId = firstText(member, ['신도번호']);
    const newDaeju = firstText(member, ['대주']);
    const newDongchamja = firstText(member, ['동참자']);
    if (!newId) return null;

    const rows = loadAllRows.all();
    for (const row of rows) {
      const existing = JSON.parse(row.data_json);
      const existingId = firstText(existing, ['신도번호']);
      const existingDaeju = firstText(existing, ['대주']);
      const existingDongchamja = firstText(existing, ['동참자']);
      if (existingId === newId && existingDaeju === newDaeju && existingDongchamja === newDongchamja) {
        return Number(row.id);
      }
    }
    return null;
  }

  function writeMdbRows(rows, fullSync, protectPayments = false) {
    // Run log cleanup periodically (e.g. at the start of a sync chunk)
    try { cleanupSyncLogs.run(); } catch {}

    for (const row of rows) {
      if (!row) continue;
      const sourceKey = getSourceKey({ ...row, source: 'mdb' });
      if (!sourceKey) continue;

      if (isTruthyAccessValue(row.mdbDeleted)) {
        if (!fullSync) {
          const existingRow = getExistingData.get('mdb', sourceKey);
          if (existingRow) {
            const existing = JSON.parse(existingRow.data_json);
            insertSyncLog.run('delete', sourceKey, existing.name || firstText(existing, ['성명', '이름']), JSON.stringify(existing));
          }
        }
        deleteMdbBySourceKey.run(sourceKey);
        continue;
      }

      const fields = extractFields({ ...row, source: 'mdb' });
      const dataJson = JSON.stringify({ ...row, source: 'mdb', sourceKey });

      if (!fullSync) {
        const existingRow = getExistingData.get('mdb', sourceKey);
        if (!existingRow) {
          insertSyncLog.run('new', sourceKey, fields.name, dataJson);
        } else {
          const existing = JSON.parse(existingRow.data_json);
          if (protectPayments && paymentMonth(existing) && !fields.lastPaymentMonth) {
            throw new Error('기존 납부 내역을 확인할 수 없습니다. MDB 원본을 확인한 뒤 전체 동기화를 실행해 주세요.');
          }
          const changes = {};
          let hasChanges = false;
          for (const k of Object.keys(row)) {
            // 구버전에는 인등번호 확인용 내부 표식이 없다. 실제 인등번호 변경만 이력에 표시한다.
            if (k === 'mdbHasLampNumber') continue;
            if (existing[k] !== row[k] && k !== 'mdbReceiveMemberId' && k !== 'source' && k !== 'sourceKey') {
              changes[k] = { old: existing[k], new: row[k] };
              hasChanges = true;
            }
          }
          if (hasChanges) {
            insertSyncLog.run('update', sourceKey, fields.name, JSON.stringify(changes));
          }
        }
      }

      upsertBySourceKey.run(
        'mdb',
        sourceKey,
        dataJson,
        fields.name,
        fields.phone,
        fields.locationName,
        fields.lastPaymentMonth,
        fields.updatedAt,
      );
    }
  }

  return {
    dbPath,

    getRosterRevision() {
      return { local: rosterRevision, external: db.prepare('PRAGMA data_version').get().data_version };
    },

    // Label edit tokens also include this session's revision. Another connection
    // changes data_version, but does not advance the local token by itself.
    recordWorkerCommit() {
      rosterRevision++;
    },

    getRestorePreview() {
      restorePreview = null;
      return restoreTransaction(() => {
        const { current, previous, same } = restoreInfo();
        if (previous && !same) restorePreview = { token: randomUUID(), revision: restoreRevision() };
        return { current, previous, token: restorePreview?.token || null };
      }, false);
    },

    restorePreviousMembers(token, verifyBackup) {
      return restoreTransaction(() => {
        if (!token || token !== restorePreview?.token || restorePreview.revision !== restoreRevision()) {
          throw new Error('명단 또는 로그인 상태가 변경되었습니다. 복원할 명단을 다시 확인해 주세요.');
        }
        restorePreview = null;
        const { current, previous, same, sameRows } = restoreInfo();
        if (!previous || same) throw new Error('복원할 직전 명단이 없습니다.');
        if (!current.count && db.prepare('SELECT 1 FROM members LIMIT 1').get()) {
          throw new Error('현재 명단에 숨겨진 자료가 있어 복원을 중단했습니다.');
        }
        // members 테이블 자체는 유지한다. 행 ID와 원본 JSON, 인덱스, 채번 기록도 보존한다.
        const check = getMetaStmt.get('mdbParticipantCheckV1')?.value;
        // 상태는 가져올 보관본에 귀속된다. 검사 도입 전의 MDB 보관본은 미검증으로 본다.
        const previousFlag = getMetaStmt.get('previousMdbUnverifiedV1')?.value;
        const needsCheck = Boolean(check && previousFlag !== '0' &&
          db.prepare("SELECT 1 FROM previous_members WHERE source='mdb' AND deleted=0 LIMIT 1").get());
        if (needsCheck && check !== 'pending') verifyBackup?.();
        const source = current.count ? 'roster_restore_source' : 'previous_members';
        if (current.count) {
          db.exec('ALTER TABLE previous_members RENAME TO roster_restore_source');
          preserveBeforeReplacement();
          deleteAllMembers.run();
        }
        db.exec('INSERT INTO members SELECT * FROM ' + source);
        if (!sameRows(source)) throw new Error('복원 결과가 일치하지 않아 원래 상태로 되돌렸습니다.');
        if (current.count) db.exec('DROP TABLE roster_restore_source');
        setMetaStmt.run('pendingMdbConfig', '');
        setMetaStmt.run('pendingMdbDisconnect', '1');
        setMetaStmt.run('pendingRestoreSmsPause', '1');
        if (check) setMetaStmt.run('restoreNeedsMdbCheckV1', needsCheck ? '1' : '0');
        if (needsCheck) setMetaStmt.run('mdbParticipantCheckV1', 'pending');
        return { count: previous.count };
      });
    },

    close() {
      db.close();
    },

    count() {
      return Number(countRows.get().count || 0);
    },

    getStorageInfo() {
      try {
        const fileSize = fs.existsSync(dbPath) ? fs.statSync(dbPath).size : 0;
        const walPath = `${dbPath}-wal`;
        const walSize = fs.existsSync(walPath) ? fs.statSync(walPath).size : 0;
        const stat = fs.statfsSync(userDataPath);
        return {
          availableBytes: Number(stat.bavail) * Number(stat.bsize),
          databaseBytes: fileSize + walSize,
        };
      } catch {
        // 지원하지 않는 파일 시스템에서는 SQLite 쓰기 오류로 최종 보호한다.
        return null;
      }
    },

    getLastIndex() {
      return Number(maxIdRow.get().maxId || 0);
    },

    loadAll() {
      return loadAllRows.all().map((row) => toStoredMember(JSON.parse(row.data_json), row.id));
    },

    getMemberById(id) {
      const row = findById.get(Number(id));
      return row ? toStoredMember(JSON.parse(row.data_json), row.id) : null;
    },

    getMembersPage(options = {}) {
      const { page = 1, limit = 50, location = '전체', statusFilter = '전체', search = '', sortKey = '신도번호', sortDir = 'desc', warningDays = 30, criticalDays = 14 } = options;
      
      let whereClause = 'WHERE deleted = 0';
      const params = [];
      
      if (location !== '전체') {
        if (location === '미지정') {
          whereClause += " AND (location_name = '미지정' OR location_name IS NULL OR TRIM(location_name) = '')";
        } else {
          whereClause += ' AND location_name = ?';
          params.push(location);
        }
      }
      
      if (search) {
        // Keep the displayed name and household head searchable independently.
        const term = '%' + search.replace(/[!%_]/g, '!$&') + '%';
        whereClause += " AND (name LIKE ? ESCAPE '!' OR phone LIKE ? ESCAPE '!' OR json_extract(data_json, '$.대주') LIKE ? ESCAPE '!'";
        params.push(term, term, term);
        const digits = search.replace(/[ ()-]/g, '');
        if (/^[0-9]+$/.test(digits)) {
          whereClause += ` OR ${phoneDigits} LIKE ?`;
          params.push('%' + digits + '%');
        }
        whereClause += ')';
      }
      
      if (statusFilter !== '전체') {
        if (statusFilter === '사용중') {
          whereClause += " AND (last_payment_month IS NULL OR last_payment_month = '' OR date(last_payment_month || '-01', '+1 month', '-1 day') >= date('now', 'localtime'))";
        } else if (statusFilter === '종료') {
          whereClause += " AND last_payment_month != '' AND date(last_payment_month || '-01', '+1 month', '-1 day') < date('now', 'localtime')";
        } else if (statusFilter === '한달전') {
          whereClause += " AND last_payment_month != '' AND date(last_payment_month || '-01', '+1 month', '-1 day') >= date('now', 'localtime') AND date(last_payment_month || '-01', '+1 month', '-1 day') <= date('now', 'localtime', '+" + warningDays + " days')";
        } else if (statusFilter === '2주전') {
          whereClause += " AND last_payment_month != '' AND date(last_payment_month || '-01', '+1 month', '-1 day') >= date('now', 'localtime') AND date(last_payment_month || '-01', '+1 month', '-1 day') <= date('now', 'localtime', '+" + criticalDays + " days')";
        }
      }

      const dirSql = sortDir === 'asc' ? 'ASC' : 'DESC';
      const isDefaultMemberNumberSort = sortKey === '신도번호';
      const extractedExpr = `json_extract(data_json, '$.' || ?)`;
      const sortByMonth = sortKey === '최종납부월' || sortKey === '납부만료월';
      const orderBy = sortByMonth
        ? `ORDER BY (last_payment_month IN ('', 'invalid')), last_payment_month ${dirSql}, id DESC`
        : isDefaultMemberNumberSort
        ? `ORDER BY CAST(json_extract(data_json, '$.신도번호') AS INTEGER) ${dirSql}, json_extract(data_json, '$.신도번호') ${dirSql}, id DESC`
        : `ORDER BY CASE WHEN ${extractedExpr} GLOB '[0-9]*' THEN CAST(${extractedExpr} AS INTEGER) ELSE ${extractedExpr} END ${dirSql}, ${extractedExpr} ${dirSql}, id DESC`;
      const sortParams = isDefaultMemberNumberSort || sortByMonth ? [] : [sortKey, sortKey, sortKey, sortKey];
      const sqlParams = [...params, ...sortParams, limit, (page - 1) * limit];
      
      const source = 'members INDEXED BY idx_member_page_v1';
      const countSql = `SELECT COUNT(*) as count FROM ${source} ${whereClause}`;
      const dataSql = `SELECT id, data_json FROM ${source} ${whereClause} ${orderBy} LIMIT ? OFFSET ?`;
      // The writer can finish a replacement between count and page queries.
      // Pin both to the same WAL snapshot.
      let totalCount, rows;
      db.exec('BEGIN');
      try {
        totalCount = Number(db.prepare(countSql).get(...params).count || 0);
        rows = totalCount ? db.prepare(dataSql).all(...sqlParams) : [];
      } finally {
        db.exec('ROLLBACK');
      }
      
      return {
        members: rows.map(row => toStoredMember(JSON.parse(row.data_json), row.id)),
        totalCount,
        totalPages: Math.ceil(totalCount / limit),
        currentPage: page
      };
    },

    getLocationStats({ warningDays = 30, criticalDays = 14 } = {}) {
      // Aggregate stats per location
      const sql = `
        SELECT 
          COALESCE(NULLIF(TRIM(location_name), ''), '미지정') as location,
          COUNT(*) as total,
          SUM(CASE WHEN last_payment_month IS NULL OR last_payment_month = '' OR date(last_payment_month || '-01', '+1 month', '-1 day') >= date('now', 'localtime') THEN 1 ELSE 0 END) as active,
          SUM(CASE WHEN last_payment_month != '' AND date(last_payment_month || '-01', '+1 month', '-1 day') < date('now', 'localtime') THEN 1 ELSE 0 END) as expired,
          SUM(CASE WHEN last_payment_month != '' AND date(last_payment_month || '-01', '+1 month', '-1 day') >= date('now', 'localtime') AND date(last_payment_month || '-01', '+1 month', '-1 day') <= date('now', 'localtime', '+${Number(warningDays)} days') THEN 1 ELSE 0 END) as oneMonth,
          SUM(CASE WHEN last_payment_month != '' AND date(last_payment_month || '-01', '+1 month', '-1 day') >= date('now', 'localtime') AND date(last_payment_month || '-01', '+1 month', '-1 day') <= date('now', 'localtime', '+${Number(criticalDays)} days') THEN 1 ELSE 0 END) as twoWeeks
        FROM members
        WHERE deleted = 0
        GROUP BY COALESCE(NULLIF(TRIM(location_name), ''), '미지정')
      `;
      const rows = db.prepare(sql).all();
      const stats = {};
      let allTotal = 0, allActive = 0, allExpired = 0, allOneMonth = 0, allTwoWeeks = 0;
      for (const row of rows) {
        stats[row.location] = { total: row.total, active: row.active, expired: row.expired, oneMonth: row.oneMonth, twoWeeks: row.twoWeeks };
        allTotal += row.total; allActive += row.active; allExpired += row.expired; allOneMonth += row.oneMonth; allTwoWeeks += row.twoWeeks;
      }
      stats['전체'] = { total: allTotal, active: allActive, expired: allExpired, oneMonth: allOneMonth, twoWeeks: allTwoWeeks };
      return stats;
    },

    getAutoSmsCandidates({ warningDays = 30 } = {}) {
      const days = Math.max(1, Number(warningDays) || 30);
      const rows = db.prepare(`
        SELECT id, data_json
        FROM members
        WHERE deleted = 0
          AND last_payment_month != ''
          AND date(last_payment_month || '-01', '+1 month', '-1 day') >= date('now', 'localtime')
          AND date(last_payment_month || '-01', '+1 month', '-1 day') <= date('now', 'localtime', '+${days} days')
      `).all();
      return rows.map((row) => toStoredMember(JSON.parse(row.data_json), row.id));
    },

    getMdbSyncLogs(options = {}) {
      const { page = 1, limit = 20, type } = options;
      const hasType = type && type !== 'all';
      const countSql = hasType
        ? `SELECT COUNT(*) as count FROM mdb_sync_logs WHERE type = ?`
        : `SELECT COUNT(*) as count FROM mdb_sync_logs`;
      const totalCount = Number(
        (hasType ? db.prepare(countSql).get(type) : db.prepare(countSql).get()).count || 0
      );
      const dataSql = hasType
        ? `SELECT * FROM mdb_sync_logs WHERE type = ? ORDER BY timestamp DESC, id DESC LIMIT ? OFFSET ?`
        : `SELECT * FROM mdb_sync_logs ORDER BY timestamp DESC, id DESC LIMIT ? OFFSET ?`;
      const rows = hasType
        ? db.prepare(dataSql).all(type, limit, (page - 1) * limit)
        : db.prepare(dataSql).all(limit, (page - 1) * limit);
      return {
        logs: rows.map(r => ({ ...r, details: r.details_json ? JSON.parse(r.details_json) : null })),
        totalCount,
        totalPages: Math.max(1, Math.ceil(totalCount / limit)),
        currentPage: page
      };
    },

    clearMdbSyncLogs() {
      db.prepare('DELETE FROM mdb_sync_logs').run();
      return true;
    },

    clearMdbMembers() {
      return withTransaction(() => {
        pauseScheduleOnPendingReplacement();
        deleteAllMembers.run();
        db.prepare('DELETE FROM mdb_sync_logs').run();
        setMetaStmt.run('pendingMdbConfig', '');
        setMetaStmt.run('pendingMdbDisconnect', '1');
        return true;
      });
    },

    beginMdbFullSync(syncId) {
      return withStaging(() => {
        // 이전에 중단된 동기화 임시 데이터는 재사용하지 않는다.
        clearStaging.run();
        return syncId;
      });
    },

    stageMdbRows(syncId, rows) {
      return withStaging(() => {
        for (const row of rows) {
          if (isTruthyAccessValue(row?.mdbDeleted)) continue;
          const sourceKey = getSourceKey({ ...row, source: 'mdb' });
          if (!sourceKey) throw new Error('MDB 접수 ID가 없어 기존 명단을 유지했습니다.');
          const fields = extractFields({ ...row, source: 'mdb' });
          stageMdbRow.run(
            syncId,
            sourceKey,
            JSON.stringify({ ...row, source: 'mdb', sourceKey }),
            fields.name,
            fields.phone,
            fields.locationName,
            fields.lastPaymentMonth,
            fields.updatedAt,
          );
        }
        return Number(countStagingBySyncId.get(syncId).count || 0);
      });
    },

    commitMdbFullSync(syncId, { pendingConfig, pauseSms = false } = {}) {
      return withTransaction(() => {
        const stagedCount = Number(countStagingBySyncId.get(syncId).count || 0);
        if (!stagedCount) {
          throw new Error('가져올 MDB 회원이 없어 기존 명단을 유지했습니다. 파일과 검색 조건을 확인해 주세요.');
        }
        // 마지막 페이지까지 성공했을 때만 현재 화면 데이터를 교체한다.
        pauseScheduleOnPendingReplacement(pauseSms);
        preserveBeforeReplacement();
        deleteAllMembers.run();
        copyStagingToMembers.run(syncId);
        clearStaging.run();
        if (pendingConfig) setMetaStmt.run('pendingMdbConfig', pendingConfig);
        return stagedCount;
      });
    },

    discardMdbFullSync(syncId) {
      return withStaging(() => {
        deleteStagingBySyncId.run(syncId);
        return true;
      });
    },

    replaceFromExcel(members, { pauseSms = false } = {}) {
      if (!Array.isArray(members) || members.some(m => !m || typeof m !== 'object' || Array.isArray(m)) ||
          !members.some(m => Object.entries(m).some(([key, value]) => key !== 'status' && asText(value).trim()))) {
        throw new Error('가져올 엑셀 회원 데이터가 없습니다.');
      }
      if (!members.some(row => firstText(row, ['name', 'phone', '동참자', '대주', '이름', '성명', '휴대폰', '전화번호', '연락처', '신도번호', '인등번호']))) {
        throw new Error('이름, 연락처, 신도번호 또는 인등번호가 있는 회원 명단인지 확인해 주세요. 기존 자료는 유지됩니다.');
      }
      return withTransaction(() => {
        preserveBeforeReplacement();
        deleteAllMembers.run();
        for (const member of members) saveAuto({ ...member, source: 'excel' });
        pauseScheduleOnPendingReplacement(pauseSms);
        // 별도 파일의 MDB 설정 정리 전에 앱이 종료돼도 다음 시작 시 처리한다.
        setMetaStmt.run('pendingMdbConfig', '');
        setMetaStmt.run('pendingMdbDisconnect', '1');
        return members.length;
      });
    },

    addMembers(members, mode = 'append') {
      return withTransaction(() => {
        if (mode === 'overwrite') {
          deleteAllMembers.run();
        }

        for (const member of members) {
          if (!member) continue;
          const duplicateId = mode === 'append' ? findDuplicateMemberId(member) : null;
          if (duplicateId) {
            const existing = findById.get(duplicateId);
            const existingMember = existing ? JSON.parse(existing.data_json) : {};
            updateExisting(duplicateId, { ...existingMember, ...member, index: duplicateId });
          } else {
            saveAuto({ ...member, source: member.source || 'excel' });
          }
        }

        return this.loadAll();
      });
    },

    deleteMembers(items, { summaryOnly = false } = {}) {
      return withTransaction(() => {
        let deleted = 0;
        for (const item of items) {
          const id = typeof item === 'object' && item !== null ? item.index : item;
          if (id !== undefined && id !== null) deleted += deleteById.run(Number(id)).changes;
        }
        return summaryOnly ? { blocked: false, deleted } : this.loadAll();
      });
    },

    beginMdbDelta() {
      // TEMP 테이블은 이 연결에서만 유효하다. 원본 명단을 잠그지 않고 페이지 단위로 적재한다.
      db.exec(`
        CREATE TEMP TABLE IF NOT EXISTS mdb_delta (source_key TEXT PRIMARY KEY, data_json TEXT NOT NULL) WITHOUT ROWID;
        CREATE TEMP TABLE IF NOT EXISTS mdb_payments (receive_id INTEGER PRIMARY KEY, month TEXT NOT NULL);
        CREATE TEMP TABLE IF NOT EXISTS mdb_payment_changes (id INTEGER PRIMARY KEY, month TEXT NOT NULL);
      `);
      this.discardMdbDelta();
    },

    discardMdbDelta() {
      db.exec('DELETE FROM mdb_delta; DELETE FROM mdb_payments; DELETE FROM mdb_payment_changes;');
    },

    stageMdbDelta(rows) {
      const insert = db.prepare('INSERT OR REPLACE INTO mdb_delta(source_key, data_json) VALUES (?, ?)');
      withStaging(() => {
        for (const row of rows) {
          if (!Number.isSafeInteger(row?.mdbReceiveMemberId) || row.mdbReceiveMemberId < 1) {
            throw new Error('MDB 접수 ID가 올바르지 않아 명단을 변경하지 않았습니다.');
          }
          // 신규와 보정에 함께 들어온 행은 나중에 조회한 보정값을 쓴다.
          insert.run(getSourceKey({ ...row, source: 'mdb' }), JSON.stringify(row));
        }
      });
    },

    stageMdbPayments(entries) {
      const insert = db.prepare('INSERT INTO mdb_payments(receive_id, month) VALUES (?, ?)');
      withStaging(() => {
        for (const [id, ym] of entries) {
          if (!Number.isSafeInteger(id) || id < 1 || !Number.isInteger(ym) || !/^[1-9]\d{3}(0[1-9]|1[012])$/.test(String(ym))) {
            throw new Error('MDB 납부월을 확인할 수 없어 명단을 변경하지 않았습니다.');
          }
          const value = String(ym);
          insert.run(id, value.slice(0, 4) + '-' + value.slice(4));
        }
      });
    },

    commitMdbDelta(reconcilePayments) {
      let hasRows = false;
      const paymentChanges = withTransaction(() => {
        const hasMdb = db.prepare("SELECT 1 FROM members WHERE source = 'mdb' AND deleted = 0 LIMIT 1");
        const hadMembers = Boolean(hasMdb.get());
        if (reconcilePayments && !db.prepare('SELECT 1 FROM mdb_payments LIMIT 1').get() &&
            db.prepare("SELECT 1 FROM members WHERE source = 'mdb' AND last_payment_month != '' LIMIT 1").get()) {
          throw new Error('MDB 납부 내역이 비어 있어 기존 명단을 유지했습니다. 원본 파일을 확인해 주세요.');
        }
        function* staged() {
          for (const row of db.prepare('SELECT data_json FROM mdb_delta').iterate()) {
            hasRows = true;
            yield JSON.parse(row.data_json);
          }
        }
        writeMdbRows(staged(), false, true);
        if (hadMembers && !hasMdb.get()) {
          throw new Error('모든 회원이 삭제 대상이어서 기존 명단을 유지했습니다. 원본 파일을 확인해 주세요.');
        }
        if (!reconcilePayments) return 0;

        // 최근에 납부 내역만 바뀐 접수는 수정 시각 조건으로 찾을 수 없다.
        // 보정 주기마다 작은 집계값만 대조하고, 변경된 회원만 갱신한다.
        db.exec(`
          CREATE INDEX IF NOT EXISTS idx_mdb_receive_month
            ON members(CAST(json_extract(data_json, '$.mdbReceiveId') AS INTEGER), last_payment_month)
            WHERE source = 'mdb' AND deleted = 0;
          INSERT INTO mdb_payment_changes(id, month)
            SELECT m.id, COALESCE(p.month, '')
            FROM members m INDEXED BY idx_mdb_receive_month
            LEFT JOIN mdb_payments p ON p.receive_id = CAST(json_extract(m.data_json, '$.mdbReceiveId') AS INTEGER)
            WHERE m.source = 'mdb' AND m.deleted = 0
              AND CAST(json_extract(m.data_json, '$.mdbReceiveId') AS INTEGER) > 0
              AND COALESCE(m.last_payment_month, '') != COALESCE(p.month, '');
        `);
        // 기존 납부가 통째로 사라진 경우는 공백으로 추정해 덮어쓰지 않는다.
        if (db.prepare("SELECT 1 FROM mdb_payment_changes WHERE month = '' LIMIT 1").get()) {
          throw new Error('기존 납부 내역을 확인할 수 없습니다. MDB 원본을 확인한 뒤 전체 동기화를 실행해 주세요.');
        }
        db.exec(`
          INSERT INTO mdb_sync_logs(type,source_key,name,details_json)
            SELECT 'update',m.source_key,m.name,
              json_object('최종납부월',json_object('old',m.last_payment_month,'new',d.month))
            FROM mdb_payment_changes d JOIN members m ON m.id = d.id;
          UPDATE members AS m SET data_json = json_set(m.data_json,'$.최종납부월',d.month),
            last_payment_month = d.month, synced_at = CURRENT_TIMESTAMP
          FROM mdb_payment_changes d WHERE d.id = m.id;
        `);
        return db.prepare('SELECT count(*) AS n FROM mdb_payment_changes').get().n;
      }, false);
      // 빈 감지 주기와 롤백은 명단 조회를 무효화하지 않는다.
      if (hasRows || paymentChanges) rosterRevision++;
      return paymentChanges;
    },

    upsertMdbRows(rows, { fullSync = false, pendingConfig } = {}) {
      return withTransaction(() => {
        // 회원 목록은 MDB 또는 엑셀 중 하나의 원본만 표시한다. MDB 전체 동기화를
        // 시작하면 이전 엑셀 목록도 함께 교체하되, 원본 MDB 파일은 읽기만 한다.
        if (fullSync) {
          const keys = new Set();
          for (const row of rows) {
            if (isTruthyAccessValue(row?.mdbDeleted)) continue;
            const key = getSourceKey({ ...row, source: 'mdb' });
            if (!key || keys.has(key)) throw new Error('MDB 접수 ID가 없거나 중복되어 기존 명단을 유지했습니다.');
            keys.add(key);
          }
          if (!keys.size) {
            throw new Error('가져올 MDB 회원이 없어 기존 명단을 유지했습니다. 파일과 검색 조건을 확인해 주세요.');
          }
          if (pendingConfig) setMetaStmt.run('pendingMdbConfig', pendingConfig);
          preserveBeforeReplacement();
          deleteAllMembers.run();
        }

        writeMdbRows(rows, fullSync);
        return Number(db.prepare("SELECT COUNT(*) AS count FROM members WHERE source = 'mdb' AND deleted = 0").get().count || 0);
      });
    },

    migrateFromStore(store) {
      if (this.count() > 0) return { migrated: false, count: this.count() };
      const legacyMembers = normalizeMembers(store.get('members') || {});
      if (legacyMembers.length === 0) return { migrated: false, count: 0 };

      return withTransaction(() => {
        for (const member of legacyMembers) {
          const id = Number(member.index || 0);
          if (id > 0) {
            try {
              saveWithId(id, { ...member, source: member.source || 'legacy' });
            } catch {
              saveAuto({ ...member, source: member.source || 'legacy' });
            }
          } else {
            saveAuto({ ...member, source: member.source || 'legacy' });
          }
        }
        return { migrated: true, count: legacyMembers.length };
      });
    },

    getMeta(key) {
      const row = getMetaStmt.get(key);
      return row ? row.value : null;
    },

    setMeta(key, value) {
      setMetaStmt.run(key, String(value));
    },
  };
}

module.exports = createMemberRepository;
