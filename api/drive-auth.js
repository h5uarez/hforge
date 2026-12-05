import crypto from 'node:crypto';

const scope = 'https://www.googleapis.com/auth/drive.file';

export function driveAuthRoutes({ store, secret, origin, clientId, clientSecret, readSession, readBody, json, request = fetch }) {
  const key = crypto.hkdfSync('sha256', secret, '', 'hforge/drive-grants/v1', 32);
  function seal(uid, token) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(uid));
    const bytes = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString('base64');
  }
  function open(uid, sealed) {
    const bytes = Buffer.from(sealed, 'base64');
    const cipher = crypto.createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
    cipher.setAAD(Buffer.from(uid));
    cipher.setAuthTag(bytes.subarray(12, 28));
    return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8');
  }
  // One short-lived picker per profile. Its callback may open in Safari while the
  // signed-in PWA is suspended. Only the original HForge profile can collect it.
  const picks = new Map();
  const callback = origin + '/api/drive/picker/callback';
  const lifetime = 10 * 60 * 1000;
  function startPicker(uid) {
    for (const [id, pick] of picks) {
      if (pick.uid === uid || pick.until <= Date.now()) picks.delete(id);
    }
    const state = crypto.randomBytes(32).toString('base64url');
    const verifier = crypto.randomBytes(32).toString('base64url');
    picks.set(state, { uid, until: Date.now() + lifetime, verifier, status: 'pending' });
    const query = new URLSearchParams({ client_id: clientId, redirect_uri: callback, response_type: 'code',
      scope, prompt: 'consent', trigger_onepick: 'true', state, code_challenge_method: 'S256',
      code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url') });
    return { state, url: 'https://accounts.google.com/o/oauth2/v2/auth?' + query };
  }
  async function pickerCallback(req, res) {
    const params = new URL(req.url, origin).searchParams;
    const state = params.get('state');
    const pick = picks.get(state);
    let destination = '/#/plan';
    if (pick && pick.status === 'pending' && pick.until > Date.now()) {
      destination += '?drivePick=' + encodeURIComponent(state);
      pick.status = 'processing';
      try {
        const id = params.get('picked_file_ids');
        if (params.get('error') === 'access_denied') pick.status = 'cancelled';
        else if (!params.get('error') && params.get('code') && /^[a-zA-Z0-9_-]{1,256}$/.test(id || '')) {
          const result = await request('https://oauth2.googleapis.com/token', { method: 'POST',
            body: new URLSearchParams({ grant_type: 'authorization_code', client_id: clientId, client_secret: clientSecret,
              code: params.get('code'), redirect_uri: callback, code_verifier: pick.verifier }), signal: AbortSignal.timeout(15000) });
          const grant = await result.json();
          if (result.ok && grant.access_token && grant.scope?.split(' ').includes(scope)) {
            pick.id = id;
            pick.status = 'selected';
          }
        }
      } catch { /* the original window receives the failure below */ }
      delete pick.verifier;
      if (pick.status === 'processing') pick.status = 'failed';
    }
    res.writeHead(303, { Location: destination, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    res.end();
  }
  function route(action) {
    return async (req, res) => {
      const user = readSession(req);
      if (!user) return json(res, 401, { error: 'Sign in to HForge' });
      if (!clientId || !clientSecret) return json(res, 503, { error: 'Drive OAuth is not configured' });
      const uid = user.id;
      const saved = store.driveGrant(uid);
      if (action === 'status') return json(res, 200, { connected: Boolean(saved) });
      if (req.headers.origin !== origin || req.headers['x-requested-with'] !== 'HForge') return json(res, 403, { error: 'Invalid origin' });
      const body = await readBody(req);
      if (body.owner !== uid) return json(res, 409, { error: 'HForge profile changed' });
      if (action === 'picker-start' || action === 'picker-result') {
        res.setHeader('Cache-Control', 'no-store');
        if (!saved) return json(res, 409, { error: 'Vuelve a conectar Google Drive', reconnect: true });
        if (action === 'picker-start') return json(res, 200, startPicker(uid));
        const pick = picks.get(body.state);
        if (!pick || pick.uid !== uid || pick.until <= Date.now()) return json(res, 200, { status: 'expired' });
        return json(res, 200, { status: pick.status, id: pick.id });
      }
      if (action === 'disconnect') {
        if (saved) {
          const revoked = await request('https://oauth2.googleapis.com/revoke', {
            method: 'POST', body: new URLSearchParams({ token: open(uid, saved) }), signal: AbortSignal.timeout(15000),
          });
          if (!revoked.ok && !(revoked.status === 400 && (await revoked.json().catch(() => ({}))).error === 'invalid_token')) {
            return json(res, 502, { error: 'No se pudo desconectar Google Drive. Inténtalo otra vez.' });
          }
          store.removeDriveGrant(uid, saved);
        }
        return json(res, 200, { connected: false });
      }
      let params;
      if (action === 'connect') {
        if (typeof body.code !== 'string' || !body.code || body.code.length > 4096) return json(res, 400, { error: 'Invalid code' });
        params = { grant_type: 'authorization_code', code: body.code, redirect_uri: origin };
      } else {
        if (!saved) return json(res, 409, { error: 'Vuelve a conectar Google Drive', reconnect: true });
        params = { grant_type: 'refresh_token', refresh_token: open(uid, saved) };
      }
      const response = await request('https://oauth2.googleapis.com/token', {
        method: 'POST', body: new URLSearchParams({ ...params, client_id: clientId, client_secret: clientSecret }), signal: AbortSignal.timeout(15000),
      });
      const grant = await response.json();
      if (!response.ok) {
        if (action === 'token' && grant.error === 'invalid_grant') {
          store.removeDriveGrant(uid, saved);
          return json(res, 409, { error: 'Vuelve a conectar Google Drive', reconnect: true });
        }
        return json(res, 502, { error: 'Google no ha podido autorizar el acceso a Drive' });
      }
      if (!grant.access_token || (action === 'connect' && (!grant.refresh_token || !grant.scope?.split(' ').includes(scope)))) {
        return json(res, 400, { error: 'Google no concedió acceso renovable a Drive. Revisa los permisos de HForge en tu cuenta de Google y vuelve a vincularla.' });
      }
      if (store.driveGrant(uid) !== saved) return json(res, 409, { error: 'Drive connection changed' });
      if (grant.refresh_token) store.saveDriveGrant(uid, seal(uid, grant.refresh_token));
      return json(res, 200, { access_token: grant.access_token, expires_in: grant.expires_in });
    };
  }
  return {
    'POST /api/drive/picker/start': route('picker-start'),
    'POST /api/drive/picker/result': route('picker-result'),
    'GET /api/drive/picker/callback': pickerCallback,
    'GET /api/drive/status': route('status'),
    'POST /api/drive/connect': route('connect'),
    'POST /api/drive/token': route('token'),
    'POST /api/drive/disconnect': route('disconnect'),
  };
}
