import { createHash, randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import {
  DROPBOX_ENV_FILE,
  ensureFolderExists,
  getCurrentAccount,
  getOrCreatePublicViewLink,
  joinDropboxPath,
  loadDropboxConfig,
  normalizeDropboxFolder,
  pathExists,
  saveDropboxConfig,
  uploadSmallFile,
} from './dropbox-api.mjs';

function base64Url(buf) {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function openBrowser(url) {
  if (process.platform === 'win32') {
    execFile('cmd.exe', ['/c', 'start', '', url], { windowsHide: true }, () => {});
  } else if (process.platform === 'darwin') {
    execFile('open', [url], () => {});
  } else {
    execFile('xdg-open', [url], () => {});
  }
}

async function exchangeAuthCode({ appKey, code, codeVerifier }) {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    client_id: appKey,
    code_verifier: codeVerifier,
  });

  const res = await fetch('https://api.dropboxapi.com/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token || !data.refresh_token) {
    throw new Error(`Dropbox 인증 코드 교환 실패: ${data.error_description || data.error || `HTTP ${res.status}`}`);
  }
  return data;
}

async function main() {
  const existing = loadDropboxConfig();
  const rl = readline.createInterface({ input, output });

  try {
    console.log('');
    console.log('======================================================');
    console.log('  신도관리시스템 · Dropbox 원클릭 배포 최초 1회 설정');
    console.log('======================================================');
    console.log('');
    console.log('[사전 준비 — Dropbox 개발자 페이지에서 앱 1개 만들기 (약 1분)]');
    console.log('  1. https://www.dropbox.com/developers/apps 접속 후 [Create app] 클릭');
    console.log('  2. API: Scoped access 선택');
    console.log('  3. Access type: Full Dropbox 선택 (기존 폴더 그대로 쓰려면 Full Dropbox 권장)');
    console.log('  4. App name 입력 (예: temple-member-manager-updater) → [Create app]');
    console.log('  5. [Permissions] 탭에서 아래 5개 체크 후 하단 [Submit] 클릭:');
    console.log('     - files.metadata.read');
    console.log('     - files.content.write');
    console.log('     - files.content.read');
    console.log('     - sharing.write');
    console.log('     - sharing.read');
    console.log('  6. [Settings] 탭에서 App key 복사');
    console.log('');

    const defaultKeyHint = existing.appKey ? ` [현재: ${existing.appKey}]` : '';
    const appKeyInput = (await rl.question(`1) Dropbox App key 입력${defaultKeyHint}: `)).trim();
    const appKey = appKeyInput || existing.appKey;
    if (!appKey) {
      throw new Error('App key를 입력해야 합니다.');
    }

    const codeVerifier = base64Url(randomBytes(48));
    const codeChallenge = base64Url(createHash('sha256').update(codeVerifier).digest());

    const authUrl =
      'https://www.dropbox.com/oauth2/authorize?' +
      new URLSearchParams({
        client_id: appKey,
        response_type: 'code',
        token_access_type: 'offline',
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
      }).toString();

    console.log('');
    console.log('2) 아래 주소로 이동해 Dropbox [허용(Allow)]을 누른 뒤 화면에 뜨는 코드를 복사하세요.');
    console.log(`   ${authUrl}`);
    console.log('');

    const openAnswer = (await rl.question('   브라우저를 자동으로 열까요? (Y/n): ')).trim().toLowerCase();
    if (openAnswer !== 'n') {
      openBrowser(authUrl);
    }

    const code = (await rl.question('3) 화면에 표시된 인증 코드 붙여넣기: ')).trim();
    if (!code) {
      throw new Error('인증 코드를 입력해야 합니다.');
    }

    console.log('\n[확인 중] 영구 리프레시 토큰 발급 중...');
    const tokenData = await exchangeAuthCode({ appKey, code, codeVerifier });
    const accessToken = tokenData.access_token;
    const refreshToken = tokenData.refresh_token;

    try {
      const account = await getCurrentAccount(accessToken);
      console.log(`[OK] 연결된 Dropbox 계정: ${account?.name?.display_name || ''} (${account?.email || '확인됨'})`);
    } catch {
      console.log('[OK] Dropbox 영구 리프레시 토큰 발급 완료');
    }

    const defaultFolder = existing.folder || '/temple-member-manager-test';
    const folderInput = (
      await rl.question(`\n4) 배포 폴더 경로 입력 (App folder 앱이면 "/" 입력) [기본: ${defaultFolder}]: `)
    ).trim();
    const folder = normalizeDropboxFolder(folderInput === '' ? defaultFolder : folderInput);

    console.log(`[확인 중] 배포 폴더 및 고정 매니페스트 링크 확인 중... (${folder || '/'})`);
    await ensureFolderExists(accessToken, folder);

    const manifestDropboxPath = joinDropboxPath(folder, 'dropbox-latest.json');
    const exists = await pathExists(accessToken, manifestDropboxPath);
    if (!exists) {
      await uploadSmallFile(accessToken, manifestDropboxPath, '{}\n');
      console.log(`[OK] 초기 ${manifestDropboxPath} 생성 완료`);
    } else {
      console.log(`[OK] 기존 ${manifestDropboxPath} 발견 (기존 고정 링크 그대로 유지!)`);
    }

    const manifestUrl = await getOrCreatePublicViewLink(accessToken, manifestDropboxPath);
    saveDropboxConfig({
      appKey,
      refreshToken,
      folder,
      manifestUrl,
    });

    console.log('');
    console.log('======================================================');
    console.log('  설정 완료!');
    console.log('======================================================');
    console.log(`저장 파일: ${DROPBOX_ENV_FILE}`);
    console.log(`배포 폴더: ${folder || '/'}`);
    console.log(`고정 링크: ${manifestUrl}`);
    console.log('');
    console.log('이제부터 새 버전을 배포할 때는 아래 명령어 1줄만 실행하세요:');
    console.log('  - OS 선택해 바로 배포:             npm.cmd run dropbox:release');
    console.log('  - Windows 버전 +1 후 전체 배포:    npm.cmd run dropbox:release:win:patch');
    console.log('  - macOS 버전 +1 후 전체 배포(Mac): npm run dropbox:release:mac:patch');
    console.log('  - 이미 빌드된 파일만 바로 업로드:   npm.cmd run dropbox:release:skip-build');
    console.log('');
  } finally {
    rl.close();
  }
}

main().catch((err) => {
  console.error('\n[오류]', err?.message || err);
  process.exitCode = 1;
});
