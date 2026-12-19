const { Provider } = require('electron-updater/out/providers/Provider');

function dropboxDownloadUrl(link, extensions) {
  const allowed = Array.isArray(extensions) ? extensions : [extensions];
  const url = new URL(link);
  const lowerPath = url.pathname.toLowerCase();
  if (
    url.origin !== 'https://www.dropbox.com' ||
    url.username || url.password ||
    !/^\/(scl\/fi|s)\/[^/]+\/[^/]+$/.test(url.pathname) ||
    !allowed.some((ext) => lowerPath.endsWith(ext))
  ) {
    throw new Error(`Dropbox ${allowed.join('/')} 파일의 보기용 공유 링크가 필요합니다.`);
  }
  url.searchParams.delete('raw');
  url.searchParams.set('dl', '1');
  url.hash = '';
  return url;
}

function compareSemver(a, b) {
  const pa = String(a || '').replace(/^v/i, '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = String(b || '').replace(/^v/i, '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i += 1) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function checkUpdateProject(data, projectId, platform) {
  if (!projectId || data?.projectId !== projectId || data?.[platform]?.projectId !== projectId) {
    throw Error('다른 현장의 업데이트는 설치할 수 없습니다.');
  }
}

class DropboxUpdateProvider extends Provider {
  constructor(options, _updater, runtimeOptions) {
    super({ ...runtimeOptions, isUseMultipleRangeRequest: false });
    this.projectId = options.projectId;
    this.manifestUrl = dropboxDownloadUrl(options.manifestUrl, '.json');
  }

  async getLatestVersion() {
    const raw = JSON.parse(await this.httpRequest(
      this.manifestUrl,
      { 'Cache-Control': 'no-cache' },
    ));

    checkUpdateProject(raw, this.projectId, process.platform === 'darwin' ? 'mac' : 'win');
    if (process.platform === 'darwin') {
      const mac = raw?.mac;
      if (
        !mac ||
        typeof mac.version !== 'string' ||
        typeof mac.sha512 !== 'string' ||
        !/^[A-Za-z0-9+/]{86}==$/.test(mac.sha512) ||
        !Number.isSafeInteger(mac.size) || mac.size <= 0
      ) {
        throw new Error('Dropbox macOS 업데이트 정보가 올바르지 않습니다.');
      }
      const url = dropboxDownloadUrl(mac.zipUrl, '.zip').href;
      return { version: mac.version, files: [{ url, sha512: mac.sha512, size: mac.size }] };
    }

    const win = raw?.win && typeof raw.win === 'object' ? raw.win : raw;
    const { version, installerUrl, sha512, size } = win || {};
    if (
      typeof version !== 'string' ||
      typeof sha512 !== 'string' ||
      !/^[A-Za-z0-9+/]{86}==$/.test(sha512) ||
      !Number.isSafeInteger(size) || size <= 0
    ) {
      throw new Error('Dropbox 업데이트 정보가 올바르지 않습니다.');
    }

    const url = dropboxDownloadUrl(installerUrl, '.exe').href;
    return { version, files: [{ url, sha512, size }] };
  }

  resolveFiles({ files }) {
    return files.map((info) => ({ url: new URL(info.url), info }));
  }
}

module.exports = { checkUpdateProject, DropboxUpdateProvider, dropboxDownloadUrl, compareSemver };
