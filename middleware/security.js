// middleware/security.js - Centralized Security Hardening Middleware for NuraXQ
const crypto = require('crypto');

const IS_PRODUCTION = process.env.NODE_ENV === 'production';

/* ======================================================================
   1. BLOCK SENSITIVE FILES, DOTFILES, GIT, AND BACKEND SOURCE CODE
====================================================================== */
const BLOCKED_EXACT_PATHS = new Set([
  '/server.js',
  '/server-notify.js',
  '/db.js',
  '/fivesim.js',
  '/webpushr-service.js',
  '/package.json',
  '/package-lock.json',
  '/render.yaml',
  '/verify_system.js',
  '/test_admin_integration.js',
  '/test-admin.js',
  '/test-all-countries.js',
  '/test-backend-health.js',
  '/test-e2e-audit.js',
  '/test-purchase.js',
  '/test-verification.js',
  '/test-wallet.js',
  '/complete_summary_for_you.txt',
  '/code_reference_guide.md',
  '/detailed_changelog.md',
  '/project_completion_summary.md',
  '/readme.md',
  '/start_here.md',
  '/testing_guide.md',
]);

const BLOCKED_PREFIXES = [
  '/.git',
  '/.vscode',
  '/.github',
  '/routes',
  '/middleware',
  '/scripts',
  '/tests',
  '/scratch',
  '/dotenv-project',
  '/functions',
  '/node_modules',
  '/docs',
  '/primes',
];

const BLOCKED_EXTENSIONS_REGEX = /\.(env|bak|backup|old|orig|save|swp|swo|sql|sqlite|db|log|map|pem|key|crt|p12|pfx|lnk|url|yml|yaml|toml|ini|conf|md|sh|bat|ps1)$/i;

function blockSensitivePaths(req, res, next) {
  let rawPath = req.path || '/';
  let decodedPath = rawPath;
  try {
    decodedPath = decodeURIComponent(rawPath);
  } catch (_) {
    // Malformed percent-encoding — reject immediately
    res.setHeader('Cache-Control', 'no-store');
    return res.status(400).json({ success: false, error: 'Bad request path.' });
  }

  // Normalize slashes and lowercase for comparison
  const normalized = decodedPath.replace(/\\/g, '/').replace(/\/+/g, '/');
  const lower = normalized.toLowerCase();

  // Block path traversal attempts
  if (lower.includes('..') || lower.includes('\0')) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(404).end();
  }

  // Block ANY dotfile or hidden directory segment (e.g. /.env, /.git/config, /foo/.env)
  const segments = lower.split('/').filter(Boolean);
  if (segments.some(seg => seg.startsWith('.'))) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(404).end();
  }

  // Block exact sensitive files
  if (BLOCKED_EXACT_PATHS.has(lower)) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(404).end();
  }

  // Block backend & internal directories
  for (const prefix of BLOCKED_PREFIXES) {
    if (lower === prefix || lower.startsWith(prefix + '/')) {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(404).end();
    }
  }

  // Block sensitive file extensions (backups, logs, maps, env, keys, etc.)
  if (BLOCKED_EXTENSIONS_REGEX.test(lower)) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(404).end();
  }

  return next();
}

/* ======================================================================
   2. HTTPS ENFORCEMENT & SECURITY RESPONSE HEADERS
====================================================================== */
const CSP_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://js.paystack.co https://cdn.webpushr.com https://unpkg.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://unpkg.com",
  "font-src 'self' data: https://fonts.gstatic.com https://unpkg.com",
  "img-src 'self' data: blob: https:",
  "connect-src 'self' https://api.nuraxq.com https://www.nuraxq.com https://nuraxq.com https://nurasms-api.onrender.com https://api.paystack.co https://js.paystack.co https://checkout.paystack.com https://cdn.webpushr.com https://api.webpushr.com",
  "frame-src 'self' https://checkout.paystack.com https://js.paystack.co",
  "frame-ancestors 'none'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self' https://checkout.paystack.com",
  "upgrade-insecure-requests"
].join('; ');

function enforceHttpsAndHeaders(req, res, next) {
  // Redirect plain HTTP to HTTPS in production (skip health check endpoints)
  if (IS_PRODUCTION && req.path !== '/healthz' && req.path !== '/api/health') {
    const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
    if (forwardedProto === 'http' && req.headers.host) {
      return res.redirect(301, `https://${req.headers.host}${req.originalUrl}`);
    }
  }

  // Core security headers
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), interest-cohort=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  res.setHeader('Content-Security-Policy', CSP_POLICY);

  // Prevent caching of authenticated / API responses
  if (req.path.startsWith('/api/')) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
  }

  return next();
}

/* ======================================================================
   3. HARDENED CORS CONFIGURATION
====================================================================== */
const DEFAULT_ALLOWED_ORIGINS = [
  'https://www.nuraxq.com',
  'https://nuraxq.com',
  'https://api.nuraxq.com',
  'https://nurasms.com',
  'https://www.nurasms.com',
  'https://nuraxq-frontend.onrender.com',
  'https://nurasms-api.onrender.com',
];

function buildAllowedOrigins() {
  const envOrigins = String(process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  return new Set([...DEFAULT_ALLOWED_ORIGINS, ...envOrigins]);
}

const ALLOWED_ORIGINS = buildAllowedOrigins();

function isOriginAllowed(origin) {
  if (!origin) return true; // Same-origin, curl, mobile apps, health checks
  if (ALLOWED_ORIGINS.has(origin)) return true;
  if (!IS_PRODUCTION && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) {
    return true;
  }
  return false;
}

const corsOptions = {
  origin(origin, callback) {
    if (isOriginAllowed(origin)) {
      return callback(null, true);
    }
    return callback(null, false);
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Idempotency-Key', 'X-Admin-Setup-Key', 'X-Requested-With'],
  maxAge: 86400,
};

/* ======================================================================
   4. IN-MEMORY SLIDING-WINDOW RATE LIMITER
====================================================================== */
function createRateLimiter({ windowMs, max, message, keyPrefix = 'rl' }) {
  const store = new Map();

  // Periodic cleanup to prevent memory growth
  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of store.entries()) {
      if (entry.resetAt <= now) {
        store.delete(key);
      }
    }
  }, Math.min(windowMs, 60000));
  if (cleanupTimer.unref) cleanupTimer.unref();

  return function rateLimitMiddleware(req, res, next) {
    if (process.env.NODE_ENV === 'test' && process.env.DISABLE_RATE_LIMIT === 'true') {
      return next();
    }

    const forwarded = req.headers['x-forwarded-for'];
    const ip = (Array.isArray(forwarded) ? forwarded[0] : String(forwarded || '')).split(',')[0].trim()
      || req.ip
      || req.socket?.remoteAddress
      || 'unknown';

    const key = `${keyPrefix}:${ip}`;
    const now = Date.now();
    let entry = store.get(key);

    if (!entry || entry.resetAt <= now) {
      entry = { count: 1, resetAt: now + windowMs };
      store.set(key, entry);
    } else {
      entry.count += 1;
    }

    const remaining = Math.max(0, max - entry.count);
    res.setHeader('X-RateLimit-Limit', String(max));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    res.setHeader('X-RateLimit-Reset', String(Math.ceil(entry.resetAt / 1000)));

    if (entry.count > max) {
      const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      return res.status(429).json({
        success: false,
        error: message || 'Too many requests. Please try again later.',
        retryAfterSeconds: retryAfterSec,
      });
    }

    return next();
  };
}

const authRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 15,
  keyPrefix: 'auth',
  message: 'Too many authentication attempts. Please wait 15 minutes and try again.',
});

const signupRateLimiter = createRateLimiter({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 15,
  keyPrefix: 'signup',
  message: 'Too many registration attempts from this IP. Please try again later.',
});

const walletRateLimiter = createRateLimiter({
  windowMs: 60 * 1000, // 1 minute
  max: 30,
  keyPrefix: 'wallet',
  message: 'Too many wallet/purchase requests. Please slow down and try again.',
});

const apiRateLimiter = createRateLimiter({
  windowMs: 60 * 1000, // 1 minute
  max: 180,
  keyPrefix: 'api',
  message: 'API rate limit exceeded. Please slow down.',
});

/* ======================================================================
   5. PROTOTYPE POLLUTION & REQUEST SANITIZATION
====================================================================== */
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function stripDangerousKeys(obj, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 8) return obj;
  if (Array.isArray(obj)) {
    for (let i = 0; i < obj.length; i++) {
      stripDangerousKeys(obj[i], depth + 1);
    }
    return obj;
  }
  for (const key of Object.keys(obj)) {
    if (DANGEROUS_KEYS.has(key)) {
      delete obj[key];
    } else if (typeof obj[key] === 'object' && obj[key] !== null) {
      stripDangerousKeys(obj[key], depth + 1);
    }
  }
  return obj;
}

function sanitizeRequest(req, res, next) {
  if (req.body && typeof req.body === 'object') {
    stripDangerousKeys(req.body);
  }
  if (req.query && typeof req.query === 'object') {
    stripDangerousKeys(req.query);
  }
  return next();
}

/* ======================================================================
   6. SECURE TIMING-SAFE STRING COMPARISON
====================================================================== */
function timingSafeEqualString(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/* ======================================================================
   7. SECURE COOKIE HELPER
====================================================================== */
function setAuthCookie(res, token) {
  if (!token) return;
  const parts = [
    `nuraxq_session=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${7 * 24 * 60 * 60}`,
  ];
  if (IS_PRODUCTION) {
    parts.push('Secure');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearAuthCookie(res) {
  const parts = [
    'nuraxq_session=',
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (IS_PRODUCTION) {
    parts.push('Secure');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

/* ======================================================================
   8. SECURE ERROR HANDLER (NEVER LEAK STACK TRACES)
====================================================================== */
function secureErrorHandler(err, req, res, next) {
  if (res.headersSent) return next(err);

  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({
      success: false,
      error: 'Malformed JSON in request body.',
    });
  }

  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({
      success: false,
      error: 'Request payload is too large.',
    });
  }

  console.error('[Security Error Handler]', err?.message || err);
  return res.status(500).json({
    success: false,
    error: 'An internal server error occurred.',
  });
}

module.exports = {
  blockSensitivePaths,
  enforceHttpsAndHeaders,
  corsOptions,
  isOriginAllowed,
  createRateLimiter,
  authRateLimiter,
  signupRateLimiter,
  walletRateLimiter,
  apiRateLimiter,
  sanitizeRequest,
  timingSafeEqualString,
  setAuthCookie,
  clearAuthCookie,
  secureErrorHandler,
  CSP_POLICY,
};
