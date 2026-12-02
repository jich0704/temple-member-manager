const { build } = require('../package.json');
const { dropboxDownloadUrl } = require('../electron/services/dropboxUpdateProvider.cjs');

const link = process.env.DROPBOX_UPDATE_MANIFEST_URL?.trim();
if (!link) {
  throw new Error('Dropbox 배포판을 빌드하려면 DROPBOX_UPDATE_MANIFEST_URL을 설정하세요.');
}

const manifestUrl = dropboxDownloadUrl(link, '.json');

module.exports = {
  ...build,
  directories: { ...build.directories, output: 'release/dropbox' },
  afterPack: './scripts/configure-dropbox-update.cjs',
  // electron-updater reads the generated app-update.yml for its installer cache.
  // The custom provider uses the full shared file URL embedded by afterPack.
  publish: { provider: 'generic', url: manifestUrl.origin },
};
