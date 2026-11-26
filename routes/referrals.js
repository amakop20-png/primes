// routes/referrals.js - Customer referral management router
const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/adminAuth');
const db = require('../db');

// GET /api/referral/me - Official Section 7 endpoint returning referralCode, referredBy, totalReferrals, totalEarned
router.get('/me', authenticate, async (req, res) => {
  const userId = req.user.id || req.user._id;
  try {
    const user = await db.findUserById(userId);
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    const refCode = await db.ensureUserReferralCode(userId, user.username);
    const stats = await db.getReferralStats(userId);

    // Resolve referredBy to the referrer's username (or null if not referred)
    let referredByUsername = null;
    const rawReferredBy = user.referred_by || user.referredBy || null;
    if (rawReferredBy) {
      try {
        const referrerUser = await db.findUserById(rawReferredBy);
        referredByUsername = referrerUser?.username || String(rawReferredBy);
      } catch (_) {
        referredByUsername = String(rawReferredBy);
      }
    }

    const totalEarned = parseFloat(stats.rewardsEarned ?? stats.referralBalance ?? user.referral_balance ?? 0) || 0;

    return res.status(200).json({
      referralCode: refCode,
      referredBy: referredByUsername,
      totalReferrals: parseInt(stats.totalReferrals || 0, 10),
      totalEarned
    });
  } catch (err) {
    console.error('Referral /me error:', err);
    return res.status(500).json({ message: 'Failed to retrieve referral data' });
  }
});

// GET /api/referrals or /api/referral - Get referral code, link, and stats for the authenticated user
router.get('/', authenticate, async (req, res) => {
  const userId = req.user.id || req.user._id;
  try {
    const user = await db.findUserById(userId);
    if (!user) {
      return res.status(404).json({ success: false, error: 'User not found' });
    }

    const refCode = await db.ensureUserReferralCode(userId, user.username);
    const stats = await db.getReferralStats(userId);

    // Build production referral link pointing to https://nuraxq.com/register?ref=ACTUAL_USER_REFERRAL_CODE
    const publicBaseUrl = String(process.env.PUBLIC_SITE_URL || 'https://nuraxq.com').replace(/\/+$/, '');
    const referralLink = refCode ? `${publicBaseUrl}/register?ref=${encodeURIComponent(refCode)}` : null;

    return res.status(200).json({
      success: true,
      referralCode: refCode,
      referralLink,
      totalReferrals: stats.totalReferrals || 0,
      successfulReferrals: stats.successfulReferrals || 0,
      referralBalance: stats.referralBalance || 0,
      rewardsEarned: stats.rewardsEarned || 0,
      bonusPercent: 10,
      referrals: stats.referrals || []
    });
  } catch (err) {
    console.error('Referral stats error:', err);
    return res.status(500).json({ success: false, error: 'Failed to retrieve referral data' });
  }
});

// GET /api/referrals/stats - Alias for /
router.get('/stats', authenticate, async (req, res) => {
  req.url = '/';
  router(req, res);
});

// GET /api/referrals/validate/:code - Validate a referral code (Public)
router.get('/validate/:code', async (req, res) => {
  const code = String(req.params.code || '').trim();
  if (!code) {
    return res.status(400).json({ success: false, valid: false, message: 'Referral code is required' });
  }

  try {
    const referrer = await db.findUserByReferralCode(code);
    if (!referrer) {
      return res.status(404).json({ success: false, valid: false, message: 'Invalid or expired referral code' });
    }

    return res.status(200).json({
      success: true,
      valid: true,
      referralCode: referrer.referral_code,
      referrerName: referrer.first_name ? `${referrer.first_name} ${referrer.last_name || ''}`.trim() : referrer.username
    });
  } catch (err) {
    console.error('Validate referral code error:', err);
    return res.status(500).json({ success: false, valid: false, message: 'Server error validating referral code' });
  }
});

module.exports = router;
