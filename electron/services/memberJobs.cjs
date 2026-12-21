const { Worker } = require('node:worker_threads');
const path = require('node:path');

// A previous login may still be finishing its last SQLite transaction. Never
// open the same profile and recover its pending settings before the writer exits.
const draining = new Set();

function openQueue(cwd, role) {
  let worker;
  let closed = false;
  let drainingWriter = false;
  let finished;
  let sequence = 0;
  const pending = new Map();
  function start() {
    const thread = new Worker(path.join(__dirname, 'memberWorker.cjs'), { workerData: { cwd, role } });
    finished = new Promise(resolve => thread.once('exit', resolve));
    thread.on('message', ({ id, value, error }) => {
      const entry = pending.get(id);
      if (!entry) return;
      pending.delete(id);
      if (error) entry.reject(new Error(error));
      else entry.resolve(value);
    });
    let failure;
    thread.on('error', error => { failure = error; });
    thread.on('exit', () => {
      worker = undefined;
      if (drainingWriter) draining.delete(cwd);
      for (const entry of pending.values()) {
        entry.reject(failure || new Error('회원 DB 작업이 중단되었습니다.'));
      }
      pending.clear();
    });
    return thread;
  }
  return {
    run(method, ...args) {
      return new Promise((resolve, reject) => {
        if (closed) throw new Error('로그인 세션이 변경되었습니다.');
        worker ??= start();
        const id = ++sequence;
        worker.postMessage({ id, method, args });
        pending.set(id, { resolve, reject });
      });
    },
    close() {
      if (closed) return finished;
      closed = true;
      if (!worker) return;
      drainingWriter = role === 'write' && pending.size > 0;
      if (drainingWriter) draining.add(cwd);
      for (const entry of pending.values()) entry.reject(new Error('로그인 세션이 변경되었습니다.'));
      pending.clear();
      // Let an already submitted commit finish atomically, including its recovery marker.
      worker.postMessage(null);
      return finished;
    },
  };
}

function assertReady(cwd) {
  if (draining.has(cwd)) throw new Error('이전 명단 저장을 마친 뒤 다시 로그인해 주세요.');
}

module.exports = { openQueue, assertReady };
