import { createHash } from 'node:crypto';
import { restore } from './site-rules.mjs';

// Firestore may serialize the same object with fields in a different order.
const digest = value => createHash('sha256').update(JSON.stringify(value, (_, item) =>
  item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key=>[key,item[key]]))
    : item)).digest('hex');
const binding = (env, site) => digest([site.id,env.GITHUB_REPOSITORY,env.GITHUB_RUN_ID,env.GITHUB_RUN_ATTEMPT,env.GITHUB_SHA]);

// Keep URLs, credentials and rule source out of GitHub artifacts.
export function recoveryRecord(state, env, site) {
  const prefix = 'projects/' + site.projectId + '/rulesets/';
  const suffix = name => {
    if (!name.startsWith(prefix) || !/^[a-zA-Z0-9_-]+$/.test(name.slice(prefix.length))) throw Error('규칙 백업 대상 불일치');
    return name.slice(prefix.length);
  };
  const rev = state.previous.rev;
  if (typeof rev !== 'string' || !/^[a-zA-Z0-9]+$/.test(rev)) throw Error('백업 리비전 누락');
  return { binding:binding(env,site), rev, before:suffix(state.before), after:suffix(state.after),
    original:digest(state.original), previous:digest(state.previous.data), next:digest(state.next) };
}

export async function recoverFromRecord({record,env,site,rules,feed,revision,pause}) {
  if (record.binding !== binding(env,site) || !/^[a-zA-Z0-9]+$/.test(record.rev) ||
      ![record.before,record.after].every(x=>typeof x === 'string' && /^[a-zA-Z0-9_-]+$/.test(x)) ||
      ![record.original,record.previous,record.next].every(x=>/^[a-f0-9]{64}$/.test(x))) {
    throw Error('다른 현장 또는 다른 실행의 복구 기록입니다.');
  }
  const prefix = 'projects/' + site.projectId + '/rulesets/';
  const before = prefix + record.before;
  const after = prefix + record.after;
  // Do not make either service depend on the availability of the other.
  const original = async () => {
    const data = await rules.source(before);
    if (digest(data) !== record.original) throw Error('이전 규칙 내용 불일치');
    return data;
  };
  await restore({before,after,publishing:true,previous:{data:record.previous},next:record.next}, {
    current:rules.current,
    async patch() {
      await original();
      if (await rules.current() !== after) throw Error('복구 도중 규칙 변경 감지');
      await rules.patch(before);
    },
    async verify() { await rules.verify(before,await original()); },
  }, {
    async read() {
      const latest = await feed.read();
      return {data:digest(latest.data),rev:latest.rev};
    },
    async write(_, rev) {
      const old = await revision(record.rev);
      if (old.rev !== record.rev || digest(old.data) !== record.previous) throw Error('백업 리비전 내용 불일치');
      await feed.write(old.data,rev);
    },
  }, pause);
}

export async function retryRecovery(run, sleep = ms => new Promise(resolve=>setTimeout(resolve,ms))) {
  // Bounded to fit the dedicated job and its short-lived access token.
  const delays = [30000,120000,300000,600000];
  for (let i=0; ;i++) {
    try { return await run(); } catch (error) {
      if (i === delays.length || !(error instanceof AggregateError)) throw error;
      console.warn('::warning::복구 미완료. '+delays[i]/1000+'초 후 재확인');
      await sleep(delays[i]);
    }
  }
}
