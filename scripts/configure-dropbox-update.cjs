const { readdir, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { dropboxDownloadUrl } = require('../electron/services/dropboxUpdateProvider.cjs');

async function resolveResourcesDir(appOutDir, electronPlatformName, packager) {
  if (electronPlatformName === 'win32') {
    return path.join(appOutDir, 'resources');
  }
  if (electronPlatformName === 'darwin') {
    const appName = packager?.appInfo?.productFilename
      ? `${packager.appInfo.productFilename}.app`
      : (await readdir(appOutDir)).find((name) => name.endsWith('.app'));
    if (!appName) return null;
    return path.join(appOutDir, appName, 'Contents', 'Resources');
  }
  return null;
}

module.exports = async ({ appOutDir, electronPlatformName, packager }) => {
  const link = process.env.DROPBOX_UPDATE_MANIFEST_URL?.trim();
  if (!link) return;

  const resourcesDir = await resolveResourcesDir(appOutDir, electronPlatformName, packager);
  if (!resourcesDir) return;

  const manifestUrl = dropboxDownloadUrl(link, '.json');
  const { readFile } = require('node:fs/promises');
  const projectId = JSON.parse(await readFile(path.join(resourcesDir, 'app', 'dist', 'temple-project.json'), 'utf8'));
  if (!projectId || (process.env.VITE_FIREBASE_PROJECT_ID && projectId !== process.env.VITE_FIREBASE_PROJECT_ID)) {
    throw Error('설치파일의 프로젝트 설정이 일치하지 않습니다.');
  }
  await writeFile(
    path.join(resourcesDir, 'dropbox-update.json'),
    JSON.stringify({ manifestUrl: manifestUrl.href, projectId }),
  );
};
