const { writeFile } = require('node:fs/promises');
const path = require('node:path');
const { dropboxDownloadUrl } = require('../electron/services/dropboxUpdateProvider.cjs');

module.exports = async ({ appOutDir, electronPlatformName }) => {
  const link = process.env.DROPBOX_UPDATE_MANIFEST_URL?.trim();
  if (electronPlatformName !== 'win32' || !link) return;

  const manifestUrl = dropboxDownloadUrl(link, '.json');
  await writeFile(
    path.join(appOutDir, 'resources', 'dropbox-update.json'),
    JSON.stringify({ manifestUrl: manifestUrl.href }),
  );
};
