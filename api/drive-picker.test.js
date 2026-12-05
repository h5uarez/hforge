import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { test } from 'node:test';
import { driveAuthRoutes } from './drive-auth.js';

test('hosted picker exchanges a bound code once and only returns the selected ID to the initiating profile', async () => {
  const origin = 'https://hforge.example';
  let exchanged;
  let calls = 0;
  const routes = driveAuthRoutes({ origin, secret: 'test', clientId: 'app', clientSecret: 'test',
    store: { driveGrant: () => 'saved' }, readSession: req => ({ id: req.uid }),
    readBody: req => req.body, json: (res, code, payload) => ({ code, payload }),
    request: async (url, opts) => {
      calls++;
      exchanged = opts.body;
      return Response.json({ access_token: 'fixture', scope: 'https://www.googleapis.com/auth/drive.file' });
    } });
  const post = (name, uid, body = {}) => routes['POST /api/drive/picker/' + name]({
    uid, headers: { origin, 'x-requested-with': 'HForge' }, body: { owner: uid, ...body },
  }, { setHeader() {} });
  const start = (await post('start', 'one')).payload;
  const query = new URL(start.url).searchParams;
  assert.equal(query.get('trigger_onepick'), 'true');
  assert.equal(query.get('state'), start.state);
  const callback = state => routes['GET /api/drive/picker/callback']({
    url: '/api/drive/picker/callback?code=example&picked_file_ids=chosen&state=' + state,
  }, { writeHead(code) { assert.equal(code, 303); }, end() {} });
  await callback('unknown');
  assert.equal(calls, 0);
  await callback(start.state);
  await callback(start.state);
  assert.equal(calls, 1);
  assert.equal(exchanged.get('redirect_uri'), origin + '/api/drive/picker/callback');
  assert.equal(crypto.createHash('sha256').update(exchanged.get('code_verifier')).digest('base64url'), query.get('code_challenge'));
  assert.equal((await post('result', 'two', { state: start.state })).payload.status, 'expired');
  assert.deepEqual((await post('result', 'one', { state: start.state })).payload, { status: 'selected', id: 'chosen' });
});
