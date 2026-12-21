import { createHash } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

// Preserve the original Dropbox path for the original project's installed clients.
export const originalProject = 'temple-member-manager';
export function stageName(env, platform, attempt = env.GITHUB_RUN_ATTEMPT) {
  const name = 'stage-' + env.GITHUB_RUN_ID + '-' + attempt + '-' + platform + '.json';
  if (!/^stage-\d+-\d+-(win|mac)\.json$/.test(name)) throw Error('잘못된 배포 실행 번호');
  if (Number(attempt) < 1 || Number(attempt) > Number(env.GITHUB_RUN_ATTEMPT)) throw Error('빌드 시도 번호 불일치');
  return name;
}
const keys = {
  apiKey: 'VITE_FIREBASE_API_KEY',
  authDomain: 'VITE_FIREBASE_AUTH_DOMAIN',
  projectId: 'VITE_FIREBASE_PROJECT_ID',
  storageBucket: 'VITE_FIREBASE_STORAGE_BUCKET',
  messagingSenderId: 'VITE_FIREBASE_MESSAGING_SENDER_ID',
  appId: 'VITE_FIREBASE_APP_ID',
};

export function deploymentSites(env, {isolate = false} = {}) {
  const primary = Object.fromEntries(Object.entries(keys).map(([key, name]) => [key, env[name]]));
  let extra;
  try { extra = JSON.parse(env.FIREBASE_SITES_JSON || '[]'); }
  catch { throw Error('FIREBASE_SITES_JSON에 웹 앱 설정 배열을 입력하세요.'); }
  if (!Array.isArray(extra) || extra.length > 255) throw Error('추가 현장 설정 배열을 확인하세요.');
  const catalog = [primary, ...extra];
  const root = (env.DROPBOX_DEPLOY_FOLDER || '').trim().replaceAll('\\','/').replace(/\/+$/, '');
  if (root.split('/').some(s => ['.', '..'].includes(s))) throw Error('Dropbox 기본 폴더를 확인하세요.');
  function validate(site, i) {
    if (i === 0 && primary.projectId !== originalProject) throw Error('기본 시험 프로젝트 ID가 일치하지 않습니다.');
    if (i !== 0 && site?.projectId === originalProject) throw Error('기본 시험 프로젝트를 추가 현장에 등록할 수 없습니다.');
    if (!site || typeof site !== 'object' ||
        Object.keys(site).some(k => !Object.hasOwn(keys,k) && k !== 'measurementId') ||
        Object.keys(keys).some(k => typeof site[k] !== 'string' || !site[k] || /\s/.test(site[k]))) {
      throw Error('현장 ' + i + '의 Firebase 웹 앱 설정 6개를 확인하세요. 서비스 계정 파일은 사용할 수 없습니다.');
    }
    const {projectId, appId, messagingSenderId, authDomain, storageBucket} = site;
    if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId) || catalog.filter(s=>s?.projectId === projectId).length !== 1
        || authDomain !== projectId + '.firebaseapp.com'
        || ![projectId+'.appspot.com',projectId+'.firebasestorage.app'].includes(storageBucket)
        || !/^\d+$/.test(messagingSenderId) || !appId.startsWith('1:'+messagingSenderId+':web:')
        || !/^1:\d+:web:[a-zA-Z0-9]+$/.test(appId)) {
      throw Error('현장 ' + i + '의 프로젝트 ID 중복 또는 웹 앱 설정 불일치');
    }
    const folder = i === 0 ? root : root + '/site-' + projectId;
    const settings = Object.fromEntries(Object.entries(keys).map(([key, name]) => [name, site[key]]));
    // Only an opaque identifier crosses the job boundary. Never emit the catalog.
    const id = createHash('sha256').update(JSON.stringify([folder, settings])).digest('hex');
    return {id, projectId, folder, settings};
  }
  return catalog.map((site,i) => {
    try { return validate(site,i); } catch (error) {
      if (!isolate) throw error;
      return {id:'invalid-' + i, projectId:site?.projectId, error};
    }
  });
}

export function selectDeployment(sites, id) {
  const target = sites.find(s => s.id === id);
  if (target?.error) throw target.error;
  if (!target) throw Error('현장 설정이 바뀌어 배포를 중단합니다. 처음부터 다시 실행하세요.');
  return { ...target.settings, DROPBOX_DEPLOY_FOLDER:target.folder, VITE_ENABLE_LOCAL_AUTH_BYPASS:'false' };
}

export function checkDestination(data, projectId) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('잘못된 업데이트 정보');
  if (Object.keys(data).length && data.projectId !== projectId &&
      !(data.projectId === undefined && projectId === originalProject)) {
    throw Error('다른 프로젝트의 Dropbox 폴더에는 배포할 수 없습니다.');
  }
  for (const platform of ['win','mac']) {
    if (data[platform]?.projectId !== undefined && data[platform].projectId !== projectId)
      throw Error('운영체제별 프로젝트 설정이 일치하지 않습니다.');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const sites = deploymentSites(process.env, {isolate:true});
  if (process.argv[2] === '--plan') {
    const list = sites.filter(site => !process.env.ONLY_PROJECT || process.env.ONLY_PROJECT === site.projectId);
    if (!list.length) throw Error('등록되지 않은 현장입니다.');
    appendFileSync(process.env.GITHUB_OUTPUT, 'targets=' + JSON.stringify(list.map(s => s.id)) + '\n');
    console.log('배포 대상 ' + list.length + '곳');
  } else {
    if (!['--win','--mac'].includes(process.argv[2])) throw Error('배포할 OS를 확인하세요.');
    Object.assign(process.env, selectDeployment(sites, process.env.DEPLOYMENT_ID));
    delete process.env.FIREBASE_SITES_JSON;
    const script = fileURLToPath(new URL('./release-dropbox.mjs', import.meta.url));
    const result = spawnSync(process.execPath, [script, process.argv[2]], { stdio: 'inherit' });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  }
}
