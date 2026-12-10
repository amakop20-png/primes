// server.js - NuraXQ / Primes Main Backend Server Entry
const express = require('express');
const cors = require('cors');
const path = require('path');
try { require('dotenv').config(); } catch (_) {}

const {
  blockSensitivePaths,
  enforceHttpsAndHeaders,
  corsOptions,
  authRateLimiter,
  signupRateLimiter,
  walletRateLimiter,
  apiRateLimiter,
  sanitizeRequest,
  secureErrorHandler,
} = require('./middleware/security');
const { adminAuth } = require('./middleware/adminAuth');

const app = express();
const PORT = process.env.PORT || 3000;

// Trust first proxy (Render / Cloudflare / Nginx) for HTTPS detection & rate limiting
app.set('trust proxy', 1);
app.disable('x-powered-by');

// 1. Block public access to .env, .git, backend files, configs, logs, backups, and source maps
app.use(blockSensitivePaths);

// 2. Enforce HTTPS in production and apply security response headers (HSTS, CSP, XFO, etc.)
app.use(enforceHttpsAndHeaders);

// 3. Hardened CORS, bounded body parsing, and prototype-pollution sanitization
app.use(cors(corsOptions));
app.use(express.json({ limit: '100kb' }));
app.use(express.urlencoded({ extended: true, limit: '100kb' }));
app.use(sanitizeRequest);

// 4. General API rate limiting & targeted brute-force / wallet protection
app.use('/api', apiRateLimiter);
app.use(['/api/login', '/api/auth/login', '/api/admin/auth/login', '/api/admin/auth/register', '/api/forgot-password', '/api/auth/forgot-password', '/api/reset-password', '/api/auth/reset-password', '/api/verify-reset-code', '/api/auth/verify-reset-code', '/api/resend-reset-code', '/api/auth/resend-reset-code'], authRateLimiter);
app.use(['/api/signup', '/api/register', '/api/auth/signup', '/api/auth/register'], signupRateLimiter);
app.use(['/api/buy/activation', '/api/wallet/recharge', '/api/recharge', '/api/verify-payment'], walletRateLimiter);

// Dynamic public frontend configuration endpoint (Exposes only non-sensitive config)
app.get('/config.js', (req, res) => {
  res.type('application/javascript');
  const apiUrl = process.env.API_BASE_URL || process.env.API_URL || 'https://api.nuraxq.com/api';

  res.send(`window.ENV = Object.assign(window.ENV || {}, ${JSON.stringify({
    API_BASE_URL: apiUrl,
    API_URL: apiUrl
  })});`);
});


// Explicit API Health check endpoint
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', uptime: process.uptime() });
});

// Root Health check endpoint
app.get('/healthz', (req, res) => {
  res.json({ status: 'healthy' });
});

// Serve registration page at /register and /register.html (preserves ?ref= query parameters)
app.get(['/register', '/register.html'], (req, res) => {
  res.sendFile(path.join(__dirname, 'signup.html'));
});

// Serve frontend static assets from root folder (dotfiles & sensitive paths already blocked above)
app.use(express.static(__dirname, {
  dotfiles: 'deny',
  etag: true,
  lastModified: true,
}));

// Health check fallback
app.get('/', (req, res) => {
  res.json({ message: 'Server is working' });
});

// Import Routers
const adminRoutes = require('./routes/admin');
const authRoutes = require('./routes/auth');
const notificationRoutes = require('./routes/notifications');
const referralRoutes = require('./routes/referrals');
const walletRoutes = require('./routes/wallet');

// Mount Customer Notifications Router at /api/notifications & /api/user/notifications
app.use('/api/notifications', notificationRoutes);
app.use('/api/user/notifications', notificationRoutes);

// ✅ Mount Official Referral Routes at /api/referrals, /api/referral, /api/user/referral
app.use('/api/referrals', referralRoutes);
app.use('/api/referral', referralRoutes);
app.use('/api/user/referral', referralRoutes);

// ✅ Mount Dedicated Wallet & Transactions Router at /api & /api/wallet
app.use('/api', walletRoutes);
app.use('/api/wallet', walletRoutes);

// ✅ Mount Official Admin Router at /api/admin
// This exposes:
// - POST /api/admin/auth/login
// - GET  /api/admin/auth/me
// - POST /api/admin/auth/logout
// - POST /api/admin/auth/register
// - GET  /api/admin/dashboard/stats
// - GET  /api/admin/users
// - etc.
app.use('/api/admin', adminRoutes);

// Mount Customer Auth Routers
app.use('/api/auth', authRoutes);

// Aliases for frontend direct calls
app.post('/api/login', (req, res) => {
  req.url = '/login';
  authRoutes(req, res);
});

app.post('/api/signup', (req, res) => {
  req.url = '/signup';
  authRoutes(req, res);
});

app.post('/api/register', (req, res) => {
  req.url = '/signup';
  authRoutes(req, res);
});

app.get('/api/me', (req, res) => {
  req.url = '/me';
  authRoutes(req, res);
});

app.post('/api/forgot-password', (req, res) => {
  req.url = '/forgot-password';
  authRoutes(req, res);
});

app.post('/api/reset-password', (req, res) => {
  req.url = '/reset-password';
  authRoutes(req, res);
});

app.post('/api/verify-reset-code', (req, res) => {
  req.url = '/verify-reset-code';
  authRoutes(req, res);
});

app.post('/api/resend-reset-code', (req, res) => {
  req.url = '/resend-reset-code';
  authRoutes(req, res);
});

// Active announcements public aliases
app.get('/api/announcements/active', (req, res) => {
  req.url = '/announcements/active';
  adminRoutes(req, res);
});
app.get('/api/admin/announcements/active', (req, res) => {
  req.url = '/announcements/active';
  adminRoutes(req, res);
});

// 5sim proxy integration if fivesim.js exists
try {
  const fivesim = require('./fivesim');
  app.get('/api/countries', async (req, res) => {
    try {
      const data = await fivesim.getCountries();
      res.json(data);
    } catch (err) {
      res.status(500).json({ error: 'Failed to fetch countries' });
    }
  });

  app.get('/guest/countries', async (req, res) => {
    try {
      const data = await fivesim.getCountries();
      res.json(data);
    } catch (err) {
      res.status(500).json({ error: 'Failed to fetch countries' });
    }
  });

  app.get('/api/profile', adminAuth, async (req, res) => {
    try {
      const data = await fivesim.getBalance();
      res.json({ profile: data });
    } catch (err) {
      res.status(500).json({ error: 'Failed to fetch profile' });
    }
  });
} catch (_) {}

// Fallback for unmatched API routes
app.all('/api/*', (req, res) => {
  res.status(404).json({
    success: false,
    error: `Endpoint ${req.method} ${req.path} not found.`
  });
});

// Centralized secure error handler (never leaks stack traces or internal errors)
app.use(secureErrorHandler);

const HOST = '0.0.0.0';
if (require.main === module) {
  app.listen(PORT, HOST, () => {
    console.log(`✅ Server running at http://${HOST}:${PORT}`);
    console.log(`✅ Admin routes mounted at /api/admin`);
  });
}

module.exports = app;
