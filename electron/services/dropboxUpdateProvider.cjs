const { Provider } = require('electron-updater/out/providers/Provider');

function dropboxDownloadUrl(link, extension) {
  const url = new URL(link);
  if (
    url.origin !== 'https://www.dropbox.com' ||
    url.username || url.password ||
    !/^\/(scl\/fi|s)\/[^/]+\/[^/]+$/.test(url.pathname) ||
    !url.pathname.toLowerCase().endsWith(extension)
  ) {
    throw new Error(`Dropbox ${extension} 파일의 보기용 공유 링크가 필요합니다.`);
  }
  url.searchParams.delete('raw');
  url.searchParams.set('dl', '1');
  url.hash = '';
  return url;
}

class DropboxUpdateProvider extends Provider {
  constructor(options, _updater, runtimeOptions) {
    super({ ...runtimeOptions, isUseMultipleRangeRequest: false });
    this.manifestUrl = dropboxDownloadUrl(options.manifestUrl, '.json');
  }

  async getLatestVersion() {
    const { version, installerUrl, sha512, size } = JSON.parse(await this.httpRequest(
      this.manifestUrl,
      { 'Cache-Control': 'no-cache' },
    ));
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

module.exports = { DropboxUpdateProvider, dropboxDownloadUrl };
