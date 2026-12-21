import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { dropboxDownloadUrl } = require('../electron/services/dropboxUpdateProvider.cjs');

export const DROPBOX_ENV_FILE = path.resolve('.env.dropbox.local');

export function dropboxApiArg(obj) {
  return JSON.stringify(obj).replace(/[\u007f-\uffff]/g, (ch) =>
    '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'),
  );
}

export function normalizeDropboxFolder(folder) {
  const trimmed = String(folder || '').trim().replace(/\\/g, '/').replace(/\/+$/g, '');
  if (!trimmed || trimmed === '/') return '';
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

export function joinDropboxPath(folder, fileName) {
  const base = normalizeDropboxFolder(folder);
  const cleanName = String(fileName || '').replace(/^\/+/, '');
  return base ? `${base}/${cleanName}` : `/${cleanName}`;
}

export function loadDropboxConfig() {
  const fileValues = {};
  if (existsSync(DROPBOX_ENV_FILE)) {
    const lines = readFileSync(DROPBOX_ENV_FILE, 'utf8').split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let value = trimmed.slice(eq + 1).trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      fileValues[key] = value;
    }
  }

  return {
    appKey: (process.env.DROPBOX_APP_KEY || fileValues.DROPBOX_APP_KEY || '').trim(),
    appSecret: (process.env.DROPBOX_APP_SECRET || fileValues.DROPBOX_APP_SECRET || '').trim(),
    refreshToken: (process.env.DROPBOX_REFRESH_TOKEN || fileValues.DROPBOX_REFRESH_TOKEN || '').trim(),
    folder: normalizeDropboxFolder(process.env.DROPBOX_DEPLOY_FOLDER ?? fileValues.DROPBOX_DEPLOY_FOLDER ?? ''),
    manifestUrl: (process.env.DROPBOX_UPDATE_MANIFEST_URL || fileValues.DROPBOX_UPDATE_MANIFEST_URL || '').trim(),
  };
}

export function saveDropboxConfig(config) {
  const lines = [
    '# Dropbox 원클릭 배포 설정 (로컬 전용 - Git에 절대 커밋하지 마세요)',
    `DROPBOX_APP_KEY=${config.appKey || ''}`,
  ];
  if (config.appSecret) {
    lines.push(`DROPBOX_APP_SECRET=${config.appSecret}`);
  }
  lines.push(
    `DROPBOX_REFRESH_TOKEN=${config.refreshToken || ''}`,
    `DROPBOX_DEPLOY_FOLDER=${normalizeDropboxFolder(config.folder || '')}`,
    `DROPBOX_UPDATE_MANIFEST_URL=${config.manifestUrl || ''}`,
    '',
  );
  writeFileSync(DROPBOX_ENV_FILE, lines.join('\n'), 'utf8');
}

export async function refreshAccessToken({ appKey, appSecret, refreshToken }) {
  if (!appKey || !refreshToken) {
    throw new Error('Dropbox 설정이 없습니다. 먼저 npm.cmd run dropbox:setup 을 실행하세요.');
  }

  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    client_id: appKey,
  });
  if (appSecret) {
    body.set('client_secret', appSecret);
  }

  const res = await fetch('https://api.dropboxapi.com/oauth2/token', {
    signal: AbortSignal.timeout(15000),
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    throw new Error(`Dropbox 액세스 토큰 갱신 실패: ${data.error_description || data.error || `HTTP ${res.status}`}`);
  }
  return data.access_token;
}

async function dropboxRpc(accessToken, endpoint, payload) {
  const res = await fetch(`https://api.dropboxapi.com/2/${endpoint}`, {
    signal: AbortSignal.timeout(30000),
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: payload === undefined ? 'null' : JSON.stringify(payload),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    // plain text error from Dropbox
  }
  return { ok: res.ok, status: res.status, json, text };
}

export async function getCurrentAccount(accessToken) {
  const res = await dropboxRpc(accessToken, 'users/get_current_account');
  if (!res.ok) {
    throw new Error(`Dropbox 계정 확인 실패: ${res.json?.error_summary || res.text || `HTTP ${res.status}`}`);
  }
  return res.json;
}

export async function ensureFolderExists(accessToken, folderPath) {
  const normalized = normalizeDropboxFolder(folderPath);
  if (!normalized) return;

  const meta = await dropboxRpc(accessToken, 'files/get_metadata', { path: normalized });
  if (meta.ok) return;

  const created = await dropboxRpc(accessToken, 'files/create_folder_v2', {
    path: normalized,
    autorename: false,
  });
  if (!created.ok) {
    const summary = created.json?.error_summary || '';
    if (!summary.includes('conflict/folder')) {
      throw new Error(`Dropbox 폴더 생성 실패 (${normalized}): ${summary || created.text || `HTTP ${created.status}`}`);
    }
  }
}

export async function pathExists(accessToken, dropboxPath) {
  const res = await dropboxRpc(accessToken, 'files/get_metadata', { path: dropboxPath });
  if (res.ok) return true;
  const error = res.json?.error;
  if (res.status === 409 && error?.['.tag'] === 'path' && error.path?.['.tag'] === 'not_found') {
    return false;
  }
  throw new Error(`Dropbox 파일 존재 여부를 확인하지 못했습니다 (HTTP ${res.status}). 기존 파일을 유지합니다.`);
}

export async function ensureUpdateManifest(accessToken, dropboxPath) {
  if (await pathExists(accessToken, dropboxPath)) return false;
  // Another release may have created the file since the metadata check.
  await uploadSmallFile(accessToken, dropboxPath, '{}\n', { createOnly: true });
  return true;
}

export async function listFolderEntries(accessToken, folderPath) {
  const normalized = normalizeDropboxFolder(folderPath);
  const entries = [];

  let res = await dropboxRpc(accessToken, 'files/list_folder', {
    path: normalized,
    recursive: false,
    include_deleted: false,
  });
  if (!res.ok) {
    throw new Error(`Dropbox 폴더 목록 조회 실패 (${normalized || '/'}): ${res.json?.error_summary || res.text || `HTTP ${res.status}`}`);
  }
  entries.push(...(res.json?.entries || []));

  while (res.json?.has_more && res.json?.cursor) {
    res = await dropboxRpc(accessToken, 'files/list_folder/continue', {
      cursor: res.json.cursor,
    });
    if (!res.ok) {
      throw new Error(`Dropbox 폴더 추가 목록 조회 실패: ${res.json?.error_summary || res.text || `HTTP ${res.status}`}`);
    }
    entries.push(...(res.json?.entries || []));
  }

  return entries.filter((entry) => entry?.['.tag'] === 'file');
}

export async function deletePath(accessToken, dropboxPath) {
  const res = await dropboxRpc(accessToken, 'files/delete_v2', { path: dropboxPath });
  if (!res.ok) {
    const summary = res.json?.error_summary || '';
    if (summary.includes('path_lookup/not_found')) {
      return { deleted: false, alreadyMissing: true };
    }
    throw new Error(`Dropbox 파일 삭제 실패 (${dropboxPath}): ${summary || res.text || `HTTP ${res.status}`}`);
  }
  return { deleted: true, metadata: res.json?.metadata || null };
}

export function extractReleaseInfo(fileName) {
  const name = String(fileName || '').trim();
  const lower = name.toLowerCase();
  if (!name || lower === 'dropbox-latest.json') return null;

  let platform = null;
  if (lower.endsWith('.exe')) {
    platform = 'win';
  } else if (lower.endsWith('.dmg') || lower.endsWith('.zip')) {
    platform = 'mac';
  } else {
    return null;
  }

  const match = name.match(/(?:^|[\s_-])v?(\d+\.\d+\.\d+)(?=$|[\s_.-])/i);
  if (!match) return null;
  return { platform, version: match[1] };
}

export function compareSemverDesc(a, b) {
  const pa = String(a || '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = String(b || '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i += 1) {
    const diff = (pb[i] || 0) - (pa[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export function selectOldReleaseFilesToDelete(
  entries,
  { platform, keepVersions = 2, protectedVersions = [], protectedNames = [] } = {},
) {
  const keepCount = Number.isFinite(keepVersions) ? Math.max(0, Math.floor(keepVersions)) : 2;
  if (keepCount <= 0) {
    return { keptVersions: [], deletedVersions: [], filesToDelete: [] };
  }

  const protectedNameSet = new Set(
    ['dropbox-latest.json', ...protectedNames].filter(Boolean).map((n) => String(n).toLowerCase()),
  );

  const matched = [];
  for (const entry of entries || []) {
    if (!entry?.name) continue;
    const info = extractReleaseInfo(entry.name);
    if (!info) continue;
    if (platform && info.platform !== platform) continue;
    matched.push({ entry, ...info });
  }

  const uniqueVersions = [...new Set(matched.map((item) => item.version))].sort(compareSemverDesc);
  const keepSet = new Set(uniqueVersions.slice(0, keepCount));
  for (const ver of protectedVersions) {
    if (ver) keepSet.add(String(ver));
  }

  const filesToDelete = matched
    .filter((item) => !keepSet.has(item.version) && !protectedNameSet.has(item.entry.name.toLowerCase()))
    .map((item) => item.entry);

  const keptVersions = uniqueVersions.filter((ver) => keepSet.has(ver));
  const deletedVersions = uniqueVersions.filter((ver) => !keepSet.has(ver));
  return { keptVersions, deletedVersions, filesToDelete };
}

export async function pruneOldReleases(accessToken, folderPath, options = {}) {
  const entries = await listFolderEntries(accessToken, folderPath);
  const { keptVersions, deletedVersions, filesToDelete } = selectOldReleaseFilesToDelete(entries, options);

  const deletedFiles = [];
  const failedFiles = [];
  let freedBytes = 0;

  for (const file of filesToDelete) {
    const targetPath = file.path_lower || file.path_display || joinDropboxPath(folderPath, file.name);
    try {
      await deletePath(accessToken, targetPath);
      deletedFiles.push({ name: file.name, path: file.path_display || targetPath, size: file.size || 0 });
      freedBytes += file.size || 0;
    } catch (err) {
      failedFiles.push({ name: file.name, path: file.path_display || targetPath, error: err?.message || String(err) });
    }
  }

  return { keptVersions, deletedVersions, deletedFiles, failedFiles, freedBytes };
}

export async function downloadSmallJson(accessToken, dropboxPath, { withRevision = false } = {}) {
  // This endpoint only reads metadata. Never replay an upload or treat a lost connection as {}.
  const read = () => fetch('https://content.dropboxapi.com/2/files/download', {
    method: 'POST',
    signal: AbortSignal.timeout(15000),
    headers: {
      Authorization: 'Bearer ' + accessToken,
      'Dropbox-API-Arg': dropboxApiArg({ path: dropboxPath }),
      Connection: 'close',
    },
  });
  let res;
  for (let attempt = 0; ; attempt++) {
    try {
      res = await read();
      break;
    } catch (error) {
      if (!(error instanceof TypeError) || attempt >= 2) throw error;
      console.warn('Dropbox 업데이트 정보 연결 재시도', attempt + 1, error.cause?.code || '');
      await new Promise(resolve => setTimeout(resolve, 500 * (attempt + 1)));
    }
  }
  if (res.status !== 200) {
    throw new Error(`기존 업데이트 정보를 읽지 못했습니다 (HTTP ${res.status}). 덮어쓰기를 중단합니다.`);
  }
  const text = await res.text();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('기존 업데이트 정보의 JSON을 해석하지 못해 덮어쓰기를 중단합니다.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('기존 업데이트 정보가 JSON 객체가 아니어서 덮어쓰기를 중단합니다.');
  }
  if (withRevision) {
    const rev = JSON.parse(res.headers.get('dropbox-api-result') || '{}').rev;
    if (!rev) throw Error('Dropbox 파일 리비전 확인 실패');
    return { data: parsed, rev };
  }
  return parsed;
}

export async function uploadSmallFile(accessToken, dropboxPath, bufferOrString, { createOnly = false, revision } = {}) {
  const body = Buffer.isBuffer(bufferOrString) ? bufferOrString : Buffer.from(bufferOrString, 'utf8');
  const res = await fetch('https://content.dropboxapi.com/2/files/upload', {
    method: 'POST',
    signal: AbortSignal.timeout(30000),
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/octet-stream',
      'Dropbox-API-Arg': dropboxApiArg({
        path: dropboxPath,
        mode: revision ? { '.tag': 'update', update: revision } : createOnly ? 'add' : 'overwrite',
        autorename: false,
        mute: true,
      }),
    },
    body,
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Dropbox 파일 업로드 실패 (${dropboxPath}): ${text || `HTTP ${res.status}`}`);
  }
  return JSON.parse(text);
}

export async function uploadLargeFile(accessToken, localPath, dropboxPath, onProgress) {
  const totalSize = statSync(localPath).size;
  if (totalSize === 0) {
    throw new Error(`파일이 비어 있습니다: ${localPath}`);
  }

  const chunkSize = 8 * 1024 * 1024; // 8MB chunks
  const stream = createReadStream(localPath, { highWaterMark: chunkSize });

  let sessionId = null;
  let offset = 0;
  let pending = Buffer.alloc(0);

  async function sendChunk(chunk, isFirst, isLast) {
    if (isFirst && isLast) {
      await uploadSmallFile(accessToken, dropboxPath, chunk);
      offset += chunk.length;
      onProgress?.(offset, totalSize);
      return;
    }

    if (isFirst) {
      const res = await fetch('https://content.dropboxapi.com/2/files/upload_session/start', {
        signal: AbortSignal.timeout(120000),
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/octet-stream',
          'Dropbox-API-Arg': dropboxApiArg({ close: false }),
        },
        body: chunk,
      });
      const text = await res.text();
      if (!res.ok) {
        throw new Error(`Dropbox 업로드 세션 시작 실패: ${text || `HTTP ${res.status}`}`);
      }
      sessionId = JSON.parse(text).session_id;
      offset += chunk.length;
      onProgress?.(offset, totalSize);
      return;
    }

    if (!isLast) {
      const res = await fetch('https://content.dropboxapi.com/2/files/upload_session/append_v2', {
        signal: AbortSignal.timeout(120000),
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/octet-stream',
          'Dropbox-API-Arg': dropboxApiArg({
            cursor: { session_id: sessionId, offset },
            close: false,
          }),
        },
        body: chunk,
      });
      const text = await res.text();
      if (!res.ok) {
        throw new Error(`Dropbox 청크 업로드 실패 (offset=${offset}): ${text || `HTTP ${res.status}`}`);
      }
      offset += chunk.length;
      onProgress?.(offset, totalSize);
      return;
    }

    const res = await fetch('https://content.dropboxapi.com/2/files/upload_session/finish', {
      signal: AbortSignal.timeout(120000),
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/octet-stream',
        'Dropbox-API-Arg': dropboxApiArg({
          cursor: { session_id: sessionId, offset },
          commit: {
            path: dropboxPath,
            mode: 'overwrite',
            autorename: false,
            mute: true,
          },
        }),
      },
      body: chunk,
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`Dropbox 업로드 완료 처리 실패: ${text || `HTTP ${res.status}`}`);
    }
    offset += chunk.length;
    onProgress?.(offset, totalSize);
  }

  let sentFirst = false;
  for await (const piece of stream) {
    pending = pending.length ? Buffer.concat([pending, piece]) : piece;
    while (pending.length >= chunkSize) {
      const slice = pending.subarray(0, chunkSize);
      pending = pending.subarray(chunkSize);
      const isLast = pending.length === 0 && offset + slice.length >= totalSize;
      await sendChunk(slice, !sentFirst, isLast);
      sentFirst = true;
    }
  }

  if (pending.length > 0 || !sentFirst) {
    await sendChunk(pending, !sentFirst, true);
  } else if (offset === totalSize && sessionId) {
    // Finish was not called if exact multiple of chunkSize and loop did not mark isLast
    // (handled above by isLast check)
  }
}

export async function getOrCreatePublicViewLink(accessToken, dropboxPath) {
  const existing = await dropboxRpc(accessToken, 'sharing/list_shared_links', {
    path: dropboxPath,
    direct_only: true,
  });
  if (existing.ok && Array.isArray(existing.json?.links)) {
    const publicViewer = existing.json.links.find(
      (link) =>
        link?.url &&
        (link?.link_permissions?.effective_audience?.['.tag'] === 'public' ||
          link?.link_permissions?.requested_visibility?.['.tag'] === 'public'),
    );
    if (publicViewer?.url) {
      return publicViewer.url;
    }
    if (existing.json.links[0]?.url) {
      return existing.json.links[0].url;
    }
  }

  let created = await dropboxRpc(accessToken, 'sharing/create_shared_link_with_settings', {
    path: dropboxPath,
    settings: {
      audience: 'public',
      access: 'viewer',
      requested_visibility: 'public',
    },
  });

  if (!created.ok && !created.json?.error?.shared_link_already_exists) {
    // Fallback for Dropbox Basic accounts that restrict explicit settings fields
    created = await dropboxRpc(accessToken, 'sharing/create_shared_link_with_settings', {
      path: dropboxPath,
      settings: {
        requested_visibility: 'public',
      },
    });
  }

  if (created.ok && created.json?.url) {
    return created.json.url;
  }

  const existingUrl = created.json?.error?.shared_link_already_exists?.metadata?.url;
  if (existingUrl) {
    return existingUrl;
  }

  throw new Error(
    `Dropbox 공유 링크 생성 실패 (${dropboxPath}): ${created.json?.error_summary || created.text || `HTTP ${created.status}`}`,
  );
}

export async function computeFileHashAndSize(filePath) {
  const hash = createHash('sha512');
  let size = 0;
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk);
    size += chunk.length;
  }
  if (!size) {
    throw new Error(`파일이 비어 있습니다: ${filePath}`);
  }
  return { sha512: hash.digest('base64'), size };
}

export async function verifyPublicManifest(manifestShareUrl, expectedVersion, expectedSize, platform = 'win') {
  const jsonDownloadUrl = dropboxDownloadUrl(manifestShareUrl, '.json').href;
  const res = await fetch(jsonDownloadUrl, { cache: 'no-store', redirect: 'follow', signal:AbortSignal.timeout(15000) });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`공개 매니페스트 검증 실패 (HTTP ${res.status})`);
  }
  if (text.trim().startsWith('<')) {
    throw new Error('매니페스트 링크가 JSON 대신 HTML을 반환했습니다. 공유 권한을 확인하세요.');
  }

  const data = JSON.parse(text);
  const target = platform === 'mac' ? data?.mac : data?.win || data;
  if (!target || typeof target !== 'object') {
    throw new Error(`매니페스트에 ${platform} 배포 정보가 없습니다.`);
  }
  if (expectedVersion && target.version !== expectedVersion) {
    throw new Error(`매니페스트 버전 불일치: 기대=${expectedVersion}, 실제=${target.version}`);
  }
  if (expectedSize && target.size !== expectedSize) {
    throw new Error(`매니페스트 크기 불일치: 기대=${expectedSize}, 실제=${target.size}`);
  }

  const targetLink = platform === 'mac' ? target.dmgUrl || target.zipUrl : target.installerUrl;
  const targetExt = platform === 'mac' ? ['.dmg', '.zip'] : '.exe';
  await verifyBinaryLink(targetLink, targetExt);
  return data;
}

export async function verifyBinaryLink(targetLink, targetExt) {
  const binaryDownloadUrl = dropboxDownloadUrl(targetLink, targetExt).href;
  const binRes = await fetch(binaryDownloadUrl, {
    method: 'GET',
    signal: AbortSignal.timeout(15000),
    headers: { Range: 'bytes=0-1' },
    cache: 'no-store',
    redirect: 'follow',
  });
  await binRes.body?.cancel();
  if (![200,206].includes(binRes.status)) {
    throw new Error(`공개 설치 파일 다운로드 검증 실패 (HTTP ${binRes.status})`);
  }
  const contentType = binRes.headers.get('content-type') || '';
  if (contentType.includes('text/html')) {
    throw new Error('설치 파일 링크가 바이너리가 아닌 HTML을 반환했습니다.');
  }
}
