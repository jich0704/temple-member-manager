const { test } = require('node:test');
const assert = require('node:assert/strict');

const api = import('../scripts/dropbox-api.mjs');
const file = '/local-test/dropbox-latest.json';
const missing = { error: { '.tag': 'path', path: { '.tag': 'not_found' } } };

// Every HTTP response is in memory. Neither the release CLI nor credentials are used.
function offline(t, ...responses) {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requests.push({ url, ...init });
    assert.ok(responses.length, 'unexpected request');
    return responses.shift();
  });
  return requests;
}

test('manifest setup leaves an existing file alone', async (t) => {
  const { ensureUpdateManifest } = await api;
  const requests = offline(t, Response.json({ '.tag': 'file' }));
  assert.equal(await ensureUpdateManifest('test', file), false);
  assert.equal(requests.length, 1);
  assert.match(requests[0].url, /\/files\/get_metadata$/);
});

test('manifest setup stops on access, throttling, server or ambiguous lookup failures', async (t) => {
  const { ensureUpdateManifest } = await api;
  const statuses = [401, 403, 429, 500, 503, 409, 404];
  const requests = offline(t, ...statuses.map(status => Response.json({ error: { '.tag': 'other' } }, { status })));
  for (const status of statuses) {
    await assert.rejects(ensureUpdateManifest('test', file), new RegExp('HTTP ' + status));
  }
  assert.equal(requests.length, statuses.length);
  assert.ok(requests.every(r => r.url.endsWith('/files/get_metadata')));
});

test('only a confirmed missing manifest gets a create-only placeholder', async (t) => {
  const { ensureUpdateManifest } = await api;
  const requests = offline(t, Response.json(missing, { status: 409 }), Response.json({}));
  assert.equal(await ensureUpdateManifest('test', file), true);
  assert.equal(requests.length, 2);
  assert.match(requests[1].url, /\/files\/upload$/);
  const args = JSON.parse(requests[1].headers['Dropbox-API-Arg']);
  assert.equal(args.path, file);
  assert.equal(args.mode, 'add');
  assert.equal(args.autorename, false);
  assert.deepEqual(JSON.parse(requests[1].body.toString()), {});
});

test('concurrent manifest creation stops without an overwrite retry', async (t) => {
  const { ensureUpdateManifest } = await api;
  const requests = offline(t, Response.json(missing, { status: 409 }), new Response('conflict', { status: 409 }));
  await assert.rejects(ensureUpdateManifest('test', file), /conflict/);
  assert.equal(requests.length, 2);
  assert.equal(JSON.parse(requests[1].headers['Dropbox-API-Arg']).mode, 'add');
});

test('failed, partial and invalid manifest downloads never become an empty release', async (t) => {
  const { downloadSmallJson } = await api;
  const replies = [
    ...[401, 429, 503, 206].map(status => Response.json({}, { status })),
    ...['', '{"mac":', 'null', '[]', 'false', '"error"'].map(value => new Response(value)),
  ];
  const requests = offline(t, ...replies);
  for (let i = 0; i < replies.length; i++) {
    await assert.rejects(downloadSmallJson('test', file), /덮어쓰기/);
  }
  assert.ok(requests.every(r => r.url.endsWith('/files/download')));
});

test('valid, initial and legacy manifest objects are preserved and normal writes retain their mode', async (t) => {
  const { downloadSmallJson, uploadSmallFile } = await api;
  const objects = [{}, { version: '1.0.4' }, { win: { version: '1.0.4' }, mac: { version: '1.0.3' }, other: true }];
  const requests = offline(t, ...objects.map(value => Response.json(value)), Response.json({}));
  for (const value of objects) assert.deepEqual(await downloadSmallJson('test', file), value);
  await uploadSmallFile('test', file, JSON.stringify(objects[2]));
  assert.equal(JSON.parse(requests.at(-1).headers['Dropbox-API-Arg']).mode, 'overwrite');
});

test('a dropped connection after packaging re-reads the same manifest and preserves both platforms', async t => {
  const { downloadSmallJson } = await api;
  const expected = { projectId:'test-project', win:{version:'1.0.7'}, mac:{version:'1.0.7'} };
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.match(url, /\/files\/download$/);
    assert.equal(JSON.parse(init.headers['Dropbox-API-Arg']).path, file);
    assert.equal(init.headers.Connection, 'close');
    if (++calls === 1) throw new TypeError('fetch failed');
    return Response.json(expected);
  });
  assert.deepEqual(await downloadSmallJson('test', file), expected);
  assert.equal(calls, 2);
});

test('repeated connection loss stops publication without creating an empty manifest', async t => {
  const { downloadSmallJson } = await api;
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async url => {
    assert.match(url, /\/files\/download$/);
    calls++;
    throw new TypeError('fetch failed');
  });
  await assert.rejects(downloadSmallJson('test', file), /fetch failed/);
  assert.equal(calls, 3);
});
