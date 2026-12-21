import { isDeepStrictEqual as equal } from 'node:util';

export function rulesClient(project, token, request = fetch) {
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project) || !token) throw Error('Firebase 배포 인증 누락');
  const root = 'projects/' + project;
  const release = root + '/releases/cloud.firestore';
  function checked(name) {
    if (typeof name !== 'string' || !name.startsWith(root + '/rulesets/') ||
        !/^[a-zA-Z0-9_-]+$/.test(name.slice((root + '/rulesets/').length))) throw Error('잘못된 규칙 경로');
    return name;
  }
  async function api(path, method = 'GET', body) {
    const response = await request('https://firebaserules.googleapis.com/v1/' + path, {
      method, redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    if (!response.ok) throw Error('Firestore 규칙 API ' + method + ' HTTP ' + response.status);
    return response.json();
  }
  async function current() {
    const result = await api(release);
    if (result.name !== release) throw Error('다른 프로젝트의 규칙입니다.');
    return checked(result.rulesetName);
  }
  async function source(name) {
    const result = await api(checked(name));
    if (result.name !== name || !result.source?.files?.length) throw Error('규칙 백업 확인 실패');
    return result.source;
  }
  const patch = rulesetName => api(release, 'PATCH', {release:{ name: release, rulesetName: checked(rulesetName) }});
  async function verify(name, expected) {
    if (await current() !== name || !equal(await source(name), expected)) throw Error('활성 규칙 검증 실패');
  }
  return {
    current, source, patch, verify,
    async prepare(content, appOnly) {
      const before = await current();
      const original = await source(before);
      const target = {files:[{name:'firestore.spark.rules',content}]};
      const matches = s => s.files.length === 1 && s.files[0].content === content;
      if (matches(original)) return {before, original, after:before, desired:original};
      if (appOnly) throw Error('앱 단독 배포 중단. 적용된 규칙이 저장소와 다릅니다.');
      const test = await api(root + ':test', 'POST', {source:target});
      if (test.issues?.some(issue => issue.severity !== 'WARNING')) throw Error('Firestore 규칙 컴파일 오류');
      const after = checked((await api(root + '/rulesets','POST',{source:target})).name);
      const desired = await source(after);
      if (!matches(desired)) throw Error('생성된 규칙 내용 불일치');
      return {before, original, after, desired};
    },
  };
}

async function retry(operation, attempts, pause) {
  for (let i = 1; ; i++) {
    try { return await operation(); } catch (error) {
      if (i >= attempts) throw error;
      await pause(i);
    }
  }
}

// An API may commit even when its response times out. Always re-read before compensating.
export async function restore(state, rules, feed, pause) {
  const {before, original, after, previous, next} = state;
  // Roll back independently. A hung file download must not delay a rules change.
  // Read again after a short interval: the first read can race a timed-out write.
  const tasks = [];
  if (state.publishing) {
    tasks.push(retry(async () => {
      const latest = await feed.read();
      if (!equal(latest.data, previous.data)) {
        if (!equal(latest.data, next)) throw Error('외부에서 변경한 업데이트 목록을 덮어쓸 수 없습니다.');
        await feed.write(previous.data, latest.rev);
      }
      await pause(1);
      if (!equal((await feed.read()).data, previous.data)) throw Error('Dropbox 원복 불일치');
    }, 3, pause));
  }
  if (before !== after) {
    tasks.push(retry(async () => {
      const active = await rules.current();
      if (active === after) await rules.patch(before);
      else if (active !== before) throw Error('외부에서 변경한 Firebase 규칙을 덮어쓸 수 없습니다.');
      await pause(1);
      await rules.verify(before, original);
    }, 4, pause));
  }
  const results = await Promise.allSettled(tasks);
  const failures = results.filter(r => r.status === 'rejected').map(r => r.reason);
  if (failures.length) throw new AggregateError(failures, '자동 원복 미완료. 이전 규칙 ' + before);
}

export async function prepareSite({rules, feed, content, appOnly, compose}) {
  const previous = await feed.read();
  const next = compose(previous.data);
  return {previous, next, ...await rules.prepare(content, appOnly)};
}

export async function publishSite(options) {
  const {rules, feed, save, prepared, pause = i => new Promise(resolve => setTimeout(resolve, 1500 * i)),
    cancelled = () => false} = options;
  const state = prepared ?? await prepareSite(options);
  const {previous, next} = state;
  if (prepared && !equal(await feed.read(), previous)) throw Error('백업 후 Dropbox 목록이 변경되었습니다.');
  const {before, original, after, desired} = state;
  const check = () => { if (cancelled()) throw Error('배포 취소'); };
  await rules.verify(before, original);
  check();
  save(state);
  try {
    if (before !== after) await rules.patch(after);
    await rules.verify(after, desired);
    check();
    state.publishing = true;
    save(state);
    await feed.write(next, previous.rev);
    await retry(async () => { check(); await feed.verify(next); }, 6, pause);
    // A public shared link can be served from cache even after another publisher changed the file.
    if (!equal((await feed.read()).data, next)) throw Error('Dropbox 저장 정보와 공개 정보가 다릅니다.');
    await rules.verify(after, desired);
    check();
    save({...state, done:true});
  } catch (failure) {
    try {
      await restore(state, rules, feed, pause);
      save({...state, done:true, rolledBack:true});
    } catch (rollback) {
      throw new AggregateError([failure, rollback], '배포 실패 및 원복 확인 필요. 이전 규칙 ' + before);
    }
    throw new Error('이 현장 배포 중단 및 원복 확인 완료. ' + failure.message, {cause:failure});
  }
}
