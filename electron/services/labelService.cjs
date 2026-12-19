const { createHash, createHmac, randomBytes, randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const stale = '명단 또는 라벨 연결이 변경되었습니다. 설정 창을 닫고 다시 확인해 주세요.';
const invalid = value => !value || /^(?:0|-+|미지정|없음|null|undefined)$/i.test(value) || /[\p{Cc}\p{Cf}]/u.test(value);
const text = value => typeof value === 'string' ? value.trim() : '';
const nameHash = (version, name) => createHash('sha256').update(version).update(name).digest('hex');

function memberInfo(row) {
  const data = JSON.parse(row.data_json);
  const hall = text(data['위치명']) || text(data['인등위치']);
  const number = data['인등번호'];
  const display = data.excelLampDisplay;
  const padded = row.source === 'excel' && Number.isSafeInteger(number) && number > 0 &&
    typeof display === 'string' && /^0\d+$/.test(display) && Number(display) === number;
  const lamp = padded ? display : Number.isSafeInteger(number) && number > 0 ? String(number) : text(number);
  // 일반 회원의 name은 대주로 채워질 수 있다. 명패에는 동참자 열만 사용한다.
  const name = text(data['동참자']);
  let issue = null;
  if (invalid(hall) || hall !== row.hall) issue = '법당의 위치명을 확인해 주세요.';
  else if (invalid(lamp) || lamp !== row.lamp) issue = '원본에서 인등번호를 확인해 주세요.';
  else if (String(data['인등번호 확인 필요'] ?? '').trim() || (data.mdbHasLampNumber !== true &&
    (row.source === 'mdb' || String(data.mdbReceiveMemberId ?? '') === String(number).trim()))) {
    issue = '실제 인등번호인지 확인할 수 없습니다. MDB 원본과 전체 동기화 상태를 확인해 주세요.';
  } else if (invalid(name)) issue = '원본 명단의 동참자 이름을 확인해 주세요.';
  return { id: row.id, name, month: row.last_payment_month === 'invalid' ? '' : row.last_payment_month || '', issue };
}

// 기존 members, previous_members에 열이나 제약을 추가하지 않는다.
// 첫 저장 전까지 영구 테이블도 만들지 않는다. 회원 삭제가 연결을 지우지 않도록 자리로만 식별한다.
const createBindings = `
  CREATE TABLE IF NOT EXISTS label_bindings (
    hall TEXT NOT NULL,
    lamp TEXT NOT NULL,
    device_id TEXT NOT NULL UNIQUE,
    name_hash TEXT NOT NULL,
    version TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (hall, lamp)
  ) WITHOUT ROWID
`;

// 별도 연결의 임시 색인은 명단 복원용 변경 카운터와 회원 원본에 영향을 주지 않는다.
// 페이지·검색 조건 밖의 중복도 검사한다.
function buildSeatIndex(db) {
  db.exec(`
    CREATE TEMP TABLE IF NOT EXISTS label_seats (id INTEGER PRIMARY KEY, hall TEXT, lamp TEXT);
    CREATE INDEX IF NOT EXISTS temp.by_lamp ON label_seats (hall, lamp);
    DELETE FROM temp.label_seats;
  `);
  const spaces = '\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff';
  db.prepare(`
    INSERT INTO temp.label_seats (id, hall, lamp)
    SELECT id, COALESCE(location_name, ''), COALESCE(trim(CAST(COALESCE(
      CASE WHEN source = 'excel' AND json_type(data_json, '$.인등번호') = 'integer'
        THEN json_extract(data_json, '$.excelLampDisplay') END,
      json_extract(data_json, '$.인등번호')) AS TEXT), ?), '')
    FROM members WHERE deleted = 0
  `).run(spaces);
}

module.exports = function setupLabelService(ipc, repository, canSend, store) {
  const secret = randomBytes(32);
  // 같은 로그인에서 연결 후 해제해도 그 전에 열어둔 빈 자리의 요청은 거부한다.
  const unlinked = new Map();
  let db;
  let cachedVersion;
  let cachedRevision;
  let disposed = false;

  function run(write, action, { list = false } = {}) {
    if (disposed) throw new Error('로그인 상태를 확인해 주세요.');
    if (write && !canSend()) throw new Error('명단 동기화 또는 복구 상태를 확인한 뒤 다시 시도해 주세요.');
    try {
      if (!db) {
        db = new DatabaseSync(repository.dbPath);
        db.exec('PRAGMA busy_timeout = 1000; PRAGMA temp_store = MEMORY');
      }
      // 명단 연결에서 먼저 읽은 값만 캐시한다. 두 연결의 조회 사이에 외부 커밋이
      // 생겨도 이전 스냅샷을 그 커밋 이후의 색인으로 간주하지 않는다.
      const revision = repository.getRosterRevision();
      db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
      if (list && (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='label_bindings'").get()
        || !db.prepare('SELECT 1 FROM label_bindings LIMIT 1').get())) {
        db.exec('COMMIT');
        return [];
      }
      const version = db.prepare('PRAGMA data_version').get().data_version;
      // 라벨 연결에서 변경이 보이더라도 명단 연결이 임시 적재나 메타데이터만
      // 저장했다면 전체 인등 색인을 재사용한다. 제3의 연결은 양쪽 버전을 바꾼다.
      if (cachedRevision?.local !== revision.local ||
          (cachedVersion !== version && cachedRevision.external !== repository.getRosterRevision().external)) {
        buildSeatIndex(db);
      }
      const result = action(queries(revision.local));
      db.exec('COMMIT');
      cachedVersion = version;
      cachedRevision = revision;
      return result;
    } catch (error) {
      try { db?.exec('ROLLBACK'); } catch {}
      if (error.code !== 'ERR_SQLITE_ERROR') throw error;
      throw new Error('명패 설정을 처리하지 못했습니다. 저장 공간과 DB 상태를 확인해 주세요.', { cause: error });
    }
  }

  function queries(rosterVersion) {
    const hasTable = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='label_bindings'").get();
    const find = hasTable && db.prepare('SELECT * FROM label_bindings WHERE hall=? AND lamp=?');
    const byId = db.prepare('SELECT hall, lamp FROM temp.label_seats WHERE id=?');
    const select = `SELECT s.id,s.hall,s.lamp,m.source,m.data_json,m.last_payment_month
                    FROM temp.label_seats s JOIN members m ON m.id = s.id`;
    const occupants = db.prepare(select + ' WHERE s.hall=? AND s.lamp=? ORDER BY s.id');
    const single = db.prepare(select + ' WHERE s.id=?');
    const cache = new Map();

    function describe(hall, lamp, requestedId = null) {
      // 빈 자리 번호가 여럿이어도 서로 다른 신청자 이름을 함께 노출하지 않는다.
      const singleRow = requestedId !== null && (invalid(hall) || invalid(lamp));
      const key = singleRow ? requestedId : JSON.stringify([hall, lamp]);
      if (!cache.has(key)) {
        const rows = singleRow ? single.all(requestedId) : occupants.all(hall, lamp);
        const people = rows.map(memberInfo);
        const binding = find?.get(hall, lamp);
        // 같은 자리에 신청자가 많아도 상세 목록과 서명용 요약은 한 번만 만든다.
        cache.set(key, {
          people, binding,
          participants: people.map(({ name, month }) => ({ name, month })),
          fingerprint: createHash('sha256').update(JSON.stringify([
            people, binding, rosterVersion, binding ? null : unlinked.get(key),
          ])).digest(),
        });
      }
      const { people, binding, participants, fingerprint } = cache.get(key);
      const current = requestedId !== null ? people.find(p => p.id === requestedId)
        : people.length === 1 ? people[0] : null;
      if (requestedId !== null && !current) throw new Error(stale);
      const issue = !people.length ? '현재 명단에 이 자리의 신청자가 없습니다.'
        : people.length > 1 ? '같은 법당과 인등번호에 신청자가 여러 명입니다.' : current.issue;
      const memberId = current?.id ?? null;
      const name = current?.name ?? '';
      const changed = !!binding && !issue && binding.name_hash !== nameHash(binding.version, name);
      // 토큰에는 자리 식별자만 담고, 미리본 모든 신청자와 해당 연결의 버전을 로그인별로 검증한다.
      const seat = Buffer.from(JSON.stringify([hall, lamp, memberId])).toString('base64url');
      const signature = createHmac('sha256', secret).update(seat).update(fingerprint).digest('base64url');
      const token = seat + '.' + signature;
      // 화면은 행 토큰으로 조회한다. 발송 권한과 표시 상태의 유효 범위만 분리한다.
      const statusKey = binding && current && !issue && !changed
        ? createHmac('sha256', secret).update(JSON.stringify([binding.version, memberId, name])).digest('base64url')
        : undefined;
      if (statusKey) delivery?.observe(statusKey, token);
      return {
        memberId, hall, lamp, name, deviceId: binding?.device_id ?? null, issue, changed,
        token, statusKey, participants,
      };
    }

    function validate(token) {
      if (typeof token !== 'string' || !token) throw new Error(stale);
      let fields;
      try { fields = JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString()); }
      catch { throw new Error(stale); }
      if (!Array.isArray(fields) || fields.length !== 3 ||
          typeof fields[0] !== 'string' || typeof fields[1] !== 'string' ||
          !(fields[2] === null || Number.isSafeInteger(fields[2]))) throw new Error(stale);
      const item = describe(...fields);
      if (item.token !== token) throw new Error(stale);
      return item;
    }

    return {
      verified(token) {
        const item = validate(token);
        if (item.issue || item.changed || !item.deviceId) throw Error(stale);
        return item;
      },
      page(ids) {
        const result = [];
        for (const id of ids) {
          const seat = byId.get(id);
          if (seat) result.push(describe(seat.hall, seat.lamp, id));
        }
        return result;
      },
      list() {
        if (!hasTable) return [];
        return db.prepare('SELECT hall, lamp FROM label_bindings ORDER BY hall, lamp').all()
          .map(({ hall, lamp }) => describe(hall, lamp));
      },
      save(token, deviceId) {
        const item = validate(token);
        delivery?.checkBinding(item.deviceId, deviceId);
        if (item.issue) throw new Error(item.issue);
        if (!hasTable) db.exec(createBindings);
        const existing = db.prepare('SELECT hall, lamp FROM label_bindings WHERE device_id=?').get(deviceId);
        if (existing && (existing.hall !== item.hall || existing.lamp !== item.lamp)) {
          throw new Error('이미 다른 자리에 연결된 라벨 ID입니다. 전체 명패 목록에서 확인해 주세요.');
        }
        const version = randomUUID();
        db.prepare(`
          INSERT INTO label_bindings (hall, lamp, device_id, name_hash, version, updated_at)
          VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(hall, lamp) DO UPDATE SET
            device_id=excluded.device_id, name_hash=excluded.name_hash,
            version=excluded.version, updated_at=excluded.updated_at
        `).run(item.hall, item.lamp, deviceId, nameHash(version, item.name), version, new Date().toISOString());
        return queries(rosterVersion).page([item.memberId])[0];
      },
      unlink(token) {
        const item = validate(token);
        delivery?.checkBinding(item.deviceId);
        if (!item.deviceId) throw new Error(stale);
        db.prepare('DELETE FROM label_bindings WHERE hall=? AND lamp=?').run(item.hall, item.lamp);
        unlinked.set(JSON.stringify([item.hall, item.lamp]), randomUUID());
        return true;
      },
    };
  }

  const delivery = store && require('./labelDelivery.cjs')(ipc, store,
    tokens => run(true, q => tokens.map(token => q.verified(token))),
    undefined, () => run(true, q => q.list(), {list:true}));
  ipc.handle('get-labels-page-state', (_, ids) => {
    if (!Array.isArray(ids) || ids.length > 1000 || !ids.every(id => Number.isSafeInteger(id) && id > 0)) {
      throw new Error('명패를 조회할 신청자 목록을 확인해 주세요.');
    }
    return ids.length ? run(false, q => q.page(ids)) : [];
  });
  ipc.handle('list-label-bindings', () => run(false, q => q.list(), { list: true }));
  ipc.handle('save-label-binding', (_, payload) => {
    const id = text(payload?.deviceId);
    if (!id || id.length > 128 || /[\s\p{Cc}\p{Cf}]/u.test(id)) {
      throw new Error('라벨 ID는 공백 없이 1~128자로 입력해 주세요.');
    }
    return run(true, q => q.save(payload?.token, id));
  });
  ipc.handle('unlink-label-binding', (_, payload) => run(true, q => q.unlink(payload?.token)));

  return () => {
    disposed = true;
    delivery?.close();
    db?.close();
  };
};
