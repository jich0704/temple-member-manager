import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { checkDestination, deploymentSites, stageName } from './release-sites.mjs';
import { recoveryRecord, recoverFromRecord, retryRecovery } from './site-recovery.mjs';
import { prepareSite, publishSite, restore, rulesClient } from './site-rules.mjs';
import { joinDropboxPath, loadDropboxConfig, refreshAccessToken, downloadSmallJson,
  uploadSmallFile, verifyPublicManifest, verifyBinaryLink, pruneOldReleases, deletePath } from './dropbox-api.mjs';
import updater from '../electron/services/dropboxUpdateProvider.cjs';

const read = path => JSON.parse(readFileSync(path, 'utf8'));
const pause = i => new Promise(resolve => setTimeout(resolve, 1000 * i));

export function identity(project, config) {
  let account;
  try { account = JSON.parse(config)[project]; } catch { throw Error('Firebase 배포 인증 설정을 확인하세요.'); }
  if (!account || !/^projects\/\d+\/locations\/global\/workloadIdentityPools\/[\w-]+\/providers\/[\w-]+$/.test(account.provider)
      || !/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(account.email)
      || !account.email.endsWith('@' + project + '.iam.gserviceaccount.com')) {
    throw Error('해당 프로젝트 전용 배포 계정 또는 인증 공급자가 없습니다.');
  }
  return account;
}

export function assemble(site, previous, parts, version) {
  checkDestination(previous, site.projectId);
  const next = {...previous, projectId:site.projectId};
  if (!parts.length) throw Error('배포할 설치 파일이 없습니다.');
  for (const {platform, deployment, manifestUrl, entry} of parts) {
    if (!['win','mac'].includes(platform) || deployment !== site.id || entry.projectId !== site.projectId ||
        entry.version !== version || manifestUrl !== parts[0].manifestUrl ||
        !Number.isSafeInteger(entry.size) || entry.size <= 0 || !/^[A-Za-z0-9+/]{86}==$/.test(entry.sha512)) {
      throw Error('준비된 설치 파일의 대상 또는 버전 불일치');
    }
    const current = previous[platform]?.version || (platform === 'win' && previous.version);
    if (current && updater.compareSemver(version, current) < 0) throw Error('이전 버전 배포 차단');
    updater.dropboxDownloadUrl(manifestUrl, '.json');
    if (platform === 'win') {
      updater.dropboxDownloadUrl(entry.installerUrl, '.exe');
      Object.assign(next, {version, installerUrl:entry.installerUrl, sha512:entry.sha512, size:entry.size});
    } else {
      if (!entry.dmgUrl && !entry.zipUrl) throw Error('macOS 링크 누락');
      if (entry.dmgUrl) updater.dropboxDownloadUrl(entry.dmgUrl, '.dmg');
      if (entry.zipUrl) updater.dropboxDownloadUrl(entry.zipUrl, '.zip');
      next.version ||= version;
    }
    next[platform] = entry;
  }
  return next;
}

async function main(env, mode) {
  if (env.GITHUB_REF !== 'refs/heads/production' || !['identity','prepare','publish','recover','rescue'].includes(mode)) throw Error('배포 대상 확인 실패');
  const site = deploymentSites(env, {isolate:true}).find(s => s.id === env.DEPLOYMENT_ID);
  if (site?.error) throw site.error;
  if (!site) throw Error('현장 설정 변경 감지');
  if (mode === 'identity') {
    const {provider,email} = identity(site.projectId, env.FIREBASE_RULES_WIF_JSON);
    appendFileSync(env.GITHUB_OUTPUT, 'provider='+provider+'\nemail='+email+'\n');
    return;
  }
  const journal = resolve(env.RUNNER_TEMP, 'release-' + site.id + '.json');
  if (mode === 'recover' && (!existsSync(journal) || read(journal).done)) return;
  const rules = rulesClient(site.projectId, env.RULES_ACCESS_TOKEN);
  const save = state => {
    writeFileSync(journal+'.tmp', JSON.stringify(state), {mode:0o600});
    renameSync(journal+'.tmp', journal);
  };
  const path = name => joinDropboxPath(site.folder, name);
  const feedPath = path('dropbox-latest.json');
  // A Dropbox outage must not prevent the independent Firebase rollback.
  let token;
  const access = async () => token ||= await refreshAccessToken(loadDropboxConfig());
  const parts = [];
  const feed = {
    read: async () => downloadSmallJson(await access(), feedPath, {withRevision:true}),
    write: async (data, revision) => uploadSmallFile(await access(), feedPath, JSON.stringify(data,null,2)+'\n', {revision}),
    async verify(next) {
      for (const {platform, manifestUrl, entry} of parts) {
        const data = await verifyPublicManifest(manifestUrl, entry.version, entry.size, platform);
        if (!equal(data, next)) throw Error('공개 업데이트 정보 불일치');
      }
    },
  };
  const backup = resolve(env.RUNNER_TEMP,'site-recovery.json');
  if (mode === 'rescue') {
    const record = read(backup);
    await retryRecovery(()=>recoverFromRecord({record,env,site,rules,feed,pause,
      revision:async rev => downloadSmallJson(await access(),'rev:'+rev,{withRevision:true}),
    }));
    console.log('별도 실행 환경에서 원복 확인 완료');
    return;
  }
  if (mode === 'recover') {
    const state = read(journal);
    await restore(state, rules, feed, pause);
    save({...state,done:true,rolledBack:true});
    console.log('중단된 배포 복구 완료');
    return;
  }
  const platforms = env.SITE_PLATFORM === 'both' ? ['win','mac'] : [env.SITE_PLATFORM];
  // Re-running a failed job does not re-stage the other OS.
  const stagedPath = platform => path(stageName(env,platform,env[platform.toUpperCase()+'_ATTEMPT']));
  for (const platform of platforms) {
    const data = await downloadSmallJson(await access(), stagedPath(platform));
    const digest = createHash('sha256').update(JSON.stringify(data)).digest('hex');
    if (data.platform !== platform || digest !== env[platform.toUpperCase()+'_DIGEST']) throw Error('설치 정보 검증 실패');
    if (platform === 'win') await verifyBinaryLink(data.entry.installerUrl, '.exe');
    if (data.entry.dmgUrl) await verifyBinaryLink(data.entry.dmgUrl, '.dmg');
    if (data.entry.zipUrl) await verifyBinaryLink(data.entry.zipUrl, '.zip');
    parts.push(data);
  }
  const version = read('package.json').version;
  const content = readFileSync(read('firebase.spark.json').firestore.rules,'utf8');
  const appOnly = execFileSync('git',['log','-1','--format=%s'],{encoding:'utf8'}).trim().endsWith(' [app-only]');
  const compose = previous=>assemble(site,previous,parts,version);
  const plan = journal + '.plan';
  if (mode === 'prepare') {
    const state = await prepareSite({rules,feed,content,appOnly,compose});
    writeFileSync(plan, JSON.stringify(state), {mode:0o600});
    writeFileSync(backup, JSON.stringify(recoveryRecord(state,env,site)), {mode:0o600});
    console.log('복구 정보 준비 완료');
    return;
  }
  const prepared=read(plan);
  if (!env.RECOVERY_ARTIFACT_ID || !equal(read(backup),recoveryRecord(prepared,env,site)) ||
      !equal(compose(prepared.previous.data),prepared.next) || prepared.desired.files[0].content !== content) {
    throw Error('복구 기록 저장 확인 실패');
  }
  let stopping = false;
  for (const name of ['SIGINT','SIGTERM']) process.on(name, () => { stopping = true; });
  await publishSite({
    rules, feed, prepared, cancelled:()=>stopping,
    save(state) {
      if (!existsSync(journal)) console.log('기존 Firestore 규칙 백업', state.before);
      save(state);
    },
  });
  console.log('현장별 규칙 및 업데이트 목록 검증 완료', site.id.slice(0,10));
  for (const platform of platforms) {
    try {
      await deletePath(await access(),stagedPath(platform));
      await pruneOldReleases(await access(),site.folder,{platform,keepVersions:2,protectedVersions:[version,prepared.previous.data[platform]?.version,prepared.previous.data.version].filter(Boolean)});
    } catch { console.warn('::warning::배포 성공 후 임시 파일 또는 구버전 정리 실패'); }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.env, process.argv[2]).catch(error => {
    console.error('::error::' + error.message);
    for (const cause of error.errors || []) console.error(cause.message);
    process.exitCode = 1;
  });
}
