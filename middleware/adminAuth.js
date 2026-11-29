// middleware/adminAuth.js - Server-side authentication & admin authorization middleware
const jwt = require('jsonwebtoken');
const crypto = require('crypto');

const IS_PRODUCTION = process.env.NODE_ENV === 'production';

// Never fall back to a static hardcoded secret string.
// In production, JWT_SECRET MUST be configured via server environment variables.
// In local development/testing, generate a random ephemeral per-process secret if unset.
let resolvedJwtSecret = process.env.JWT_SECRET || process.env.primes_secret_key_123 || '';
if (!resolvedJwtSecret) {
  if (IS_PRODUCTION) {
    console.error('🚨 [SECURITY CRITICAL] JWT_SECRET is not configured in production environment!');
  } else {
    resolvedJwtSecret = crypto.randomBytes(32).toString('hex');
    console.warn('⚠️ [Security] JWT_SECRET not set — using an ephemeral random secret for this local process.');
  }
}

const JWT_SECRET = resolvedJwtSecret;

function extractToken(req) {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return bearer;
  }

  // Fallback to HttpOnly session cookie if present
  const cookieHeader = req.headers.cookie;
  if (cookieHeader) {
    const match = cookieHeader.match(/(?:^|;\s*)nuraxq_session=([^;]+)/);
    if (match && match[1]) {
      try {
        return decodeURIComponent(match[1].trim());
      } catch (_) {
        return match[1].trim();
      }
    }
  }
  return null;
}

function verifyTokenOrFail(req, res) {
  if (!JWT_SECRET) {
    res.status(503).json({
      success: false,
      error: 'Authentication service is not configured.'
    });
    return null;
  }

  const token = extractToken(req);
  if (!token) {
    res.status(401).json({
      success: false,
      error: 'Unauthorized: Authentication token is required.'
    });
    return null;
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
    if (!decoded || (!decoded.id && !decoded._id)) {
      res.status(401).json({
        success: false,
        error: 'Invalid or malformed authentication token.'
      });
      return null;
    }
    return decoded;
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      res.status(401).json({
        success: false,
        error: 'Session expired. Please log in again.'
      });
      return null;
    }
    res.status(401).json({
      success: false,
      error: 'Invalid or malformed authentication token.'
    });
    return null;
  }
}

function adminAuth(req, res, next) {
  const decoded = verifyTokenOrFail(req, res);
  if (!decoded) return;

  // Check if role is admin or superadmin
  const role = String(decoded.role || '').toLowerCase();
  const isAdmin = role === 'admin' || role === 'superadmin' || decoded.is_admin === true || decoded.isAdmin === true;

  if (!isAdmin) {
    return res.status(403).json({
      success: false,
      error: 'Forbidden: Administrator privileges required.'
    });
  }

  req.admin = decoded;
  next();
}

function authenticate(req, res, next) {
  const decoded = verifyTokenOrFail(req, res);
  if (!decoded) return;

  req.user = decoded;
  next();
}

module.exports = {
  adminAuth,
  authenticate,
  JWT_SECRET
};
