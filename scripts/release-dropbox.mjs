import { checkDestination, originalProject, stageName } from './release-sites.mjs';
import { createHash } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { createRequire } from 'node:module';
import {
  computeFileHashAndSize,
  downloadSmallJson,
  ensureFolderExists,
  ensureUpdateManifest,
  getOrCreatePublicViewLink,
  joinDropboxPath,
  loadDropboxConfig,
  pruneOldReleases,
  refreshAccessToken,
  saveDropboxConfig,
  uploadLargeFile,
  uploadSmallFile,
  verifyPublicManifest,
} from './dropbox-api.mjs';

const require = createRequire(import.meta.url);
const { dropboxDownloadUrl } = require('../electron/services/dropboxUpdateProvider.cjs');

function readPackageJson() {
  return JSON.parse(readFileSync(path.resolve('package.json'), 'utf8'));
}

// Keep the event loop free to retire idle Dropbox sockets during the packaging step.
function runNpm(args, extraEnv = {}) {
  const isWin = process.platform === 'win32';
  return new Promise((resolve, reject) => {
    const child = spawn(isWin ? 'cmd.exe' : 'npm',
      isWin ? ['/d', '/s', '/c', 'npm.cmd', ...args] : args,
      { stdio: 'inherit', env: { ...process.env, ...extraEnv } });
    child.once('error', reject);
    child.once('close', code => {
      if (code === 0) resolve();
      else reject(new Error('명령 실행 실패: npm ' + args.join(' ') + ' (exit ' + code + ')'));
    });
  });
}

function parseFlags(argv) {
  const args = new Set(argv);
  const bump = args.has('--major')
    ? 'major'
    : args.has('--minor')
    ? 'minor'
    : args.has('--patch')
    ? 'patch'
    : null;
  const platform = args.has('--win')
    ? 'win'
    : args.has('--mac')
    ? 'mac'
    : null;

  let keepVersions = Number.parseInt(process.env.DROPBOX_KEEP_VERSIONS || '2', 10);
  if (!Number.isFinite(keepVersions) || keepVersions < 0) keepVersions = 2;
  for (const arg of argv) {
    if (arg.startsWith('--keep-versions=')) {
      const parsed = Number.parseInt(arg.slice('--keep-versions='.length), 10);
      if (Number.isFinite(parsed) && parsed >= 0) keepVersions = parsed;
    }
  }
  if (args.has('--no-prune')) {
    keepVersions = 0;
  }

  return {
    bump,
    platform,
    skipBuild: args.has('--skip-build'),
    keepVersions,
  };
}

async function resolvePlatform(flagPlatform) {
  if (flagPlatform) return flagPlatform;

  const defaultPlatform = process.platform === 'darwin' ? 'mac' : 'win';
  if (!input.isTTY) return defaultPlatform;

  const rl = readline.createInterface({ input, output });
  try {
    console.log('');
    console.log('배포할 운영체제를 선택하세요:');
    console.log('  1) Windows (.exe)');
    console.log('  2) macOS (.dmg / .zip)');
    const defaultNum = defaultPlatform === 'mac' ? '2' : '1';
    const answer = (await rl.question(`선택 [${defaultNum}]: `)).trim();
    if (answer === '2' || answer.toLowerCase() === 'mac') return 'mac';
    if (answer === '1' || answer.toLowerCase() === 'win') return 'win';
    return defaultPlatform;
  } finally {
    rl.close();
  }
}

function findNewestArtifact(dir, version, ext) {
  if (!existsSync(dir)) return null;
  const candidates = readdirSync(dir)
    .filter((name) => name.toLowerCase().endsWith(ext) && name.includes(version) && !name.startsWith('__uninstaller'))
    .map((name) => {
      const fullPath = path.join(dir, name);
      return { name, fullPath, mtimeMs: statSync(fullPath).mtimeMs };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
  return candidates[0] || null;
}

async function uploadWithProgress(accessToken, localPath, dropboxPath, label) {
  console.log(`      ${label} 업로드 중 → Dropbox:${dropboxPath}`);
  let lastPercent = -1;
  await uploadLargeFile(accessToken, localPath, dropboxPath, (uploaded, total) => {
    const percent = Math.floor((uploaded / total) * 100);
    if (percent >= lastPercent + 5 || percent === 100) {
      lastPercent = percent;
      const mbDone = (uploaded / (1024 * 1024)).toFixed(1);
      const mbTotal = (total / (1024 * 1024)).toFixed(1);
      process.stdout.write(`\r      업로드 진행률: ${percent}% (${mbDone} / ${mbTotal} MB)   `);
    }
  });
  console.log(`\n      [OK] ${label} 업로드 완료`);
}

async function main() {
  const flags = parseFlags(process.argv.slice(2));
  const platform = await resolvePlatform(flags.platform);
  const { bump, skipBuild, keepVersions } = flags;

  if (!skipBuild) {
    if (platform === 'mac' && process.platform !== 'darwin') {
      throw new Error(
        'macOS 설치 파일(.dmg/.zip) 빌드는 Mac(macOS)에서만 실행할 수 있습니다.\n' +
          'Mac에서 "npm run dropbox:release:mac"을 실행하거나, 이미 빌드된 macOS 파일을 release/dropbox/에 넣고 "--skip-build" 옵션으로 업로드하세요.',
      );
    }
    if (platform === 'win' && process.platform !== 'win32') {
      throw new Error(
        'Windows 설치 파일(.exe + MdbReader.exe) 빌드는 Windows PC에서만 실행할 수 있습니다.\n' +
          'Windows에서 "npm.cmd run dropbox:release:win"을 실행하거나, 이미 빌드된 .exe 파일을 release/dropbox/에 넣고 "--skip-build" 옵션으로 업로드하세요.',
      );
    }
  }

  const config = loadDropboxConfig();
  const fromBuild = () => JSON.parse(readFileSync('dist/temple-project.json','utf8'));
  const projectId = process.env.VITE_FIREBASE_PROJECT_ID || (skipBuild ? fromBuild() : originalProject);
  if (!projectId || (projectId !== originalProject && !config.folder.endsWith('/site-' + projectId))) {
    throw Error('Firebase 프로젝트와 Dropbox 현장 폴더를 확인하세요.');
  }
  if (skipBuild && process.env.CI) throw Error('운영 배포는 현장별 새 빌드가 필요합니다.');
  if (!config.appKey || !config.refreshToken) {
    throw new Error(
      'Dropbox 자동 배포 설정(.env.dropbox.local)이 없습니다.\n먼저 최초 1회 설정을 실행하세요: npm.cmd run dropbox:setup',
    );
  }

  const platformLabel = platform === 'mac' ? 'macOS' : 'Windows';
  console.log(`\n=== Dropbox 원클릭 배포 시작 (${platformLabel}) ===`);

  // 1. 액세스 토큰 갱신 및 고정 매니페스트 링크 확인
  console.log('[1/7] Dropbox API 인증 및 고정 매니페스트 링크 확인 중...');
  const accessToken = await refreshAccessToken(config);
  await ensureFolderExists(accessToken, config.folder);

  const manifestDropboxPath = joinDropboxPath(config.folder, 'dropbox-latest.json');
  await ensureUpdateManifest(accessToken, manifestDropboxPath);
  checkDestination(await downloadSmallJson(accessToken, manifestDropboxPath), projectId);
  const manifestUrl = await getOrCreatePublicViewLink(accessToken, manifestDropboxPath);
  if (!process.env.CI && manifestUrl !== config.manifestUrl) {
    saveDropboxConfig({ ...config, manifestUrl });
  }
  if (!process.env.CI) console.log(`      고정 링크: ${manifestUrl}`);

  // 2. 버전 올리기 (옵션)
  if (bump) {
    console.log(`[2/7] 버전 올리는 중 (${bump})...`);
    await runNpm(['version', bump, '--no-git-tag-version']);
  } else {
    console.log('[2/7] 현재 package.json 버전 그대로 사용합니다.');
  }

  const pkg = readPackageJson();
  const version = pkg.version;
  // Staged files must never overwrite a binary referenced by the current feed, even on a retry.
  const stage = process.env.SITE_STAGE === 'true';
  const suffix = stage ? '-' + process.env.GITHUB_RUN_ID + '-' + process.env.GITHUB_RUN_ATTEMPT : '';
  if (stage && !/^-\d+-\d+$/.test(suffix)) throw Error('배포 실행 번호가 없습니다.');
  const remoteName = name => name.replace(/(\.[^.]+)$/, suffix + '$1');
  const productName = pkg.build?.productName || '연등관리시스템';
  const releaseDir = path.resolve('release', 'dropbox');

  // 3. OS별 빌드 실행
  if (!skipBuild) {
    const buildScript = platform === 'mac' ? 'dist:dropbox:mac' : 'dist:dropbox:win';
    console.log(`[3/7] ${platformLabel} v${version} 설치 파일 빌드 중 (npm run ${buildScript})...`);
    await runNpm(['run', buildScript], {
      DROPBOX_UPDATE_MANIFEST_URL: manifestUrl,
    });
  } else {
    console.log('[3/7] --skip-build 옵션으로 빌드를 건너뜁니다.');
  }

  // 기존 매니페스트를 읽어 다른 OS 배포 정보(win ↔ mac)를 유지하면서 병합
  if (fromBuild() !== projectId) throw Error('빌드한 Firebase 프로젝트가 배포 대상과 다릅니다.');
  const existingManifest = await downloadSmallJson(accessToken, manifestDropboxPath);
  checkDestination(existingManifest, projectId);
  const manifestLocalPath = path.join(releaseDir, 'dropbox-latest.json');
  let nextManifest;
  let verifySize = null;
  let uploadedSummary = '';
  const uploadedFileNames = [];

  if (platform === 'win') {
    const installerFileName = `${productName} Setup ${version}.exe`;
    const installerLocalPath = path.join(releaseDir, installerFileName);
    if (!existsSync(installerLocalPath)) {
      throw new Error(`Windows 설치 파일을 찾을 수 없습니다: ${installerLocalPath}`);
    }

    // 4. Windows .exe 분할 업로드
    const exeDropboxPath = joinDropboxPath(config.folder, remoteName(installerFileName));
    console.log(`[4/7] Windows 설치 파일 업로드 중...`);
    await uploadWithProgress(accessToken, installerLocalPath, exeDropboxPath, installerFileName);
    uploadedFileNames.push(installerFileName);

    // 5. 공유 링크 생성 & 매니페스트 병합 덮어쓰기
    console.log('[5/7] Windows 공유 링크 생성 및 dropbox-latest.json 병합 덮어쓰기 중...');
    const rawExeLink = await getOrCreatePublicViewLink(accessToken, exeDropboxPath);
    const installerUrl = dropboxDownloadUrl(rawExeLink, '.exe').href;
    const { sha512, size } = await computeFileHashAndSize(installerLocalPath);

    nextManifest = {
      ...existingManifest,
      projectId,
      version,
      installerUrl,
      sha512,
      size,
      win: {
        projectId,
        version,
        installerUrl,
        sha512,
        size,
        updatedAt: new Date().toISOString(),
      },
    };
    verifySize = size;
    uploadedSummary = `${installerLocalPath} (${(size / (1024 * 1024)).toFixed(2)}MB)`;
  } else {
    const dmgArtifact = findNewestArtifact(releaseDir, version, '.dmg');
    const zipArtifact = findNewestArtifact(releaseDir, version, '.zip');
    if (!dmgArtifact && !zipArtifact) {
      throw new Error(`release/dropbox/ 폴더에서 v${version} macOS 설치 파일(.dmg 또는 .zip)을 찾을 수 없습니다.`);
    }

    // 4. macOS .dmg / .zip 분할 업로드
    console.log('[4/7] macOS 설치 파일 업로드 중...');
    let dmgUrl = '';
    let zipUrl = '';

    if (dmgArtifact) {
      const dmgDropboxPath = joinDropboxPath(config.folder, remoteName(dmgArtifact.name));
      await uploadWithProgress(accessToken, dmgArtifact.fullPath, dmgDropboxPath, dmgArtifact.name);
      const rawDmgLink = await getOrCreatePublicViewLink(accessToken, dmgDropboxPath);
      dmgUrl = dropboxDownloadUrl(rawDmgLink, '.dmg').href;
      uploadedFileNames.push(dmgArtifact.name);
    }
    if (zipArtifact) {
      const zipDropboxPath = joinDropboxPath(config.folder, remoteName(zipArtifact.name));
      await uploadWithProgress(accessToken, zipArtifact.fullPath, zipDropboxPath, zipArtifact.name);
      const rawZipLink = await getOrCreatePublicViewLink(accessToken, zipDropboxPath);
      zipUrl = dropboxDownloadUrl(rawZipLink, '.zip').href;
      uploadedFileNames.push(zipArtifact.name);
    }

    // 5. 해시 계산 & 매니페스트 병합 덮어쓰기 (기존 Windows 배포 정보 보존)
    console.log('[5/7] macOS 공유 링크 반영 및 dropbox-latest.json 병합 덮어쓰기 중...');
    const primaryArtifact = zipArtifact || dmgArtifact;
    const { sha512, size } = await computeFileHashAndSize(primaryArtifact.fullPath);

    nextManifest = {
      ...existingManifest,
      projectId,
      version: existingManifest.win?.version || existingManifest.version || version,
      mac: {
        projectId,
        version,
        dmgUrl: dmgUrl || undefined,
        zipUrl: zipUrl || undefined,
        sha512,
        size,
        arch: process.arch,
        updatedAt: new Date().toISOString(),
      },
    };
    verifySize = size;
    uploadedSummary = [dmgArtifact?.name, zipArtifact?.name].filter(Boolean).join(', ');
  }

  if (stage) {
    const metadata = {
      deployment: process.env.DEPLOYMENT_ID, platform, manifestUrl,
      entry: nextManifest[platform],
    };
    const json = JSON.stringify(metadata);
    const stagePath = joinDropboxPath(config.folder, stageName(process.env, platform));
    await uploadSmallFile(accessToken, stagePath, json, {createOnly:true});
    appendFileSync(process.env.GITHUB_OUTPUT, 'digest=' + createHash('sha256').update(json).digest('hex') + '\n');
    console.log('설치 파일 준비 완료. 업데이트 목록은 현장별 최종 검증 후 반영합니다.');
    return;
  }
  const manifestJson = JSON.stringify(nextManifest, null, 2) + '\n';
  writeFileSync(manifestLocalPath, manifestJson, 'utf8');
  await uploadSmallFile(accessToken, manifestDropboxPath, manifestJson);
  console.log(`      [OK] dropbox-latest.json 덮어쓰기 완료 (${platformLabel} v${version})`);

  // 6. 외부(비로그인) 다운로드 최종 검증
  console.log('[6/7] 외부(비로그인) 다운로드 최종 검증 중...');
  // 동일 버전을 교체하면 Dropbox가 한동안 예전 매니페스트를 반환할 수 있다.
  for (let attempt = 0; ; attempt++) {
    try {
      const published = await verifyPublicManifest(manifestUrl, version, verifySize, platform);
      if (published.projectId !== projectId || published[platform]?.sha512 !== nextManifest[platform].sha512) {
        throw Error('공개된 설치파일의 프로젝트 또는 해시가 다릅니다.');
      }
      break;
    } catch (err) {
      if (attempt >= 5) throw err;
      await new Promise(resolve => setTimeout(resolve, 3000 * (attempt + 1)));
    }
  }

  // 7. 새 버전 배포·검증 성공 후 구버전 자동 정리 (기본: 최신 2개 버전만 유지)
  if (keepVersions > 0) {
    console.log(`[7/7] Dropbox 구버전 자동 정리 중 (${platformLabel}, 최신 ${keepVersions}개 버전만 유지)...`);
    try {
      const pruneResult = await pruneOldReleases(accessToken, config.folder, {
        platform,
        keepVersions,
        protectedVersions: [version, nextManifest?.[platform]?.version].filter(Boolean),
        protectedNames: ['dropbox-latest.json', ...uploadedFileNames],
      });
      console.log(
        `      유지 버전 (${platformLabel}): ${pruneResult.keptVersions.length ? pruneResult.keptVersions.join(', ') : '없음'}`,
      );
      if (pruneResult.deletedFiles.length > 0) {
        for (const deleted of pruneResult.deletedFiles) {
          const mb = (deleted.size / (1024 * 1024)).toFixed(2);
          console.log(`      [삭제됨] ${deleted.name} (${mb}MB)`);
        }
        const freedMb = (pruneResult.freedBytes / (1024 * 1024)).toFixed(2);
        console.log(`      [OK] 총 ${pruneResult.deletedFiles.length}개 구버전 파일 삭제 완료 (${freedMb}MB 확보)`);
      } else {
        console.log('      삭제할 구버전 파일이 없습니다.');
      }
      if (pruneResult.failedFiles.length > 0) {
        for (const failed of pruneResult.failedFiles) {
          console.warn(`      [경고] 구버전 파일 삭제 실패: ${failed.name} (${failed.error})`);
        }
      }
    } catch (pruneErr) {
      console.warn(`      [경고] 구버전 자동 정리 중 오류 발생 (새 버전 배포는 정상 완료됨): ${pruneErr?.message || pruneErr}`);
    }
  } else {
    console.log('[7/7] 구버전 자동 정리가 비활성화되어 건너뜁니다.');
  }

  console.log('');
  console.log('======================================================');
  console.log(`  Dropbox ${platformLabel} v${version} 원클릭 배포 및 검증 완료!`);
  console.log('======================================================');
  console.log(`배포 파일: ${uploadedSummary}`);
  if (!process.env.CI) console.log(`고정 링크: ${manifestUrl}`);
  if (platform === 'win') {
    console.log('Windows 사찰 PC에서 앱을 실행하면 백그라운드 자동 다운로드 후 재시작 팝업이 뜹니다.\n');
  } else {
    console.log('macOS 사찰 PC에서 앱을 실행하면 새 버전(.dmg) 원클릭 다운로드 안내 팝업이 뜹니다.\n');
  }
}

main().catch((err) => {
  console.error('\n[배포 실패]', err?.message || err, err?.cause?.code || '');
  process.exitCode = 1;
});
