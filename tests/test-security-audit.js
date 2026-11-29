// tests/test-security-audit.js
// Automated verification of NuraXQ security controls against the real Express app
const jwt = require('jsonwebtoken');
const app = require('../server');
const db = require('../db');

const TEST_PORT = 3499;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;

async function req(path, opts = {}) {
  const res = await fetch(`${BASE_URL}${path}`, {
    method: opts.method || 'GET',
    headers: {
      ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
      ...(opts.headers || {}),
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    redirect: 'manual',
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_) {}
  return { status: res.status, headers: res.headers, text, json };
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
  console.log(`✅ ${msg}`);
}

async function run() {
  const server = await new Promise(resolve => {
    const s = app.listen(TEST_PORT, '127.0.0.1', () => resolve(s));
  });

  try {
    console.log('====================================================');
    console.log('🛡️  RUNNING NURAXQ SECURITY VERIFICATION SUITE');
    console.log('====================================================\n');

    // 1. Sensitive paths & dotfiles MUST be blocked (404 / 400)
    const blockedPaths = [
      '/.env',
      '/.env.example',
      '/.git/config',
      '/.git/HEAD',
      '/.git/logs/HEAD',
      '/%2eenv',
      '/%2egit/config',
      '/server.js',
      '/server-notify.js',
      '/db.js',
      '/fivesim.js',
      '/webpushr-service.js',
      '/routes/admin.js',
      '/routes/wallet.js',
      '/middleware/adminAuth.js',
      '/package.json',
      '/package-lock.json',
      '/render.yaml',
      '/scripts/create-admin.js',
      '/test-wallet.js',
      '/README.md',
    ];

    for (const p of blockedPaths) {
      const r = await req(p);
      assert(r.status === 404 || r.status === 400, `Blocked sensitive path ${p} -> HTTP ${r.status}`);
    }

    // 2. Legitimate public pages and health endpoints MUST still work
    const health = await req('/api/health');
    assert(health.status === 200 && health.json?.status === 'ok', 'GET /api/health returns 200 OK');

    const healthz = await req('/healthz');
    assert(healthz.status === 200 && healthz.json?.status === 'healthy', 'GET /healthz returns 200 healthy');

    const configJs = await req('/config.js');
    assert(configJs.status === 200 && configJs.text.includes('API_BASE_URL'), 'GET /config.js returns public config');

    const buyHtml = await req('/buy.html');
    assert(buyHtml.status === 200 && buyHtml.text.includes('<!DOCTYPE html'), 'GET /buy.html serves frontend page');

    // 3. Security headers verification
    assert(Boolean(buyHtml.headers.get('strict-transport-security')), 'HSTS header present');
    assert(Boolean(buyHtml.headers.get('content-security-policy')), 'CSP header present');
    assert(buyHtml.headers.get('x-content-type-options') === 'nosniff', 'X-Content-Type-Options: nosniff present');
    assert(buyHtml.headers.get('x-frame-options') === 'DENY', 'X-Frame-Options: DENY present');
    assert(Boolean(buyHtml.headers.get('referrer-policy')), 'Referrer-Policy header present');
    assert(Boolean(buyHtml.headers.get('permissions-policy')), 'Permissions-Policy header present');
    assert(!buyHtml.headers.get('x-powered-by'), 'X-Powered-By header removed');

    // 4. Hardcoded JWT secret forgery MUST be rejected
    const forgedAdminToken = jwt.sign({ id: '1', role: 'superadmin', isAdmin: true }, 'nuraxq_admin_jwt_secret_key_2026');
    const forgedRes = await req('/api/admin/dashboard/stats', {
      headers: { Authorization: `Bearer ${forgedAdminToken}` },
    });
    assert(forgedRes.status === 401, `Forged JWT using old hardcoded secret rejected -> HTTP ${forgedRes.status}`);

    // 5. Hardcoded ADMIN_SETUP_KEY MUST be rejected
    const setupRes = await req('/api/admin/auth/register', {
      method: 'POST',
      headers: { 'x-admin-setup-key': 'primes_admin_setup_key_2026' },
      body: { email: 'hacker@evil.com', password: 'Password123!' },
    });
    assert(setupRes.status === 403, `Admin registration with old hardcoded setup key rejected -> HTTP ${setupRes.status}`);

    // 6. Unauthenticated 5sim provider balance endpoint (/api/profile) MUST be rejected
    const profRes = await req('/api/profile');
    assert(profRes.status === 401, `Unauthenticated GET /api/profile rejected -> HTTP ${profRes.status}`);

    // 7. Weak password rejected on signup; valid signup sets HttpOnly SameSite cookie
    const weakSignup = await req('/api/signup', {
      method: 'POST',
      body: { firstName: 'Weak', lastName: 'User', username: 'weakuser1', email: 'weak1@example.com', password: '123' },
    });
    assert(weakSignup.status === 400, `Weak password (< 8 chars) rejected on signup -> HTTP ${weakSignup.status}`);

    const ts = Date.now().toString(36);
    const userARes = await req('/api/signup', {
      method: 'POST',
      body: { firstName: 'Alice', lastName: 'Sec', username: `alice_${ts}`, email: `alice_${ts}@example.com`, password: 'StrongPassword123!' },
    });
    assert(userARes.status === 201 && Boolean(userARes.json?.token), 'Valid signup succeeded (User A)');
    const setCookie = userARes.headers.get('set-cookie') || '';
    assert(setCookie.includes('HttpOnly') && setCookie.includes('SameSite=Lax'), 'Signup sets HttpOnly & SameSite=Lax cookie');

    const userBRes = await req('/api/signup', {
      method: 'POST',
      body: { firstName: 'Bob', lastName: 'Sec', username: `bob_${ts}`, email: `bob_${ts}@example.com`, password: 'StrongPassword123!' },
    });
    assert(userBRes.status === 201 && Boolean(userBRes.json?.token), 'Valid signup succeeded (User B)');

    // 8. IDOR check: User B must NOT be able to access or cancel User A's order
    const userAId = userARes.json.user.id;
    db.inMemory.orders.push({
      order_id: '999001',
      reference: 'TX-5SIM-TEST-999001',
      user_id: userAId,
      user_email: `alice_${ts}@example.com`,
      phone: '+15551234567',
      country: 'usa',
      service: 'whatsapp',
      operator: 'any',
      status: 'RECEIVED',
      created_at: new Date().toISOString(),
    });

    const idorGet = await req('/api/order/999001', {
      headers: { Authorization: `Bearer ${userBRes.json.token}` },
    });
    assert(idorGet.status === 403, `IDOR blocked: User B GET /api/order/999001 -> HTTP ${idorGet.status}`);

    const idorCancel = await req('/api/order/999001/cancel', {
      method: 'POST',
      headers: { Authorization: `Bearer ${userBRes.json.token}` },
    });
    assert(idorCancel.status === 403, `IDOR blocked: User B POST /api/order/999001/cancel -> HTTP ${idorCancel.status}`);

    const idorFinish = await req('/api/order/999001/finish', {
      method: 'POST',
      headers: { Authorization: `Bearer ${userBRes.json.token}` },
    });
    assert(idorFinish.status === 403, `IDOR blocked: User B POST /api/order/999001/finish -> HTTP ${idorFinish.status}`);

    const idorBan = await req('/api/order/999001/ban', {
      method: 'POST',
      headers: { Authorization: `Bearer ${userBRes.json.token}` },
    });
    assert(idorBan.status === 403, `IDOR blocked: User B POST /api/order/999001/ban -> HTTP ${idorBan.status}`);

    // 9. Prototype pollution sanitization
    await req('/api/login', {
      method: 'POST',
      body: JSON.parse('{"identifier":"nobody@example.com","password":"wrong","__proto__":{"polluted":true}}'),
    });
    assert(({}).polluted === undefined, 'Prototype pollution payload neutralized');

    // 10. Brute-force rate limiting on /api/login
    let hit429 = false;
    for (let i = 0; i < 18; i++) {
      const r = await req('/api/login', {
        method: 'POST',
        body: { identifier: 'bruteforce@example.com', password: 'wrongpassword' },
      });
      if (r.status === 429) {
        hit429 = true;
        break;
      }
    }
    assert(hit429, 'Brute-force rate limiting on POST /api/login triggers HTTP 429');

    console.log('\n====================================================');
    console.log('🎉 ALL SECURITY VERIFICATION TESTS PASSED!');
    console.log('====================================================');
  } finally {
    server.close();
  }
}

run().catch(err => {
  console.error('❌ SECURITY TEST FAILED:', err.message);
  process.exit(1);
});
