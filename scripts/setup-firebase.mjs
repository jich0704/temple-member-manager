#!/usr/bin/env node
import { execSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';

const ROOT_DIR = process.cwd();
const IS_WIN = process.platform === 'win32';

function runCommand(cmd, args, options = {}) {
  const result = spawnSync(cmd, args, {
    cwd: options.cwd || ROOT_DIR,
    stdio: options.capture ? 'pipe' : 'inherit',
    encoding: 'utf8',
    shell: options.shell ?? IS_WIN,
    env: { ...process.env, ...(options.env || {}) },
  });
  if (result.status !== 0) {
    const detail = options.capture ? (result.stderr || result.stdout || '').trim() : '';
    throw new Error(`명령 실행 실패: ${cmd} ${args.join(' ')}${detail ? `\n${detail}` : ''}`);
  }
  return options.capture ? (result.stdout || '') : '';
}

function findLatestServiceAccountJson(projectId) {
  const downloadsDir = path.join(os.homedir(), 'Downloads');
  if (!fs.existsSync(downloadsDir)) return '';
  const files = fs
    .readdirSync(downloadsDir)
    .filter((name) => name.endsWith('.json') && name.includes('firebase-adminsdk'))
    .map((name) => {
      const fullPath = path.join(downloadsDir, name);
      const stat = fs.statSync(fullPath);
      return { name, fullPath, mtimeMs: stat.mtimeMs };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs);

  const exactMatch = files.find((f) => projectId && f.name.includes(projectId));
  return exactMatch?.fullPath || '';
}

function parseJsonFromOutput(raw) {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start === -1 || end === -1 || end < start) {
    throw new Error('Firebase CLI JSON 응답을 파싱할 수 없습니다.');
  }
  return JSON.parse(raw.slice(start, end + 1));
}

async function ask(rl, question, defaultValue = '') {
  const suffix = defaultValue ? ` [${defaultValue}]` : '';
  const answer = (await rl.question(`${question}${suffix}: `)).trim();
  return answer || defaultValue;
}

async function main() {
  const rl = readline.createInterface({ input, output });

  console.log('\n======================================================');
  console.log('  연등관리시스템 Firebase 원클릭 운영 셋업');
  console.log('======================================================\n');
  console.log('사전 준비 확인:');
  console.log('  1) Firebase 콘솔에서 프로젝트 생성 + Blaze 요금제 연결');
  console.log('  2) Authentication > 이메일/비밀번호 활성화');
  console.log('  3) Firestore Database 생성 (asia-northeast3 서울)');
  console.log('  4) 프로젝트 설정 > 서비스 계정 > 새 비공개 키(JSON) 다운로드\n');

  try {
    // 1. Firebase CLI 로그인
    const needLogin = await ask(rl, '1단계) Firebase CLI 로그인을 진행할까요? (y/n)', 'y');
    if (needLogin.toLowerCase() === 'y') {
      runCommand('npx', ['firebase-tools', 'login']);
    }

    // 2. 프로젝트 ID 입력 및 웹 앱 SDK 설정 추출 → .env 생성
    const projectId = await ask(rl, '\n2단계) 연결할 Firebase 프로젝트 ID를 입력하세요');
    if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId)) throw new Error('Firebase 프로젝트 ID를 확인하세요.');

    console.log(`\n[${projectId}] 웹 앱 설정을 조회합니다...`);
    let appId = '';
    try {
      const listRaw = runCommand(
        'npx',
        ['firebase-tools', 'apps:list', 'WEB', '--project', projectId, '--json'],
        { capture: true }
      );
      const listJson = parseJsonFromOutput(listRaw);
      const apps = Array.isArray(listJson.result) ? listJson.result : [];
      if (apps.length > 0) {
        appId = apps[0].appId;
        console.log(`기존 웹 앱 발견: ${apps[0].displayName || appId}`);
      }
    } catch {
      // ignore and create new web app below
    }

    if (!appId) {
      console.log('등록된 웹 앱이 없어 새로 생성합니다...');
      const createRaw = runCommand(
        'npx',
        ['firebase-tools', 'apps:create', 'WEB', 'temple-member-manager-web', '--project', projectId, '--json'],
        { capture: true }
      );
      const createJson = parseJsonFromOutput(createRaw);
      appId = createJson.result?.appId || '';
      if (!appId) throw new Error('웹 앱 생성 후 appId를 가져오지 못했습니다.');
    }

    const sdkRaw = runCommand(
      'npx',
      ['firebase-tools', 'apps:sdkconfig', 'WEB', appId, '--project', projectId, '--json'],
      { capture: true }
    );
    const sdkJson = parseJsonFromOutput(sdkRaw);
    const web = sdkJson.result?.sdkConfig || sdkJson.result || {};
    const cfg = typeof web === 'string' ? JSON.parse(web) : web;

    if (!cfg.apiKey || !cfg.messagingSenderId || cfg.projectId !== projectId || (cfg.appId && cfg.appId !== appId)) {
      throw new Error('선택한 프로젝트와 Firebase 웹 앱 설정이 일치하지 않습니다.');
    }
    const envContent = [
      '# Firebase 프로젝트 연동 설정 (npm run firebase:setup 자동 생성)',
      `VITE_FIREBASE_API_KEY=${cfg.apiKey || ''}`,
      `VITE_FIREBASE_AUTH_DOMAIN=${cfg.authDomain || `${projectId}.firebaseapp.com`}`,
      `VITE_FIREBASE_PROJECT_ID=${cfg.projectId || projectId}`,
      `VITE_FIREBASE_STORAGE_BUCKET=${cfg.storageBucket || `${projectId}.firebasestorage.app`}`,
      `VITE_FIREBASE_MESSAGING_SENDER_ID=${cfg.messagingSenderId || ''}`,
      `VITE_FIREBASE_APP_ID=${cfg.appId || appId}`,
      '',
      'VITE_ENABLE_LOCAL_AUTH_BYPASS=false',
      '',
    ].join('\n');

    fs.writeFileSync(path.join(ROOT_DIR, '.env'), envContent, 'utf8');
    console.log('✅ .env 파일 자동 생성 완료');

    // 3. Firestore 보안 규칙 배포
    console.log('\n3단계) Firestore 보안 규칙(firestore.rules)을 배포합니다...');
    runCommand('npx', ['firebase-tools', 'deploy', '--only', 'firestore:rules', '--project', projectId]);
    console.log('✅ Firestore 보안 규칙 배포 완료');

    // 4. Cloud Functions 배포
    console.log('\n4단계) Cloud Functions(마스터 계정 관리 API)를 배포합니다...');
    if (!fs.existsSync(path.join(ROOT_DIR, 'functions', 'node_modules'))) {
      runCommand('npm', ['install', '--prefix', 'functions']);
    }
    runCommand('npx', ['firebase-tools', 'deploy', '--only', 'functions', '--project', projectId, '--force']);
    console.log('✅ Cloud Functions 배포 완료');

    // 5. 운영 마스터 계정 생성
    console.log('\n5단계) 운영 마스터 계정을 생성합니다.');
    const defaultKeyPath = findLatestServiceAccountJson(projectId);
    const keyPath = await ask(rl, '서비스 계정 JSON 키 경로', defaultKeyPath);
    if (!keyPath || !fs.existsSync(keyPath)) {
      throw new Error(`서비스 계정 JSON 파일을 찾을 수 없습니다: ${keyPath}`);
    }

    const serviceAccount = JSON.parse(fs.readFileSync(keyPath, 'utf8'));
    if (serviceAccount.type !== 'service_account' || serviceAccount.project_id !== projectId) {
      throw new Error('선택한 현장의 서비스 계정 JSON을 사용하세요. 마스터를 생성하지 않았습니다.');
    }

    const masterId = await ask(rl, '운영 마스터 로그인 아이디', 'master');
    if (!/^[A-Za-z0-9._-]{3,64}$/.test(masterId)) throw new Error('마스터 아이디를 확인하세요.');
    const masterPw = await ask(rl, '운영 마스터 비밀번호 (10자 이상 권장)');
    if (!masterPw) throw new Error('마스터 비밀번호를 입력해 주세요.');

    runCommand(
      process.execPath,
      ['scripts/manage-temple-account.mjs', '--master', '--login-id', masterId],
      { shell: false, env: {
        GOOGLE_APPLICATION_CREDENTIALS: path.resolve(keyPath), FIREBASE_SERVICE_ACCOUNT_JSON: '',
        GOOGLE_CLOUD_PROJECT: projectId, GCLOUD_PROJECT: projectId, TEMPLE_SETUP_MASTER_PASSWORD: masterPw,
      } }
    );
    console.log('✅ 운영 마스터 계정 생성 완료');

    // Only the six client fields belong in the release catalog. Never export admin credentials.
    const site = {
      apiKey: cfg.apiKey, projectId, authDomain: cfg.authDomain || projectId + '.firebaseapp.com',
      storageBucket: cfg.storageBucket || projectId + '.firebasestorage.app',
      messagingSenderId: String(cfg.messagingSenderId), appId: cfg.appId || appId,
    };
    const registration = path.join(ROOT_DIR, 'output', projectId + '.web.json');
    fs.mkdirSync(path.dirname(registration), { recursive: true });
    fs.writeFileSync(registration, JSON.stringify([site], null, 2) + '\n', 'utf8');
    console.log('Dropbox 현장 등록용 웹 설정 파일', registration);
    console.log('Dropbox 자동 업데이트를 쓰는 현장은 다음 단계에서 n을 선택하고 production에서 배포하세요.');

    // 6. 선택: 운영 설치본(.exe) 즉시 빌드
    const runBuild = await ask(rl, '\n6단계) 지금 바로 운영 Windows 설치 파일(npm run dist)을 빌드할까요? (y/n)', 'n');
    if (runBuild.toLowerCase() === 'y') {
      runCommand('npm', ['run', 'dist']);
      console.log('✅ release 폴더에 설치 파일 빌드 완료');
    }

    console.log('\n======================================================');
    console.log('  🎉 모든 Firebase 운영 연동이 완료되었습니다!');
    console.log(`  - 프로젝트: ${projectId}`);
    console.log(`  - 마스터 아이디: ${masterId}`);
    console.log('======================================================\n');
  } catch (error) {
    console.error('\n❌ 셋업 중 오류가 발생했습니다:');
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  } finally {
    rl.close();
  }
}

main();
