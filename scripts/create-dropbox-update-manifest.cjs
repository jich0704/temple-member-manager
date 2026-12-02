const { createHash } = require('node:crypto');
const { createReadStream } = require('node:fs');
const { writeFile } = require('node:fs/promises');
const path = require('node:path');
const { dropboxDownloadUrl } = require('../electron/services/dropboxUpdateProvider.cjs');
const { version } = require('../package.json');

async function main() {
  const [installerPath, link] = process.argv.slice(2);
  if (!installerPath || !link || path.extname(installerPath).toLowerCase() !== '.exe') {
    throw new Error('사용법: npm run dropbox:manifest -- <설치 파일.exe> <Dropbox 설치 파일 공유 링크>');
  }

  const installerUrl = dropboxDownloadUrl(link, '.exe').href;
  const hash = createHash('sha512');
  let size = 0;
  for await (const chunk of createReadStream(installerPath)) {
    hash.update(chunk);
    size += chunk.length;
  }
  if (!size) throw new Error('설치 파일이 비어 있습니다.');

  const manifest = { version, installerUrl, sha512: hash.digest('base64'), size };
  const output = path.join(path.dirname(installerPath), 'dropbox-latest.json');
  await writeFile(output, JSON.stringify(manifest, null, 2) + '\n');
  console.log(output);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
