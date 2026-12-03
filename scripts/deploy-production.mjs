import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';

function run(cmd, args, { capture = false, allowFail = false, cwd } = {}) {
  const result = spawnSync(cmd, args, {
    stdio: capture ? 'pipe' : 'inherit',
    encoding: 'utf8',
    cwd,
  });
  if (result.status !== 0 && !allowFail) {
    const detail = capture ? (result.stderr || result.stdout || '').trim() : '';
    throw new Error(`명령 실행 실패: ${cmd} ${args.join(' ')}${detail ? `\n${detail}` : ''}`);
  }
  return capture
    ? { ok: result.status === 0, stdout: (result.stdout || '').trim(), stderr: (result.stderr || '').trim() }
    : { ok: result.status === 0 };
}

function runNpm(args, options = {}) {
  if (process.platform === 'win32') {
    run('cmd.exe', ['/d', '/s', '/c', 'npm.cmd', ...args], options);
  } else {
    run('npm', args, options);
  }
}

function runNpx(args, options = {}) {
  if (process.platform === 'win32') {
    run('cmd.exe', ['/d', '/s', '/c', 'npx.cmd', ...args], options);
  } else {
    run('npx', args, options);
  }
}

function readVersion() {
  return JSON.parse(readFileSync(path.resolve('package.json'), 'utf8')).version;
}

function readEnvValue(filePath, key) {
  if (!existsSync(filePath)) return '';
  const lines = readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    if (trimmed.slice(0, eq).trim() !== key) continue;
    let value = trimmed.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    return value;
  }
  return '';
}

function resolveFirebaseProjectId() {
  const envProject = (process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID || '').trim();
  if (envProject) return envProject;

  const firebasercPath = path.resolve('.firebaserc');
  if (existsSync(firebasercPath)) {
    try {
      const rc = JSON.parse(readFileSync(firebasercPath, 'utf8'));
      const def = rc?.projects?.default;
      if (typeof def === 'string' && def.trim()) return def.trim();
    } catch {
      // ignore invalid .firebaserc and fall back to env files
    }
  }

  for (const envName of ['.env', '.env.development']) {
    const projectId = readEnvValue(path.resolve(envName), 'VITE_FIREBASE_PROJECT_ID');
    if (projectId) return projectId;
  }
  return '';
}

function deployFirebaseBackend(projectId) {
  if (!projectId) {
    throw new Error(
      'Firebase 프로젝트 ID를 찾을 수 없습니다. .firebaserc 또는 .env(.env.development)에 VITE_FIREBASE_PROJECT_ID를 설정하세요.',
    );
  }

  const functionsDir = path.resolve('functions');
  const functionsNodeModules = path.join(functionsDir, 'node_modules');
  if (existsSync(path.join(functionsDir, 'package.json')) && !existsSync(functionsNodeModules)) {
    console.log('      functions/node_modules 가 없어 의존성을 먼저 설치합니다...');
    const hasLock = existsSync(path.join(functionsDir, 'package-lock.json'));
    runNpm([hasLock ? 'ci' : 'install'], { cwd: functionsDir });
  }

  console.log(`      대상 Firebase 프로젝트: ${projectId}`);
  console.log('      배포 항목: firestore:rules, functions (Cloud Functions)');
  try {
    runNpx(['firebase-tools', 'deploy', '--only', 'firestore:rules,functions', '--project', projectId]);
  } catch (err) {
    throw new Error(
      `Firebase 규칙/Functions 배포 실패: ${err?.message || err}\n` +
        '먼저 "npx.cmd firebase-tools login" 으로 로그인되어 있는지 확인하세요. ' +
        '(앱만 배포하려면 "--skip-firebase" 옵션을 사용하세요.)',
    );
  }
}

function previewNextVersion(current, bump) {
  const [maj = 0, min = 0, pat = 0] = String(current).split('.').map((n) => Number.parseInt(n, 10) || 0);
  if (bump === 'major') return `${maj + 1}.0.0`;
  if (bump === 'minor') return `${maj}.${min + 1}.0`;
  return `${maj}.${min}.${pat + 1}`;
}

function parseFlags(argv) {
  const args = new Set(argv);
  const bump = args.has('--major') ? 'major' : args.has('--minor') ? 'minor' : 'patch';
  return {
    bump,
    yes: args.has('--yes') || args.has('-y'),
    dryRun: args.has('--dry-run'),
    skipFirebase: args.has('--skip-firebase'),
  };
}

async function main() {
  const { bump, yes, dryRun, skipFirebase } = parseFlags(process.argv.slice(2));

  // 1. 작업 트리 깨끗한지 확인
  const status = run('git', ['status', '--porcelain'], { capture: true }).stdout;
  if (status) {
    throw new Error(
      '커밋되지 않은 변경사항이 있습니다. 먼저 작업을 커밋하거나 정리한 뒤 실행하세요.\n' + status,
    );
  }

  const startBranch = run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { capture: true }).stdout;
  if (!startBranch || startBranch === 'HEAD') {
    throw new Error('현재 Detached HEAD 상태입니다. 브랜치를 체크아웃한 뒤 실행하세요.');
  }

  // 2. 원격 최신 정보 가져오기
  console.log('\n[1/6] 원격 브랜치 상태 확인 중...');
  run('git', ['fetch', 'origin']);

  // 현재 브랜치가 main/production이 아닌데 main에 아직 안 합쳐진 커밋이 있으면 경고 후 중단
  if (startBranch !== 'main' && startBranch !== 'production') {
    const unmerged = run('git', ['rev-list', '--count', `main..${startBranch}`], { capture: true }).stdout;
    const unmergedCount = Number.parseInt(unmerged, 10) || 0;
    if (unmergedCount > 0) {
      throw new Error(
        `현재 브랜치(${startBranch})에 main으로 아직 머지되지 않은 커밋이 ${unmergedCount}개 있습니다.\n` +
          `먼저 ${startBranch} 내용을 main에 머지한 뒤 다시 실행하세요.`,
      );
    }
  }

  const currentVersion = readVersion();
  const nextVersion = previewNextVersion(currentVersion, bump);
  const firebaseProjectId = resolveFirebaseProjectId();

  console.log('');
  console.log('======================================================');
  console.log('  연등관리시스템 · production 원클릭 자동 배포');
  console.log('======================================================');
  console.log(`  현재 브랜치:   ${startBranch}`);
  console.log(`  버전 변경:     v${currentVersion} → v${nextVersion} (${bump})`);
  console.log(
    `  Firebase 배포: ${skipFirebase ? '건너뜀 (--skip-firebase)' : `firestore:rules + functions (${firebaseProjectId || '미설정'})`}`,
  );
  console.log(
    `  실행 순서:     main 최신화 → ${skipFirebase ? '' : 'Firebase 규칙·함수 배포 → '}버전 커밋·푸시 → production 머지·푸시 → GitHub Actions 자동 빌드`,
  );
  console.log('');

  if (dryRun) {
    if (!skipFirebase && !firebaseProjectId) {
      throw new Error('Firebase 프로젝트 ID를 찾을 수 없습니다.');
    }
    console.log('[dry-run] 사전 점검을 통과했습니다. 실제 변경 없이 종료합니다.');
    return;
  }

  if (!yes && input.isTTY) {
    const rl = readline.createInterface({ input, output });
    try {
      const answer = (await rl.question(`v${nextVersion} 으로 production 배포를 진행할까요? (Y/n): `)).trim().toLowerCase();
      if (answer === 'n' || answer === 'no') {
        console.log('배포를 취소했습니다.');
        return;
      }
    } finally {
      rl.close();
    }
  }

  let switched = false;
  try {
    // 3. main 최신화
    console.log('\n[2/6] main 브랜치 최신화 중...');
    if (startBranch !== 'main') {
      run('git', ['checkout', 'main']);
      switched = true;
    }
    run('git', ['pull', '--ff-only', 'origin', 'main']);

    // 4. Firebase Firestore 규칙 + Cloud Functions 선배포 (신규 앱이 호출할 백엔드를 먼저 반영)
    if (skipFirebase) {
      console.log('\n[3/6] --skip-firebase 옵션으로 Firebase 규칙/Functions 배포를 건너뜁니다.');
    } else {
      console.log('\n[3/6] Firebase Firestore 규칙 및 Cloud Functions 배포 중...');
      deployFirebaseBackend(resolveFirebaseProjectId());
    }

    // 5. 버전 업 + 커밋 + 푸시
    console.log(`\n[4/6] 버전 올리기 및 main 푸시 중 (${bump})...`);
    runNpm(['version', bump, '--no-git-tag-version']);
    const actualVersion = readVersion();
    run('git', ['add', 'package.json', 'package-lock.json']);
    run('git', ['commit', '-m', `chore: release v${actualVersion}`]);
    run('git', ['push', 'origin', 'main']);

    // 6. production 브랜치 머지 + 푸시 → GitHub Actions 자동 실행
    console.log('\n[5/6] production 브랜치 머지 및 푸시 중...');
    const hasLocalProd = run('git', ['show-ref', '--verify', '--quiet', 'refs/heads/production'], { allowFail: true }).ok;
    if (hasLocalProd) {
      run('git', ['checkout', 'production']);
      const hasRemoteProd = run('git', ['show-ref', '--verify', '--quiet', 'refs/remotes/origin/production'], { allowFail: true }).ok;
      if (hasRemoteProd) {
        run('git', ['pull', '--ff-only', 'origin', 'production']);
      }
    } else {
      run('git', ['checkout', '-b', 'production', 'origin/production']);
    }
    switched = true;

    run('git', ['merge', '--ff-only', 'main']);
    run('git', ['push', '-u', 'origin', 'production']);

    // 7. 원래 브랜치로 복귀 (+ 버전 커밋 동기화)
    console.log(`\n[6/6] 원래 브랜치(${startBranch})로 복귀 중...`);
    if (startBranch !== 'production') {
      run('git', ['checkout', startBranch]);
      if (startBranch !== 'main') {
        const synced = run('git', ['merge', '--ff-only', 'main'], { allowFail: true }).ok;
        if (synced) {
          console.log(`      ${startBranch} 브랜치에도 v${actualVersion} 버전 커밋을 동기화했습니다.`);
        }
      }
    }

    console.log('');
    console.log('======================================================');
    console.log(`  v${actualVersion} production 배포 완료!`);
    console.log('======================================================');
    if (!skipFirebase) {
      console.log('  - Firebase Firestore 규칙 및 Cloud Functions 배포 완료');
    }
    console.log('  - GitHub Actions에서 Windows + macOS 자동 빌드, Dropbox 업로드 및 구버전 정리(최신 2개 유지)가 시작되었습니다.');
    console.log('  - 진행 상황 확인: https://github.com/jich0704/temple-member-manager/actions\n');
  } catch (err) {
    if (switched) {
      run('git', ['checkout', startBranch], { allowFail: true });
    }
    throw err;
  }
}

main().catch((err) => {
  console.error('\n[배포 중단]', err?.message || err);
  process.exitCode = 1;
});
