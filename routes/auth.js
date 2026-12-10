// routes/auth.js - Customer authentication router
const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { JWT_SECRET, authenticate } = require('../middleware/adminAuth');
const { setAuthCookie, clearAuthCookie } = require('../middleware/security');
const db = require('../db');

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const USERNAME_REGEX = /^[a-zA-Z0-9._-]{3,40}$/;

// POST /api/auth/signup, /api/auth/register, /api/signup, or /api/register
router.post(['/signup', '/register'], async (req, res) => {
  const rawBody = req.body || {};
  const username = String(rawBody.username || '').trim();
  const email = String(rawBody.email || '').trim().toLowerCase();
  const password = String(rawBody.password || '');
  const firstName = String(rawBody.firstName || '').trim().slice(0, 80);
  const lastName = String(rawBody.lastName || '').trim().slice(0, 80);
  const userPhone = rawBody.phoneNumber || rawBody.phone ? String(rawBody.phoneNumber || rawBody.phone).trim().slice(0, 30) : null;
  const inputRefCode = String(rawBody.referral_code || rawBody.referralCode || rawBody.ref || '').trim().slice(0, 40);

  if (!username || !email || !password || !firstName || !lastName) {
    return res.status(400).json({
      success: false,
      message: 'All fields are required'
    });
  }

  if (!EMAIL_REGEX.test(email) || email.length > 254) {
    return res.status(400).json({
      success: false,
      message: 'Please provide a valid email address'
    });
  }

  if (!USERNAME_REGEX.test(username)) {
    return res.status(400).json({
      success: false,
      message: 'Username must be 3-40 characters and contain only letters, numbers, dots, underscores, or hyphens'
    });
  }

  if (password.length < 8 || password.length > 128) {
    return res.status(400).json({
      success: false,
      message: 'Password must be between 8 and 128 characters long'
    });
  }

  if (!JWT_SECRET) {
    return res.status(503).json({
      success: false,
      message: 'Authentication service is not configured'
    });
  }

  try {
    const existing = await db.findUserByEmailOrUsername(email);
    if (existing) {
      return res.status(409).json({
        success: false,
        message: 'Email or username already exists'
      });
    }

    const existingUsername = await db.findUserByEmailOrUsername(username);
    if (existingUsername) {
      return res.status(409).json({
        success: false,
        message: 'Username is already taken'
      });
    }

    // Validate referral code if provided
    let referrer = null;
    let referredBy = null;
    if (inputRefCode) {
      referrer = await db.findUserByReferralCode(inputRefCode);
      if (!referrer) {
        return res.status(400).json({
          success: false,
          message: 'Invalid referral code entered. Please verify the code or leave the field blank.'
        });
      }

      // Prevent self-referral
      if (
        (referrer.email && referrer.email.toLowerCase() === email.toLowerCase()) ||
        (referrer.username && referrer.username.toLowerCase() === username.toLowerCase()) ||
        (referrer.phone && userPhone && referrer.phone === userPhone)
      ) {
        return res.status(400).json({
          success: false,
          message: 'You cannot use your own referral code.'
        });
      }

      referredBy = referrer.id || referrer._id;
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const newUserRefCode = await db.generateUniqueReferralCode(username);
    const pool = db.getPool();

    let newUser = null;

    if (pool) {
      const result = await pool.query(`
        INSERT INTO users (email, username, first_name, last_name, phone, password_hash, role, balance, referral_code, referred_by, referral_balance)
        VALUES ($1, $2, $3, $4, $5, $6, 'user', 0, $7, $8, 0)
        RETURNING id, email, username, first_name, last_name, phone, role, balance, referral_code, referred_by, referral_balance, created_at
      `, [email.toLowerCase(), username, firstName, lastName, userPhone || null, passwordHash, newUserRefCode, referredBy || null]);

      newUser = result.rows[0];
    } else {
      // In-memory fallback
      const inMemoryId = db.inMemory.users.length + 1;
      newUser = {
        id: inMemoryId,
        _id: String(inMemoryId),
        email: email.toLowerCase(),
        username,
        first_name: firstName,
        last_name: lastName,
        phone: userPhone || null,
        password_hash: passwordHash,
        role: 'user',
        balance: 0,
        referral_code: newUserRefCode,
        referred_by: referredBy || null,
        referral_balance: 0,
        created_at: new Date().toISOString()
      };
      db.inMemory.users.push(newUser);
    }

    // Record the referral relationship if a referrer was found
    // Section 7: Referrer receives ₦200 in their wallet when a new user registers with their code; never trust frontend-supplied reward amounts
    if (referredBy && newUser) {
      const DEFAULT_SIGNUP_REWARD = 200;
      const rawEnvReward = process.env.REFERRAL_SIGNUP_REWARD;
      const parsedEnvReward = rawEnvReward !== undefined && rawEnvReward !== '' ? parseFloat(rawEnvReward) : NaN;
      const signupReward = (!isNaN(parsedEnvReward) && parsedEnvReward >= 0) ? parsedEnvReward : DEFAULT_SIGNUP_REWARD;

      const recordedReferral = await db.recordReferral({
        referrerId: referredBy,
        referredUserId: newUser.id,
        referralCode: referrer.referral_code || referrer.referralCode || inputRefCode,
        rewardAmount: signupReward,
        status: 'completed'
      });

      // Notify the referrer only when the referral record is newly created
      if (recordedReferral && !recordedReferral.duplicate) {
        await db.createNotification({
          userId: String(referrer.id || referrer._id),
          userEmail: referrer.email,
          title: 'New Referral Reward! 🎁',
          message: `${username} registered using your referral code (${referrer.referral_code || inputRefCode}). ₦${signupReward.toLocaleString('en-NG')} has been credited to your Referral Wallet!`,
          type: 'referral'
        });
      }
    }

    const token = jwt.sign({ id: newUser.id, email: newUser.email, role: 'user' }, JWT_SECRET, { expiresIn: '7d' });
    setAuthCookie(res, token);

    const finalRefCode = newUser.referral_code || newUserRefCode;
    const publicBaseUrl = String(process.env.PUBLIC_SITE_URL || 'https://nuraxq.com').replace(/\/+$/, '');
    const safeUser = {
      _id: String(newUser.id),
      id: String(newUser.id),
      username: newUser.username,
      email: newUser.email,
      firstName: newUser.first_name || firstName,
      lastName: newUser.last_name || lastName,
      phoneNumber: newUser.phone || userPhone,
      role: newUser.role || 'user',
      balance: parseFloat(newUser.balance || 0),
      referralCode: finalRefCode,
      referral_code: finalRefCode,
      referralLink: finalRefCode ? `${publicBaseUrl}/register?ref=${encodeURIComponent(finalRefCode)}` : null,
      referralBalance: parseFloat(newUser.referral_balance || 0),
      createdAt: newUser.created_at
    };

    return res.status(201).json({
      success: true,
      message: 'Registration successful',
      userId: newUser.id,
      referralCode: finalRefCode,
      user: safeUser,
      accessToken: token,
      token
    });
  } catch (err) {
    console.error('Customer signup error:', err);
    return res.status(500).json({ success: false, message: 'Server error during registration' });
  }
});

// POST /api/auth/login or /api/login
router.post('/login', async (req, res) => {
  const { identifier, email, username, password } = req.body;
  const loginId = identifier || email || username;

  if (!loginId || !password) {
    return res.status(400).json({
      success: false,
      message: 'Identifier and password are required'
    });
  }

  try {
    const user = await db.findUserByEmailOrUsername(loginId);
    if (!user) {
      return res.status(401).json({
        success: false,
        message: 'Invalid credentials'
      });
    }

    const passwordHash = user.password || user.password_hash;
    const isMatch = await bcrypt.compare(password, passwordHash);

    if (!isMatch) {
      return res.status(401).json({
        success: false,
        message: 'Invalid credentials'
      });
    }

    if (user.is_suspended || user.isSuspended) {
      return res.status(403).json({
        success: false,
        message: 'Your account has been suspended. Please contact support.'
      });
    }

    if (!JWT_SECRET) {
      return res.status(503).json({
        success: false,
        message: 'Authentication service is not configured'
      });
    }

    const userId = String(user.id || user._id);
    const token = jwt.sign({ id: userId, email: user.email, role: user.role || 'user' }, JWT_SECRET, { expiresIn: '7d' });
    setAuthCookie(res, token);

    // Ensure persistent referral code exists for older accounts
    const refCode = await db.ensureUserReferralCode(user.id || user._id, user.username);
    const publicBaseUrl = String(process.env.PUBLIC_SITE_URL || 'https://nuraxq.com').replace(/\/+$/, '');

    const safeUser = {
      _id: userId,
      id: userId,
      username: user.username,
      email: user.email,
      firstName: user.firstName || user.first_name,
      lastName: user.lastName || user.last_name,
      phoneNumber: user.phoneNumber || user.phone,
      role: user.role || 'user',
      balance: parseFloat(user.balance || 0),
      referralCode: refCode,
      referral_code: refCode,
      referralLink: refCode ? `${publicBaseUrl}/register?ref=${encodeURIComponent(refCode)}` : null,
      referralBalance: parseFloat(user.referral_balance || user.referralBalance || 0),
      createdAt: user.createdAt || user.created_at
    };

    return res.status(200).json({
      success: true,
      message: 'Login successful',
      user: safeUser,
      accessToken: token,
      token
    });
  } catch (err) {
    console.error('Customer login error:', err);
    return res.status(500).json({ success: false, message: 'Server error' });
  }
});

// GET /api/auth/me or /api/me
router.get('/me', authenticate, async (req, res) => {
  const userId = req.user.id || req.user._id;
  try {
    const user = await db.findUserById(userId);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const refCode = await db.ensureUserReferralCode(userId, user.username);
    const publicBaseUrl = String(process.env.PUBLIC_SITE_URL || 'https://nuraxq.com').replace(/\/+$/, '');
    const safeUser = {
      _id: String(user.id || user._id),
      id: String(user.id || user._id),
      username: user.username,
      email: user.email,
      firstName: user.first_name || user.firstName,
      lastName: user.last_name || user.lastName,
      phoneNumber: user.phone || user.phoneNumber,
      role: user.role || 'user',
      balance: parseFloat(user.balance || 0),
      referralCode: refCode,
      referral_code: refCode,
      referralLink: refCode ? `${publicBaseUrl}/register?ref=${encodeURIComponent(refCode)}` : null,
      referralBalance: parseFloat(user.referral_balance || 0),
      createdAt: user.created_at
    };

    return res.status(200).json({ success: true, user: safeUser });
  } catch (err) {
    console.error('Customer /me error:', err);
    return res.status(500).json({ success: false, message: 'Server error' });
  }
});

// Resolve canonical NuraXQ public site URL (never allow deprecated NuraSMS domain)
function resolvePublicSiteUrl() {
  const raw = String(process.env.PUBLIC_SITE_URL || process.env.FRONTEND_URL || 'https://nuraxq.com').trim();
  if (!raw || /nurasms\.com/i.test(raw)) {
    return 'https://nuraxq.com';
  }
  return raw.replace(/\/+$/, '');
}

function resolveResendFromEmail() {
  const raw = String(process.env.RESEND_FROM_EMAIL || '').trim();
  if (!raw || /nura\s*sms/i.test(raw)) {
    return 'NuraXQ <no-reply@nuraxq.com>';
  }
  return raw;
}

// ── Password reset helpers (link token + 6-digit email verification code) ──
const crypto = require('crypto');
const RESET_LINK_TTL_MS = 60 * 60 * 1000; // 1 hour (Section 3.4)
const RESET_CODE_TTL_MS = 15 * 60 * 1000; // 15 minutes
const RESET_CODE_HMAC_KEY = JWT_SECRET || crypto.randomBytes(32).toString('hex');

function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

// Codes are stored as a keyed HMAC so a stored code hash can never be replayed as a raw reset token
function hashResetCode(userId, code) {
  return crypto.createHmac('sha256', RESET_CODE_HMAC_KEY).update(`reset-code:${userId}:${code}`).digest('hex');
}

function maskEmailAddress(email) {
  const e = String(email || '');
  if (!e.includes('@')) return 'your email address';
  const [name, domain] = e.split('@');
  return `${name.charAt(0)}***@${domain}`;
}

async function issuePasswordReset(user, fallbackEmail) {
  const userId = user.id || user._id;
  const toEmail = user.email || fallbackEmail;

  const rawToken = crypto.randomBytes(32).toString('hex');
  await db.createPasswordResetToken(userId, toEmail, sha256Hex(rawToken), Date.now() + RESET_LINK_TTL_MS);

  let code = null;
  for (let attempt = 0; attempt < 3 && !code; attempt++) {
    const candidate = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    try {
      await db.createPasswordResetToken(userId, toEmail, hashResetCode(userId, candidate), Date.now() + RESET_CODE_TTL_MS);
      code = candidate;
    } catch (_) { /* extremely rare hash collision with an older code — retry */ }
  }

  const resetLink = `${resolvePublicSiteUrl()}/reset-password.html?token=${encodeURIComponent(rawToken)}`;

  // Send email via Resend if RESEND_API_KEY is configured
  if (process.env.RESEND_API_KEY) {
    try {
      const axios = require('axios');
      const codeText = code ? `Your NuraXQ verification code is: ${code}\n\nThis code expires in 15 minutes.\n\n` : '';
      const codeHtml = code ? `
                <p>Your NuraXQ verification code is:</p>
                <p style="font-size: 30px; font-weight: 700; letter-spacing: 8px; color: #6B21A8; margin: 12px 0 4px;">${code}</p>
                <p style="font-size: 12px; color: #6B7280; margin-top: 0;">This code expires in 15 minutes.</p>` : '';
      await axios.post('https://api.resend.com/emails', {
        from: resolveResendFromEmail(),
        to: [toEmail],
        subject: 'NuraXQ Password Reset',
        text: `NuraXQ Password Reset\n\nWe received a request to reset the password for your NuraXQ account.\n\n${codeText}Reset your password: ${resetLink}\n\nThis link expires in 1 hour. If you did not request this, you can safely ignore this email.`,
        html: `
              <div style="font-family: Arial, sans-serif; max-width: 560px; margin: 0 auto; color: #10141F;">
                <h2 style="color: #6B21A8; margin-bottom: 12px;">NuraXQ Password Reset</h2>
                <p>We received a request to reset the password for your NuraXQ account.</p>${codeHtml}
                <p style="margin: 24px 0;">
                  <a href="${resetLink}" style="display: inline-block; padding: 12px 24px; background-color: #6B21A8; color: #FFFFFF; text-decoration: none; border-radius: 8px; font-weight: 600;">Reset NuraXQ Password</a>
                </p>
                <p style="font-size: 13px; color: #5C6272;">If the button does not work, copy and paste this link into your browser:<br><a href="${resetLink}">${resetLink}</a></p>
                <p style="font-size: 12px; color: #6B7280; margin-top: 20px;">This link expires in 1 hour. If you did not request a password reset for your NuraXQ account, you can safely ignore this email.</p>
              </div>
            `
      }, {
        headers: {
          Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
          'Content-Type': 'application/json'
        },
        timeout: 10000
      });
    } catch (emailErr) {
      console.error('[Forgot Password] Resend email delivery failed:', emailErr.message);
    }
  }
}

// Resolve the user from either a reset link token or an email/username identifier
async function resolveResetUser(rawToken, identifier) {
  if (rawToken) {
    const rec = await db.findValidPasswordResetToken(sha256Hex(rawToken));
    if (!rec) return { error: 'This password reset link is invalid or has expired. Please request a new one.' };
    return { userId: rec.user_id, email: rec.email };
  }
  if (identifier) {
    const user = await db.findUserByEmailOrUsername(identifier);
    if (!user) return { userId: null, email: null };
    return { userId: user.id || user._id, email: user.email, user };
  }
  return { error: 'Reset link or email address is required.' };
}

// POST /api/forgot-password or /api/auth/forgot-password (Section 3.3)
router.post('/forgot-password', async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const genericMessage = 'A password reset link has been sent to your email address. Please check your inbox and follow the link to reset your password.';

  if (!email) {
    return res.status(400).json({ message: 'Email address is required.' });
  }

  try {
    const user = await db.findUserByEmailOrUsername(email);
    if (user) {
      await issuePasswordReset(user, email);
    }

    // Always return 200 with the exact same message to prevent account enumeration
    return res.status(200).json({ message: genericMessage, codeSent: true });
  } catch (err) {
    console.error('Forgot password error:', err);
    return res.status(200).json({ message: genericMessage });
  }
});

// POST /api/verify-reset-code or /api/auth/verify-reset-code
// Body: { code, token } (from reset link) or { code, identifier } (email/username)
// With { token, check: true } it only validates the link and reports that a code is required.
router.post('/verify-reset-code', async (req, res) => {
  const rawToken = String(req.body?.token || '').trim();
  const identifier = String(req.body?.identifier || req.body?.email || '').trim().toLowerCase();
  const code = String(req.body?.code || '').replace(/\D/g, '');
  const invalidCodeMessage = 'Invalid or expired verification code.';

  try {
    const resolved = await resolveResetUser(rawToken, identifier);
    if (resolved.error) {
      return res.status(400).json({ message: resolved.error });
    }

    if (req.body?.check === true) {
      if (!rawToken) return res.status(400).json({ message: 'Reset link is required.' });
      return res.status(200).json({ valid: true, codeRequired: true, email: maskEmailAddress(resolved.email) });
    }

    if (!/^\d{6}$/.test(code)) {
      return res.status(400).json({ message: 'Please enter the 6-digit verification code.' });
    }
    if (!resolved.userId) {
      return res.status(400).json({ message: invalidCodeMessage });
    }

    const codeHash = hashResetCode(resolved.userId, code);
    const codeRecord = await db.findValidPasswordResetToken(codeHash);
    if (!codeRecord || String(codeRecord.user_id) !== String(resolved.userId)) {
      return res.status(400).json({ message: invalidCodeMessage });
    }
    await db.markPasswordResetTokenUsed(codeHash);

    // Issue a short-lived reset token consumed by the existing /reset-password endpoint
    const resetToken = crypto.randomBytes(32).toString('hex');
    await db.createPasswordResetToken(resolved.userId, resolved.email || codeRecord.email, sha256Hex(resetToken), Date.now() + RESET_CODE_TTL_MS);

    return res.status(200).json({ message: 'Verification code confirmed.', resetToken, token: resetToken });
  } catch (err) {
    console.error('Verify reset code error:', err);
    return res.status(500).json({ message: 'Failed to verify code. Please try again.' });
  }
});

// POST /api/resend-reset-code or /api/auth/resend-reset-code
// Body: { token } (from reset link) or { identifier } (email/username)
router.post('/resend-reset-code', async (req, res) => {
  const rawToken = String(req.body?.token || '').trim();
  const identifier = String(req.body?.identifier || req.body?.email || '').trim().toLowerCase();
  const genericMessage = 'A new verification code has been sent to your email address.';

  try {
    const resolved = await resolveResetUser(rawToken, identifier);
    if (resolved.error) {
      return res.status(400).json({ message: resolved.error });
    }
    if (resolved.userId) {
      const user = resolved.user || await db.findUserById(resolved.userId) || { id: resolved.userId, email: resolved.email };
      await issuePasswordReset(user, resolved.email);
    }
    return res.status(200).json({ message: genericMessage, email: rawToken ? maskEmailAddress(resolved.email) : undefined });
  } catch (err) {
    console.error('Resend reset code error:', err);
    return res.status(200).json({ message: genericMessage });
  }
});

// POST /api/reset-password or /api/auth/reset-password (Section 3.4)
router.post('/reset-password', async (req, res) => {
  const rawToken = String(req.body?.token || '').trim();
  const newPassword = String(req.body?.password || req.body?.newPassword || '');

  if (!rawToken) {
    return res.status(400).json({ message: 'Reset token is required.' });
  }
  if (!newPassword || newPassword.length < 8) {
    return res.status(400).json({ message: 'Password must be at least 8 characters long.' });
  }

  try {
    const crypto = require('crypto');
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const tokenRecord = await db.findValidPasswordResetToken(tokenHash);

    if (!tokenRecord) {
      return res.status(400).json({ message: 'Invalid or expired password reset token' });
    }

    const passwordHash = await bcrypt.hash(newPassword, 10);
    const updated = await db.updateUserPassword(tokenRecord.user_id, passwordHash);
    if (!updated) {
      return res.status(400).json({ message: 'Invalid or expired password reset token' });
    }

    await db.markPasswordResetTokenUsed(tokenHash);
    return res.status(200).json({ message: 'Password reset successful' });
  } catch (err) {
    console.error('Reset password error:', err);
    return res.status(500).json({ message: 'Failed to reset password. Please try again.' });
  }
});

// POST /api/auth/logout
router.post('/logout', (req, res) => {
  clearAuthCookie(res);
  return res.status(200).json({ success: true, message: 'Logged out successfully' });
});

module.exports = router;
