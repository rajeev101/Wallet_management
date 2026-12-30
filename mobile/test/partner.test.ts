import test from 'node:test';
import assert from 'node:assert/strict';
import { enrollmentFromScan, PartnerSession } from '../partner/session';
import { HttpClient } from '../src/services/http';

test('activation accepts only an enrollment QR with an email and complete grant', () => {
  const email = 'partner@example.test';
  const grant = 'a'.repeat(64);
  assert.deepEqual(enrollmentFromScan(`MAPA-ENROLL:1:${email}:${grant}`), { email, grant });
  for (const code of [`MAPA-DP:1:${email}:${grant}`, `MAPA-ENROLL:1:${email}:${grant.slice(1)}`, grant]) {
    assert.throws(() => enrollmentFromScan(code), /private partner activation QR/);
  }
});

test('server expiry triggers one shared renewal, but an uncertain payment is never reposted', async () => {
  let saved: string | null = null;
  let rotations = 0;
  let payments = 0;
  const http = new HttpClient('https://example.invalid/dp', async (url, options) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/login')) return Response.json({ token: 'old', refreshToken: 'first' });
    if (path.endsWith('/refresh')) {
      rotations++;
      return Response.json({ token: 'new', refreshToken: 'second' });
    }
    if (path.endsWith('/vendor-payment')) {
      payments++;
      throw new Error('offline');
    }
    return new Headers(options?.headers).get('authorization') === 'Bearer old'
      ? Response.json({ code: 'DP_ACCESS_EXPIRED' }, { status: 401 })
      : Response.json({ success: true });
  });
  const session = new PartnerSession(http, async () => ({
    id: 'installation', credential: 'local-test', name: 'device', platform: 'android', osVersion: '14', appVersion: '1',
  }), { read: async () => saved, write: async value => { saved = value; } });
  await session.login('partner@example.invalid', 'example');
  await Promise.all([session.request('/me'), session.request('/wallet')]);
  assert.equal(rotations, 1);
  assert.equal(saved, 'second');
  await assert.rejects(session.request('/vendor-payment', 'POST', {}), /Unable to reach/);
  assert.equal(payments, 1);
  assert.equal(saved, 'second');
});

test('partner login binds the installation, rotates once for concurrent reads and clears storage on offline logout', async () => {
  let saved: string | null = null;
  let rotations = 0;
  const requests: string[] = [];
  const device = { id: 'installation', credential: 'local-test', name: 'device', platform: 'android' as const, osVersion: '14', appVersion: '1' };
  const http = new HttpClient('https://example.invalid/dp', async (url, options) => {
    const path = new URL(String(url)).pathname;
    requests.push(path);
    if (path === '/dp/auth/session') throw new Error('offline');
    if (path.startsWith('/dp/auth/')) {
      const body = JSON.parse(String(options?.body));
      assert.deepEqual(body.device, device);
      assert.equal(body.clientType, 'mobile');
      assert.equal(new Headers(options?.headers).has('authorization'), false);
      if (path === '/dp/auth/activate') return Response.json({ success: true });
      if (path === '/dp/auth/refresh') {
        rotations++;
        assert.equal(body.refreshToken, 'first');
        return Response.json({ token: 'renewed', refreshToken: 'second' });
      }
      return Response.json({ token: 'login', refreshToken: 'first' });
    }
    assert.equal(new Headers(options?.headers).get('authorization'), 'Bearer renewed');
    return Response.json({ success: true });
  });
  const session = () => new PartnerSession(http, async () => device, {
    read: async () => saved, write: async value => { saved = value; },
  });
  await session().login('partner@example.invalid', 'example', 'invite');
  assert.equal(saved, 'first');
  const resumed = session();
  await Promise.all([resumed.request('/wallet'), resumed.request('/me')]);
  assert.equal(rotations, 1);
  assert.equal(saved, 'second');
  assert.deepEqual(requests.slice(0, 3), ['/dp/auth/activate', '/dp/auth/login', '/dp/auth/refresh']);
  await assert.rejects(resumed.logout(), /Unable to reach/);
  assert.equal(saved, null);
  assert.equal(http.token, null);
});
