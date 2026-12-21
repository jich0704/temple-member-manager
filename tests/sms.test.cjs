const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

// Never load a real sender, even for the error-path tests.
const solapi = require.resolve('solapi');
class MockService {}
require.cache[solapi] = { exports: { SolapiMessageService: MockService } };
const setupSms = require('../electron/services/smsService.cjs');
const setupAuto = require('../electron/services/autoSmsService.cjs');
delete require.cache[solapi];

const a = { phone: '001', 위치명: 'A', 동참자: 'A', 대주: 'A', 인등번호: '01', 최종납부월: '2030-01' };
const b = { ...a, 인등번호: '02', phone: '002' };
const response = (registeredSuccess, registeredFailed, phones = []) => ({
  groupInfo: { count: { registeredSuccess, registeredFailed } },
  failedMessageList: phones.map(to => ({ to })),
});

function fixture(t, rows = [a, b], validate = () => {}, canSend = () => true, restorePending = () => false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'temple-sms-'));
  const handlers = {};
  const ipc = { handle: (name, fn) => { handlers[name] = fn; } };
  const app = { getPath: () => dir };
  const session = { solapiApiKey: 'test', solapiApiSecret: 'test', solapiSenderNumber: '0200000000' };
  let active = false;
  const credentials = () => active ? session : null;
  const config = {
    time: '09:00', enabled: true, locationEnabled: { A: true },
    rules: [{ enabled: true, type: '1week', template: '{대주} {만료일} {남은일수}' }],
  };
  const state = { autoSmsConfig: config };
  const store = { get: key => state[key], set: (key, value) => { state[key] = value; } };
  const repository = { getAutoSmsCandidates: () => rows };
  const calls = [];
  const replies = [];
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push({ url, options });
    calls.push(JSON.parse(options.body).messages);
    const result = replies.shift();
    if (result instanceof Error) throw result;
    if (result instanceof Response) return result;
    return Response.json(result ?? {});
  });
  let tick;
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2030, 0, 31, 9).getTime() });
  t.mock.method(global, 'setInterval', cb => { tick = cb; });
  const sms = setupSms(ipc, credentials, app, validate, canSend);
  const dispose = setupAuto(ipc, store, credentials, app, sms.saveSmsHistory, repository, sms.getSendOutcome, sms.getFailedTargetsFromError, canSend, restorePending, () => Boolean(state.updatePending));
  t.after(() => {
    dispose();
    for (const name of ['auto-sms-log.json', 'sms-history.json', 'sms-history.db']) {
      fs.rmSync(path.join(dir, name), { force: true });
    }
    fs.rmdirSync(dir);
  });
  const run = async (minutes = 0) => {
    await Promise.resolve(); // Let the startup check finish with no active session.
    active = true;
    t.mock.timers.tick(minutes * 60000);
    await tick();
  };
  return { ipc, dir, session, requests, config, handlers, run, calls, replies, state, sms, dispose, history: handlers['get-sms-history'] };
}

test('a failed online authorization reserves nothing, then a verified batch runs only once locally', async t => {
  const f = fixture(t, [a]);
  f.ipc.authorizeSms = async () => false;
  await f.run();
  assert.equal(f.state.lastAutoSmsRunDate, undefined);
  assert.equal(fs.existsSync(path.join(f.dir,'auto-sms-log.json')), false);
  const result = await f.handlers['send-sms'](null,{targets:[a],message:'test'});
  assert.equal(result.success,false);
  assert.equal(f.calls.length,0);
  f.ipc.authorizeSms = async () => true;
  f.replies.push(response(1,0));
  await f.run(1);
  await f.run(1);
  assert.equal(f.calls.length,1);
});

test('a pending update blocks enabling the schedule but allows switching it off', async t => {
  const f = fixture(t);
  f.state.updatePending = true;
  assert.throws(() => f.handlers['save-auto-sms-config'](null, f.config), /업데이트 검사/);
  assert.equal(f.handlers['save-auto-sms-config'](null, { ...f.config, enabled: false }), true);
  assert.equal(f.handlers['get-auto-sms-config']().enabled, false);
  await f.run();
  assert.equal(f.calls.length, 0);
  f.state.updatePending = false;
  assert.equal(f.handlers['save-auto-sms-config'](null, f.config), true);
});

test('pending restore reports automatic SMS off and rejects attempts to enable until recovery', async t => {
  let pending = true;
  const f = fixture(t, [a], undefined, () => !pending, () => pending);
  assert.equal(f.handlers['get-auto-sms-config']().enabled, false);
  assert.throws(() => f.handlers['save-auto-sms-config'](null, f.config), /복원/);
  await f.run();
  assert.equal(f.calls.length, 0);
  assert.equal(f.dispose.isRunning(), false);
  pending = false;
  assert.equal(f.handlers['save-auto-sms-config'](null, f.config), true);
});

test('restore guard can observe active manual and scheduled requests until their response is recorded', async t => {
  const f = fixture(t, [a]);
  f.replies.push(response(1, 0), response(1, 0));
  const scheduled = f.run();
  await Promise.resolve();
  assert.equal(f.dispose.isRunning(), true);
  await scheduled;
  assert.equal(f.dispose.isRunning(), false);
  const manual = f.handlers['send-sms'](null, { targets: [a], message: 'test' });
  assert.equal(f.sms.isSending(), true);
  await manual;
  assert.equal(f.sms.isSending(), false);
});

test('failed count survives absent detail, retry once after 15 minutes, then stop for the day', async t => {
  const f = fixture(t);
  f.replies.push(response(0, 2), response(0, 2));
  await f.run();
  const [item] = f.history();
  assert.equal(item.deliveryStatus, 'failed');
  assert.equal(item.failedCount, 2);
  await f.run(14);
  assert.equal(f.calls.length, 1);
  await f.run(1);
  await f.run(15);
  assert.equal(f.calls.length, 2);
});

test('duplicate rows, opt-outs and disabled locations excluded, separate lamps preserved', async t => {
  const f = fixture(t, [a, a, { ...b, phone: a.phone }, { ...b, 인등번호: '03', DM: '미동의' }, { ...b, 위치명: 'B' }]);
  f.replies.push(response(2, 0));
  await f.run();
  assert.deepEqual(f.calls[0].map(m => m.to), ['001', '001']);
  assert.equal(f.calls[0][0].text, 'A 2030-01-31 0');
  f.state.lastAutoSmsRunDate = null;
  await f.run();
  assert.equal(f.calls.length, 1);
});

test('label display formatting leaves automatic SMS deduplication and opt-outs on their original keys', async t => {
  const rows = [{ ...a, 인등번호: 7 }];
  const f = fixture(t, rows);
  f.replies.push(response(1, 0));
  await f.run();
  assert.equal(f.calls.length, 1);
  rows[0].excelLampDisplay = '007';
  f.state.lastAutoSmsRunDate = null;
  await f.run();
  assert.equal(f.calls.length, 1);
  rows.splice(0, 1, { ...b, 인등번호: 8, excelLampDisplay: '008' }, { ...b, 인등번호: 8, DM: '미동의' });
  f.state.lastAutoSmsRunDate = null;
  await f.run();
  assert.equal(f.calls.length, 1);
  assert.match(f.history()[0].errorMsg, /보류/);
});

test('legacy default and dedup records retained while custom templates remain unchanged', async t => {
  const f = fixture(t);
  const legacy = '[만료 1주 전 안내]\n{대주}님, 인등 만료가 1주 남았습니다.';
  f.config.rules[0].template = legacy;
  fs.writeFileSync(path.join(f.dir, 'auto-sms-log.json'), JSON.stringify({ 'A_01__A_A_1week_2030-01': 'old' }));
  f.replies.push(response(1, 0));
  await f.run();
  assert.deepEqual(f.calls[0].map(m => m.to), ['002']);
  assert.match(f.calls[0][0].text, /2030-01-31/);
  assert.equal(f.config.rules[0].template, legacy);
  f.config.rules[0].template = 'custom';
  assert.equal(f.handlers['get-auto-sms-config']().rules[0].template, 'custom');
});

test('legacy receipts and pending reservations override conflicting retry keys', async t => {
  const f = fixture(t);
  const log = {};
  for (const member of [a,b]) {
    log['A_'+member.인등번호+'__A_A_1week_2030-01'] = member===a?'accepted':{pending:true};
    log[JSON.stringify(['A','lamp',member.인등번호,'A','','A','A','1week','2030-01'])] =
      {retryDay:'2030-1-31',phone:member.phone};
  }
  fs.writeFileSync(path.join(f.dir,'auto-sms-log.json'),JSON.stringify(log));
  f.state.lastAutoSmsRunDate='2030-1-31';
  f.state.autoSmsRetryAt=1;
  await f.run();
  assert.equal(f.calls.length,0);
});

test('partial failures retry only the confirmed number, never a later addition', async t => {
  const rows = [a, b];
  const f = fixture(t, rows);
  f.replies.push(response(1, 1, [b.phone]), response(1, 0));
  await f.run();
  rows.push({ ...a, 인등번호: '03' });
  await f.run(15);
  assert.deepEqual(f.calls[1].map(m => m.to), [b.phone]);
  assert.equal(f.history()[0].deliveryStatus, 'success');
});

test('unconfirmed results are never auto-retried, even after resetting the daily marker', async t => {
  const f = fixture(t);
  f.replies.push(new Error('timeout'));
  await f.run();
  assert.equal(f.history()[0].deliveryStatus, 'unknown');
  f.state.lastAutoSmsRunDate = null;
  await f.run(60);
  assert.equal(f.calls.length, 1);
  assert.equal(f.sms.getSendOutcome({}, 1).deliveryStatus, 'unknown');
  assert.equal(f.sms.getSendOutcome(response(0, 0), 2).deliveryStatus, 'unknown');
});

test('ambiguous partial failure does not resend a shared phone number', async t => {
  const f = fixture(t, [a, { ...b, phone: a.phone }]);
  f.replies.push(response(1, 1, [a.phone]));
  await f.run();
  await f.run(15);
  assert.equal(f.calls.length, 1);
  assert.match(f.history()[0].errorMsg, /보류/);
});

test('auto scheduler stops on logout and manual send validates targets before submission', async t => {
  const f = fixture(t, [], () => { throw new Error('stale'); });
  f.dispose();
  await f.run();
  t.mock.method(console, 'error', () => {});
  const result = await f.handlers['send-sms'](null, { targets: [a], message: 'test' });
  assert.equal(result.error, 'stale');
  assert.equal(f.calls.length, 0);
});

test('manual send excludes DM opt-outs and retains all prior history beyond 100 records', async t => {
  const f = fixture(t, []);
  fs.writeFileSync(path.join(f.dir, 'sms-history.json'), JSON.stringify(Array.from({ length: 100 }, (_, id) => ({ id }))));
  f.replies.push(response(1, 0));
  await f.run();
  const result = await f.handlers['send-sms'](null, { targets: [a, { ...b, DM: 'Unchecked' }], message: 'test' });
  assert.deepEqual(f.calls[0].map(m => m.to), [a.phone]);
  assert.equal(result.deliveryStatus, 'partial');
  assert.equal(f.history().length, 101);
  assert.equal(f.history().at(-1).id, 99);
});

test('damaged duplicate log is preserved and blocks sending', async t => {
  const f = fixture(t);
  const file = path.join(f.dir, 'auto-sms-log.json');
  fs.writeFileSync(file, 'broken');
  t.mock.method(console, 'error', () => {});
  await f.run();
  assert.equal(f.calls.length, 0);
  assert.equal(fs.readFileSync(file, 'utf8'), 'broken');
});

test('legacy contradictory result is displayed correctly without overwriting history', t => {
  const f = fixture(t);
  const file = path.join(f.dir, 'sms-history.json');
  const raw = JSON.stringify([{
    success: true, deliveryStatus: 'success', successCount: 0, failedCount: 0,
    targets: [a, b], result: response(0, 2),
  }]);
  fs.writeFileSync(file, raw);
  const [item] = f.history();
  assert.equal(item.deliveryStatus, 'failed');
  assert.equal(item.failedCount, 2);
  assert.equal(fs.readFileSync(file, 'utf8'), raw);
});

test('503 reaches the transport only once and an ambiguous acceptance is never retried', async t => {
  const f = fixture(t, [a]);
  f.replies.push(new Response('{}', { status: 503 }));
  await f.run();
  await f.run(20);
  assert.equal(f.calls.length, 1);
  const { url, options } = f.requests[0];
  assert.equal(url, 'https://api.solapi.com/messages/v4/send-many/detail');
  assert.equal(options.method, 'POST');
  assert.equal(options.redirect, 'error');
  const { date, salt, signature } = Object.fromEntries(options.headers.Authorization.slice(12).split(', ').map(pair => pair.split('=')));
  assert.equal(signature, require('node:crypto').createHmac('sha256', 'test').update(date + salt).digest('hex'));
  assert.equal(f.history()[0].deliveryStatus, 'unknown');
  f.replies.push(new Response('{}', { status: 503 }));
  const manual = await f.handlers['send-sms'](null, { targets: [a], message: 'test' });
  assert.equal(manual.deliveryStatus, 'unknown');
  assert.equal(f.calls.length, 2);
});

test('invalid sender stays local without creating a pending reservation, corrected number works the same day', async t => {
  const f = fixture(t, [a]);
  f.session.solapiSenderNumber = '---';
  await f.run();
  const manual = await f.handlers['send-sms'](null, { targets: [a], message: 'test' });
  assert.equal(manual.deliveryStatus, 'failed');
  assert.match(manual.error, /발신번호/);
  assert.equal(f.calls.length, 0);
  assert.equal(fs.existsSync(path.join(f.dir, 'auto-sms-log.json')), false);
  f.session.solapiSenderNumber = '02-0000-0000';
  f.replies.push(response(1, 0));
  await f.run(1);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0][0].from, '0200000000');
});

test('Excel aliases and whitespace preserve old suppression entries and collapse equal records', async t => {
  const alias = { ...b, 위치명: '', 인등위치: 'A' };
  const f = fixture(t, [a, { ...a, 인등번호: '01 ' }, alias]);
  fs.writeFileSync(path.join(f.dir, 'auto-sms-log.json'), JSON.stringify({ '미지정_02__A_A_1week_2030-01': 'old' }));
  f.replies.push(response(1, 0));
  await f.run();
  assert.deepEqual(f.calls[0].map(x => x.to), ['001']);
});

test('conflicting recipients for one lamp produce an explicit hold instead of choosing a row', async t => {
  const first = { ...a, 대주: '', 동참자: '', name: 'first' };
  const second = { ...first, name: 'second', phone: '002' };
  const f = fixture(t, [first, second]);
  await f.run();
  assert.equal(f.calls.length, 0);
  assert.equal(f.history()[0].failedCount, 2);
  assert.match(f.history()[0].errorMsg, /보류/);
});

test('mid-sync guard holds both manual and automatic send until the current list is ready', async t => {
  let ready = false;
  const f = fixture(t, [a], () => {}, () => ready);
  await f.run();
  const manual = await f.handlers['send-sms'](null, { targets: [a], message: 'test' });
  assert.equal(manual.deliveryStatus, 'failed');
  assert.equal(f.calls.length, 0);
  ready = true;
  f.replies.push(response(1, 0));
  await f.run(1);
  assert.equal(f.calls.length, 1);
});

test('10,001 recipients split into safe batches with isolated results and guard revalidation', async t => {
  const rows = Array.from({ length: 10001 }, (_, i) => ({
    ...a, index: i + 1, 인등번호: String(i + 1), phone: String(100000 + i),
  }));
  let ready = true;
  const f = fixture(t, rows, () => {}, () => ready);
  f.replies.push(response(10000, 0), response(1, 0));
  await f.run();
  assert.deepEqual(f.calls.map(batch => batch.length), [10000, 1]);
  f.replies.push(response(10000, 0), new Response('{}', { status: 503 }));
  const manual = await f.handlers['send-sms'](null, { targets: rows, message: 'test' });
  assert.equal(manual.deliveryStatus, 'unknown');
  assert.equal(manual.successCount, 10000);
  assert.deepEqual(f.calls.map(batch => batch.length), [10000, 1, 10000, 1]);
  f.replies.push(response(10000, 0));
  const pending = f.handlers['send-sms'](null, { targets: rows, message: 'test' });
  ready = false;
  const result = await pending;
  assert.equal(result.deliveryStatus, 'partial');
  assert.equal(result.failedCount, 1);
  assert.equal(f.calls.length, 5);
});

test('request rejection is reported as failed rather than pending and is not retried unchanged', async t => {
  const f = fixture(t, [a]);
  f.replies.push(Response.json({ errorMessage: 'request rejected' }, { status: 400 }));
  await f.run();
  await f.run(20);
  assert.equal(f.calls.length, 1);
  assert.equal(f.history()[0].deliveryStatus, 'failed');
  assert.match(f.history()[0].errorMsg, /rejected/);
});

test('retry survives a sync guard interrupt between an initial failure and the remaining rules', async t => {
  let ready = true;
  const f = fixture(t, [a, b], () => {}, () => ready);
  f.config.rules.push({ enabled: false, type: '1month', template: 'later' });
  const first = Response.json(response(1, 1, [b.phone]));
  const json = first.json.bind(first);
  first.json = async () => { ready = false; return json(); };
  f.replies.push(first, response(1, 0));
  await f.run();
  assert.equal(f.state.lastAutoSmsRunDate, undefined);
  ready = true;
  await f.run(1);
  await f.run(13);
  assert.equal(f.calls.length, 1);
  await f.run(1);
  assert.deepEqual(f.calls[1].map(message => message.to), [b.phone]);
  await f.run(15);
  assert.equal(f.calls.length, 2);
});

test('interrupted retry already due when sync completes is processed on the next tick', async t => {
  let ready = true;
  const f = fixture(t, [a], () => {}, () => ready);
  f.config.rules.push({ enabled: false, type: '1month' });
  const first = Response.json(response(0, 1));
  first.json = async () => { ready = false; return response(0, 1); };
  f.replies.push(first, response(1, 0));
  await f.run();
  ready = true;
  await f.run(20);
  assert.equal(f.calls.length, 2);
  assert.equal(f.state.autoSmsRetryAt, 0);
});

test('recent lookup rejects unrelated or inconsistent failures, including during v1 rebuild', t => {
  const f = fixture(t);
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(f.dir, 'sms-history.db'));
  const targets = [{ name: 'A', phone: '001', memberIndex: 1 }, { name: 'B', phone: '002', memberIndex: 2 }];
  const latest = targets.map(target => ({ ...target, index: target.memberIndex }));
  const entry = { date: '2030-01-03', deliveryStatus: 'partial', targets,
    successCount: 1, failedCount: 1, failedTargets: [{ phone: '999' }] };
  const payload = JSON.stringify(entry);
  try {
    db.exec('CREATE TABLE history(seq INTEGER PRIMARY KEY, accepted INTEGER, payload TEXT); CREATE TABLE recent(phone TEXT); PRAGMA user_version=1;');
    db.prepare('INSERT INTO history(accepted,payload) VALUES (0,?)').run(payload);
    assert.deepEqual(f.handlers['get-sms-history'](null, { latest }), [null, null]);
    assert.equal(db.prepare('SELECT payload FROM history').get().payload, payload);
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 2);
    f.sms.saveSmsHistory({ ...entry, failedTargets: [targets[1]], successCount: 2 });
    assert.deepEqual(f.handlers['get-sms-history'](null, { latest }), [null, null]);
    f.sms.saveSmsHistory({ ...entry, failedTargets: [targets[1]] });
    assert.deepEqual(f.handlers['get-sms-history'](null, { latest }), [entry.date, null]);
  } finally { db.close(); }
});

for (const source of ['excel', 'mdb']) {
  test(source + ' replacement preserves recent dates only for the same person and lamp', async t => {
    const f = fixture(t, []);
    const repo = require('../electron/services/memberRepository.cjs')(f.dir);
    try {
      const replace = () => {
        const first = { ...a, name: 'same', mdbReceiveMemberId: 21 };
        const rows = [first, { ...first, 인등번호: '02', mdbReceiveMemberId: 22 }];
        if (source === 'excel') repo.replaceFromExcel(rows);
        else {
          repo.beginMdbFullSync('test');
          repo.stageMdbRows('test', rows);
          repo.commitMdbFullSync('test');
        }
        return repo.loadAll().sort((x, y) => x.인등번호.localeCompare(y.인등번호));
      };
      await f.run();
      const [original] = replace();
      f.replies.push(response(1, 0));
      await f.handlers['send-sms'](null, { targets: [original], message: 'mock' });
      const [current, other] = replace();
      assert.notEqual(current.index, original.index);
      const latest = [current, other, { ...original, 인등번호: '03' }, { ...current, name: 'another' }];
      assert.deepEqual(f.handlers['get-sms-history'](null, { latest }), [f.history()[0].date, null, null, null]);
    } finally {
      repo.close();
      for (const name of ['members.db', 'members.db-wal', 'members.db-shm']) {
        fs.rmSync(path.join(f.dir, name), { force: true });
      }
    }
  });
}

test('zero targets or disabled halls do not consume the day; no resend after successful correction',async t=>{
  const f=fixture(t,[a]);
  f.config.locationEnabled={A:false};
  await f.run();
  assert.equal(f.state.lastAutoSmsRunDate,undefined);
  f.handlers['save-auto-sms-config'](null,{ ...f.config, locationEnabled:{B:true} });
  await f.run(1);
  assert.equal(f.state.lastAutoSmsRunDate,undefined);
  f.handlers['save-auto-sms-config'](null,{ ...f.config, locationEnabled:{A:true} });
  f.replies.push(response(1,0));
  await f.run(1);
  await f.run(1);
  assert.equal(f.calls.length,1);
});
test('missing tokens never reach manual or scheduled transports and aliases preserve zero',async t=>{
  const f=fixture(t,[a]);
  f.config.rules[0].template='{생일}';
  await f.run();
  await f.handlers['send-sms'](null,{targets:[a],message:'안내 {notfound}'});
  assert.equal(f.calls.length,0);
  const render=require('../electron/services/smsPolicy.cjs').renderSms;
  const msg=render('{위치명} {가족순서} {최종납부월}',{인등위치:'A',가족순서:0,납부만료월:'2027-04'});
  assert.equal(msg.text,'A 0 2027-04');
  assert.equal(msg.error,undefined);
  assert.ok(render('{미상}',{}).error);
  assert.equal(render('{대주}',{대주:'{이름}'}).text,'{이름}');
});
