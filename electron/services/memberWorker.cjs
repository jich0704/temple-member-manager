const { parentPort, workerData } = require('node:worker_threads');
const createRepository = require('./memberRepository.cjs');

const repository = createRepository(workerData.cwd);
const methods = new Set(workerData.role === 'read'
  ? ['getMembersPage', 'getLocationStats']
  : ['beginMdbFullSync', 'stageMdbRows', 'commitMdbFullSync', 'discardMdbFullSync',
    'beginMdbDelta', 'stageMdbDelta', 'stageMdbPayments', 'commitMdbDelta', 'discardMdbDelta']);

parentPort.on('message', request => {
  if (!request) {
    repository.close();
    parentPort.close();
    return;
  }
  const { id, method, args } = request;
  try {
    if (!methods.has(method)) throw new Error('허용되지 않은 회원 DB 작업입니다.');
    parentPort.postMessage({ id, value: repository[method](...args) });
  } catch (error) {
    parentPort.postMessage({ id, error: error.message });
  }
});
