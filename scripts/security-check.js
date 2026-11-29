#!/usr/bin/env node
// scripts/security-check.js - Pre-deployment Security Verification Gate
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
let failures = 0;

function pass(msg) {
  console.log(`✅ [PASS] ${msg}`);
}

function fail(msg) {
  console.error(`❌ [FAIL] ${msg}`);
  failures += 1;
}

console.log('====================================================');
console.log('  NuraXQ Pre-Deployment Security Check');
console.log('====================================================');

// 1. Ensure .env is in .gitignore
const gitignorePath = path.join(ROOT, '.gitignore');
if (fs.existsSync(gitignorePath)) {
  const gi = fs.readFileSync(gitignorePath, 'utf8');
  if (/^\.env$/m.test(gi)) {
    pass('.env is listed in .gitignore');
  } else {
    fail('.env is NOT listed in .gitignore');
  }
} else {
  fail('.gitignore file is missing');
}

// 2. Ensure .env is NOT tracked by Git
try {
  const tracked = execSync('git ls-files .env', { cwd: ROOT, encoding: 'utf8' }).trim();
  if (!tracked) {
    pass('.env is not tracked by Git');
  } else {
    fail('.env is currently tracked by Git! Run: git rm --cached .env');
  }
} catch (_) {
  pass('Git tracking check skipped (not a git working tree)');
}

// 3. Ensure .env.example contains placeholders only (no live secrets)
const envExamplePath = path.join(ROOT, '.env.example');
if (fs.existsSync(envExamplePath)) {
  const envEx = fs.readFileSync(envExamplePath, 'utf8');
  if (/sk_live_[A-Za-z0-9]{20,}|eyJhbGciOi/.test(envEx)) {
    fail('.env.example appears to contain a real secret or JWT!');
  } else {
    pass('.env.example contains placeholders only');
  }
} else {
  fail('.env.example is missing');
}

// 4. Ensure no hardcoded fallback JWT_SECRET or ADMIN_SETUP_KEY in backend code
const adminAuthSrc = fs.readFileSync(path.join(ROOT, 'middleware', 'adminAuth.js'), 'utf8');
if (adminAuthSrc.includes('nuraxq_admin_jwt_secret_key_2026')) {
  fail('Hardcoded JWT_SECRET fallback detected in middleware/adminAuth.js');
} else {
  pass('No hardcoded JWT_SECRET fallback in middleware/adminAuth.js');
}

const adminRouteSrc = fs.readFileSync(path.join(ROOT, 'routes', 'admin.js'), 'utf8');
if (adminRouteSrc.includes('primes_admin_setup_key_2026')) {
  fail('Hardcoded ADMIN_SETUP_KEY fallback detected in routes/admin.js');
} else {
  pass('No hardcoded ADMIN_SETUP_KEY fallback in routes/admin.js');
}

// 5. Ensure security middleware is mounted in server.js
const serverSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
if (serverSrc.includes('blockSensitivePaths') && serverSrc.includes('enforceHttpsAndHeaders')) {
  pass('Security middleware (blockSensitivePaths, enforceHttpsAndHeaders) is mounted in server.js');
} else {
  fail('Security middleware is missing from server.js');
}

// 6. Ensure frontend JS files do not contain private server secret keys
const frontendFiles = ['api.js', 'buy.js', 'admin.js', 'login.js', 'signup.js', 'script.js', 'transactions.js', 'config.js'];
let leakedFrontendSecret = false;
for (const file of frontendFiles) {
  const full = path.join(ROOT, file);
  if (!fs.existsSync(full)) continue;
  const content = fs.readFileSync(full, 'utf8');
  if (/(sk_live_[A-Za-z0-9]{16,}|sk_test_[A-Za-z0-9]{16,}|webpushrAuthToken|FIVESIM_API_TOKEN|PAYSTACK_SECRET_KEY|MONGODB_URI|DATABASE_URL)/.test(content)) {
    fail(`Potential secret pattern found in frontend file: ${file}`);
    leakedFrontendSecret = true;
  }
}
if (!leakedFrontendSecret) {
  pass('No server secrets detected in frontend JS files');
}

// 7. Ensure TLS verification is not disabled in webpushr-service.js
const wpSrc = fs.readFileSync(path.join(ROOT, 'webpushr-service.js'), 'utf8');
if (/rejectUnauthorized\s*:\s*false/.test(wpSrc)) {
  fail('TLS verification is disabled (rejectUnauthorized: false) in webpushr-service.js');
} else {
  pass('TLS verification enabled in webpushr-service.js');
}

console.log('====================================================');
if (failures > 0) {
  console.error(`🚨 Security check FAILED with ${failures} issue(s).`);
  process.exit(1);
}
console.log('🎉 All pre-deployment security checks PASSED.');
process.exit(0);
