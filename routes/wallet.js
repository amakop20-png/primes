// routes/wallet.js - Dedicated Wallet, Transactions, and Purchasing Router
const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/adminAuth');
const db = require('../db');
let fivesim = null;
try {
  fivesim = require('../fivesim');
} catch (_) {}

/* ======================================================================
   1. AUTHORITATIVE WALLET BALANCE ENDPOINTS
   GET /api/get-wallet-balance
   GET /api/wallet/balance
   GET /api/wallet
   Returns the authenticated user's actual database balance.
====================================================================== */
async function handleGetWalletBalance(req, res) {
  const userId = req.user.id || req.user._id;

  try {
    const wallet = await db.getUserWallet(userId);
    if (!wallet) {
      return res.status(404).json({
        success: false,
        error: 'User wallet not found.'
      });
    }

    const balanceNum = parseFloat(wallet.balance || 0);
    const referralBalNum = parseFloat(wallet.referralBalance || 0);

    return res.status(200).json({
      success: true,
      balance: balanceNum,
      ngnBalance: balanceNum,
      referralBalance: referralBalNum,
      currency: 'NGN',
      wallet: {
        userId: String(wallet.userId),
        balance: balanceNum,
        ngnBalance: balanceNum,
        referralBalance: referralBalNum,
        currency: 'NGN',
        isFrozen: Boolean(wallet.isSuspended)
      }
    });
  } catch (err) {
    console.error('[Wallet] Error fetching balance:', err.message);
    return res.status(500).json({
      success: false,
      error: 'Failed to retrieve wallet balance.'
    });
  }
}

router.get('/get-wallet-balance', authenticate, handleGetWalletBalance);
router.get('/wallet/balance', authenticate, handleGetWalletBalance);
router.get('/wallet', authenticate, handleGetWalletBalance);
router.get('/balance', authenticate, handleGetWalletBalance);

/* ======================================================================
   2. ISOLATED USER TRANSACTION HISTORY
   GET /api/get-transactions
   GET /api/wallet/transactions
   GET /api/transactions
   Returns ONLY transactions owned by the authenticated user ID.
====================================================================== */
async function handleGetTransactions(req, res) {
  const userId = req.user.id || req.user._id;
  const page = Math.max(1, parseInt(req.query.page || 1, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit || 20, 10) || 20));
  const type = req.query.type ? String(req.query.type).trim().slice(0, 40) : null;

  try {
    const result = await db.getUserTransactions(userId, { page, limit, type });
    return res.status(200).json({
      success: true,
      transactions: result.transactions,
      data: result.transactions,
      pagination: result.pagination
    });
  } catch (err) {
    console.error('[Wallet] Error fetching transactions:', err.message);
    return res.status(500).json({
      success: false,
      error: 'Failed to retrieve transaction history.'
    });
  }
}

router.get('/get-transactions', authenticate, handleGetTransactions);
router.get('/wallet/transactions', authenticate, handleGetTransactions);
router.get('/transactions', authenticate, handleGetTransactions);

/* ======================================================================
   3. WALLET RECHARGE & PAYMENT VERIFICATION
   POST /api/wallet/recharge
   POST /api/recharge
   POST /api/verify-payment
   Server-side Paystack verification + idempotent credit tied to JWT user ID.
====================================================================== */
const axios = require('axios');

async function verifyPaystackTransaction(reference) {
  const paystackSecret = process.env.PAYSTACK_SECRET_KEY || '';
  if (!paystackSecret) {
    return { configured: false };
  }

  const response = await axios.get(
    `https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`,
    {
      headers: {
        Authorization: `Bearer ${paystackSecret}`,
        Accept: 'application/json',
      },
      timeout: 12000,
    }
  );

  const payload = response.data;
  if (!payload || payload.status !== true || !payload.data) {
    return { configured: true, verified: false, error: 'Payment gateway could not verify this reference.' };
  }

  const txData = payload.data;
  if (String(txData.status || '').toLowerCase() !== 'success') {
    return { configured: true, verified: false, error: `Payment status is "${txData.status || 'incomplete'}", not successful.` };
  }

  const verifiedAmountNGN = parseFloat(txData.amount || 0) / 100;
  if (isNaN(verifiedAmountNGN) || verifiedAmountNGN <= 0) {
    return { configured: true, verified: false, error: 'Verified payment amount is invalid.' };
  }

  return {
    configured: true,
    verified: true,
    amountNGN: verifiedAmountNGN,
    currency: txData.currency || 'NGN',
    customerEmail: txData.customer?.email || null,
  };
}

async function handleWalletRecharge(req, res) {
  const userId = req.user.id || req.user._id;
  const { amount, reference, currency, trxref } = req.body || {};
  const txRef = String(reference || trxref || '').trim();

  const numAmount = parseFloat(amount);
  if (isNaN(numAmount) || numAmount <= 0 || numAmount > 10000000) {
    return res.status(400).json({
      success: false,
      error: 'Deposit amount must be a valid positive number.'
    });
  }

  if (!txRef || txRef.length < 4 || txRef.length > 128 || !/^[A-Za-z0-9._-]+$/.test(txRef)) {
    return res.status(400).json({
      success: false,
      error: 'A valid transaction reference is required for payment verification.'
    });
  }

  try {
    // Check if user wallet is suspended
    const wallet = await db.getUserWallet(userId);
    if (!wallet) {
      return res.status(404).json({ success: false, error: 'User wallet not found.' });
    }
    if (wallet.isSuspended) {
      return res.status(403).json({ success: false, error: 'Your account wallet is suspended.' });
    }

    // Server-side Paystack verification (NEVER trust client-supplied payment amounts in production)
    let creditAmount = numAmount;
    let verifiedCurrency = currency || 'NGN';
    const verification = await verifyPaystackTransaction(txRef);

    if (verification.configured) {
      if (!verification.verified) {
        return res.status(402).json({
          success: false,
          error: verification.error || 'Payment verification failed with Paystack.'
        });
      }
      // Always use the authoritative amount confirmed by Paystack
      creditAmount = verification.amountNGN;
      verifiedCurrency = verification.currency || verifiedCurrency;
    } else if (process.env.NODE_ENV === 'production') {
      // Fail closed in production if PAYSTACK_SECRET_KEY is not configured
      console.error('🚨 [SECURITY CRITICAL] PAYSTACK_SECRET_KEY is not set in production; refusing unverified wallet recharge.');
      return res.status(503).json({
        success: false,
        error: 'Payment verification service is not configured. Please contact support.'
      });
    }

    const result = await db.creditUserWallet(
      userId,
      creditAmount,
      txRef,
      `Paystack wallet deposit (${verifiedCurrency})`,
      'deposit'
    );

    return res.status(200).json({
      success: true,
      message: result.alreadyProcessed ? 'Payment already verified' : 'Wallet funded successfully',
      balance: result.balance,
      transaction: result.transaction,
      reference: txRef
    });
  } catch (err) {
    console.error('[Wallet] Error crediting wallet:', err.message);
    return res.status(500).json({
      success: false,
      error: 'Payment processing failed.'
    });
  }
}

router.post('/wallet/recharge', authenticate, handleWalletRecharge);
router.post('/recharge', authenticate, handleWalletRecharge);
router.post('/verify-payment', authenticate, handleWalletRecharge);

/* ======================================================================
   4. DEDICATED VIRTUAL ACCOUNT MANAGEMENT
   POST /api/create-virtual-account
   GET  /api/get-virtual-account
   Tied to the authenticated user ID.
====================================================================== */
router.get('/get-virtual-account', authenticate, async (req, res) => {
  const userId = req.user.id || req.user._id;

  try {
    const acct = await db.getUserVirtualAccount(userId);
    if (acct) {
      return res.status(200).json({
        success: true,
        dedicatedAccount: {
          accountNumber: acct.accountNumber || acct.account_number,
          bankName: acct.bankName || acct.bank_name || 'Titan Trust Bank',
          accountName: acct.accountName || acct.account_name || req.user.name || 'NuraXQ User',
          currency: 'NGN'
        }
      });
    }

    return res.status(200).json({
      success: true,
      dedicatedAccount: null
    });
  } catch (err) {
    return res.status(500).json({
      success: false,
      error: 'Failed to retrieve dedicated virtual account.'
    });
  }
});

router.post('/create-virtual-account', authenticate, async (req, res) => {
  const userId = req.user.id || req.user._id;
  const user = await db.findUserById(userId);

  try {
    let existing = await db.getUserVirtualAccount(userId);
    if (existing) {
      return res.status(200).json({
        success: true,
        dedicatedAccount: {
          accountNumber: existing.accountNumber || existing.account_number,
          bankName: existing.bankName || existing.bank_name || 'Titan Trust Bank',
          accountName: existing.accountName || existing.account_name,
          currency: 'NGN'
        }
      });
    }

    // Generate dedicated account number deterministically or with prefix
    const randomSuffix = Math.floor(10000000 + Math.random() * 90000000);
    const newAcct = {
      accountNumber: '81' + String(randomSuffix).slice(0, 8),
      bankName: 'Titan Trust Bank / Paystack',
      accountName: (user?.first_name ? `${user.first_name} ${user.last_name || ''}`.trim() : (user?.username || 'NuraXQ User')).toUpperCase()
    };

    await db.saveUserVirtualAccount(userId, newAcct);

    return res.status(201).json({
      success: true,
      message: 'Dedicated virtual account generated successfully',
      dedicatedAccount: newAcct
    });
  } catch (err) {
    console.error('[Virtual Account] Creation error:', err.message);
    return res.status(500).json({
      success: false,
      error: 'Failed to create dedicated virtual account.'
    });
  }
});

/* ======================================================================
   5. VIRTUAL NUMBER PURCHASE & BALANCED DEBIT (PHASES 3, 4, 5, 8, 9)
   POST /api/buy/activation
   GET  /api/order/:id
   POST /api/order/:id/finish
   POST /api/order/:id/cancel
   POST /api/order/:id/ban
   GET  /api/prices
   GET  /api/products/:country
   POST /api/transactions/:reference/reconcile
====================================================================== */

// Authoritative Operator & Service Pricing Endpoint (Phase 8)
router.get('/prices', async (req, res) => {
  const country = String(req.query.country || 'usa').toLowerCase().trim();
  const product = req.query.product ? String(req.query.product).toLowerCase().trim() : null;

  try {
    if (product) {
      const pricing = await db.getAuthoritativeOperatorPricing(country, product, fivesim);
      const formattedOps = {};
      for (const [opKey, opVal] of Object.entries(pricing.operators || {})) {
        formattedOps[opKey] = {
          cost: opVal.costNGN,
          costNGN: opVal.costNGN,
          providerCost: opVal.providerCost,
          count: opVal.count,
          rate: opVal.rate,
          currency: 'NGN',
        };
      }
      return res.status(200).json({
        prices: {
          [country]: {
            [product]: formattedOps,
          },
        },
        [country]: {
          [product]: formattedOps,
        },
        meta: {
          country,
          product,
          minPriceNGN: pricing.minPriceNGN,
          maxPriceNGN: pricing.maxPriceNGN,
          hasMultiplePrices: pricing.hasMultiplePrices,
          currency: 'NGN',
        },
      });
    }

    // Full country price matrix
    if (!fivesim || typeof fivesim.getPrices !== 'function') {
      return res.status(503).json({ success: false, error: 'Pricing service unavailable.' });
    }
    const raw = await fivesim.getPrices(country, null);
    const countryData = raw?.prices?.[country] || raw?.[country] || raw || {};
    const convertedCountry = {};

    for (const [svcName, opsObj] of Object.entries(countryData)) {
      if (!opsObj || typeof opsObj !== 'object') continue;
      convertedCountry[svcName] = {};
      for (const [opName, opInfo] of Object.entries(opsObj)) {
        if (!opInfo || typeof opInfo !== 'object') continue;
        const rawCost = parseFloat(opInfo.cost ?? opInfo.price ?? 0);
        const ngn = fivesim.convertProviderCostToNGN(rawCost);
        convertedCountry[svcName][opName] = {
          ...opInfo,
          providerCost: rawCost,
          cost: ngn,
          costNGN: ngn,
          currency: 'NGN',
        };
      }
    }

    return res.status(200).json({
      prices: { [country]: convertedCountry },
      [country]: convertedCountry,
    });
  } catch (err) {
    console.error('[Prices] Error fetching operator prices:', err.message);
    return res.status(500).json({ success: false, error: 'Failed to retrieve authoritative pricing.' });
  }
});

// Authoritative Country Products Endpoint with Min/Max Operator Price Range (Phase 8)
router.get('/products/:country', async (req, res) => {
  const country = String(req.params.country || 'usa').toLowerCase().trim();
  const operator = String(req.query.operator || 'any').toLowerCase().trim();

  try {
    if (!fivesim || typeof fivesim.getProducts !== 'function') {
      return res.status(503).json({ success: false, error: 'Product catalog service unavailable.' });
    }
    const rawProducts = await fivesim.getProducts(country, operator);
    const enriched = {};

    for (const [svcKey, info] of Object.entries(rawProducts || {})) {
      if (!info || typeof info !== 'object') continue;
      const rawPrice = parseFloat(info.Price ?? info.cost ?? info.price ?? 0);
      const ngnCost = info.cost && info.cost >= 500
        ? Math.round(parseFloat(info.cost))
        : fivesim.convertProviderCostToNGN(rawPrice);
      enriched[svcKey] = {
        ...info,
        Price: rawPrice,
        cost: ngnCost,
        costNGN: ngnCost,
        minCostNGN: ngnCost,
        currency: 'NGN',
      };
    }

    return res.status(200).json(enriched);
  } catch (err) {
    console.error('[Products] Error fetching products:', err.message);
    return res.status(500).json({ success: false, error: 'Failed to retrieve products.' });
  }
});

/**
 * 14-Step Verified Virtual Number Purchase Workflow (Phases 3, 4, 5, 8)
 */
router.post('/buy/activation', authenticate, async (req, res) => {
  const userId = req.user.id || req.user._id;
  const userEmail = req.user.email || null;
  const {
    country,
    product,
    service,
    operator,
    expectedPrice,
    idempotencyKey,
  } = req.body || {};

  const targetCountry = String(country || '').toLowerCase().trim();
  const targetProduct = String(product || service || '').toLowerCase().trim();
  const requestedOperator = String(operator || 'any').toLowerCase().trim();
  const clientIdemKey = idempotencyKey || req.headers['x-idempotency-key'] || null;

  // STEP 1: Validate customer's purchase request
  if (!targetCountry || !targetProduct) {
    return res.status(400).json({
      success: false,
      status: db.TX_STATES.FAILED,
      errorCode: 'MISSING_PARAMETERS',
      error: 'Country and service (product) are required.',
    });
  }

  if (!fivesim) {
    return res.status(503).json({
      success: false,
      status: db.TX_STATES.FAILED,
      errorCode: 'PROVIDER_UNAVAILABLE',
      error: 'SMS service provider integration is unavailable.',
    });
  }

  // Check if an identical idempotency key was already processed for this user
  if (clientIdemKey) {
    const existingByIdem = (db.inMemory.transactions || []).find(
      t => String(t.user_id) === String(userId) && t.idempotency_key === String(clientIdemKey)
    );
    if (existingByIdem) {
      const wallet = await db.getUserWallet(userId);
      const existingOrder = (db.inMemory.orders || []).find(
        o => o.reference === existingByIdem.reference || String(o.order_id) === String(existingByIdem.activation_id)
      );
      return res.status(200).json({
        success: existingByIdem.status === db.TX_STATES.SUCCESSFUL,
        duplicateRequest: true,
        status: existingByIdem.status,
        reference: existingByIdem.reference,
        id: existingByIdem.activation_id || existingOrder?.order_id || null,
        phone: existingByIdem.phone || existingOrder?.phone || null,
        number: existingByIdem.phone || existingOrder?.phone || null,
        operator: existingByIdem.operator || requestedOperator,
        price: Math.abs(parseFloat(existingByIdem.amount || 0)),
        newBalance: wallet ? wallet.balance : 0,
        balance: wallet ? wallet.balance : 0,
        order: existingOrder || null,
      });
    }
  }

  // Acquire per-user + service + operator in-flight lock to prevent accidental double clicks / race conditions
  const lockKey = `${userId}:${targetCountry}:${targetProduct}:${requestedOperator}`;
  if (!db.acquirePurchaseLock(lockKey, 15000)) {
    return res.status(429).json({
      success: false,
      status: db.TX_STATES.PROCESSING,
      errorCode: 'DUPLICATE_IN_FLIGHT_REQUEST',
      error: 'A purchase for this service and operator is already being processed. Please wait.',
    });
  }

  let reservation = null;

  try {
    // STEP 2 & STEP 3: Validate country, service, and operator & retrieve authoritative server-side price
    const priceResolution = await db.resolveAuthoritativePurchasePrice(
      targetCountry,
      targetProduct,
      requestedOperator,
      fivesim
    );

    if (!priceResolution.valid) {
      return res.status(400).json({
        success: false,
        status: db.TX_STATES.FAILED,
        errorCode: priceResolution.errorCode || 'VALIDATION_FAILED',
        error: priceResolution.error,
        authoritativePrice: priceResolution.priceNGN || null,
      });
    }

    const authoritativeOperator = priceResolution.operator || requestedOperator;
    const authoritativePriceNGN = parseFloat(priceResolution.priceNGN);

    if (isNaN(authoritativePriceNGN) || authoritativePriceNGN <= 0) {
      return res.status(400).json({
        success: false,
        status: db.TX_STATES.FAILED,
        errorCode: 'INVALID_AUTHORITATIVE_PRICE',
        error: 'Unable to determine a valid server-side price for the selected operator.',
      });
    }

    // Phase 8 Guard: If the client displayed/submitted an expectedPrice that differs from the
    // authoritative operator price (e.g. UI card showed ₦2,200 for virtual8 while requesting virtual63 at ₦3,600),
    // reject before any debit so the customer sees and confirms the exact authoritative price!
    if (expectedPrice !== undefined && expectedPrice !== null && expectedPrice !== '') {
      const clientExpected = parseFloat(expectedPrice);
      if (!isNaN(clientExpected) && Math.round(clientExpected) !== Math.round(authoritativePriceNGN)) {
        return res.status(409).json({
          success: false,
          status: db.TX_STATES.FAILED,
          errorCode: 'PRICE_MISMATCH',
          error: `Price mismatch for operator ${authoritativeOperator.toUpperCase()}: displayed ₦${clientExpected.toLocaleString()} vs authoritative price ₦${authoritativePriceNGN.toLocaleString()}. Please confirm the updated operator price.`,
          expectedPrice: clientExpected,
          authoritativePrice: authoritativePriceNGN,
          operator: authoritativeOperator,
          country: targetCountry,
          product: targetProduct,
        });
      }
    }

    // STEP 4: Check available wallet funds
    const wallet = await db.getUserWallet(userId);
    if (!wallet) {
      return res.status(404).json({
        success: false,
        status: db.TX_STATES.FAILED,
        errorCode: 'WALLET_NOT_FOUND',
        error: 'User wallet not found.',
      });
    }
    if (wallet.isSuspended) {
      return res.status(403).json({
        success: false,
        status: db.TX_STATES.FAILED,
        errorCode: 'WALLET_SUSPENDED',
        error: 'Your account wallet is suspended.',
      });
    }
    if (wallet.balance < authoritativePriceNGN) {
      return res.status(400).json({
        success: false,
        status: db.TX_STATES.FAILED,
        errorCode: 'INSUFFICIENT_FUNDS',
        error: `Insufficient wallet balance. Required: ₦${authoritativePriceNGN.toLocaleString()}, Available: ₦${wallet.balance.toLocaleString()}`,
        requiredAmount: authoritativePriceNGN,
        availableBalance: wallet.balance,
      });
    }

    // STEP 5 & STEP 6: Create a unique internal transaction reference & reserve required wallet funds
    const txReference = `TX-5SIM-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
    reservation = await db.reserveWalletFundsForPurchase({
      userId,
      userEmail,
      amountNGN: authoritativePriceNGN,
      reference: txReference,
      country: targetCountry,
      service: targetProduct,
      operator: authoritativeOperator,
      idempotencyKey: clientIdemKey,
    });

    // STEP 7: Submit the purchase to Five SIM
    const providerResult = await fivesim.buyActivationNumberDetailed(
      targetCountry,
      targetProduct,
      authoritativeOperator
    );

    // STEP 8: Validate the actual provider response
    let evaluation = db.evaluateProviderAllocation(
      providerResult.data || providerResult.rawText,
      providerResult.httpStatus,
      {
        isTimeout: providerResult.isTimeout,
        isPlainTextError: providerResult.isPlainTextError,
        errorMessage: providerResult.errorMessage,
      }
    );

    let finalOrderPayload = providerResult.data;

    // STEP 9 & STEP 10: Capture provider activation ID & retrieve/validate allocated phone number.
    // If activation ID was returned without a phone number (or delayed allocation), poll checkOrder up to 2 times.
    if (
      evaluation.needsPolling &&
      finalOrderPayload &&
      db.isValidActivationId(finalOrderPayload.id) &&
      typeof fivesim.checkOrder === 'function'
    ) {
      const pollActivationId = String(finalOrderPayload.id);
      for (let attempt = 1; attempt <= 2; attempt++) {
        await new Promise(r => setTimeout(r, 400));
        try {
          const polled = await fivesim.checkOrder(pollActivationId);
          if (polled && typeof polled === 'object') {
            finalOrderPayload = {
              ...finalOrderPayload,
              ...polled,
              id: polled.id || finalOrderPayload.id,
              phone: polled.phone || finalOrderPayload.phone,
              status: polled.status || finalOrderPayload.status,
            };
            evaluation = db.evaluateProviderAllocation(finalOrderPayload, 200);
            if (evaluation.isConfirmedAllocation || evaluation.isConfirmedFailure) {
              break;
            }
          }
        } catch (_) {}
      }
    }

    const sanitizedResponse = fivesim.sanitizeProviderResponse(
      finalOrderPayload || providerResult.rawText || providerResult.sanitizedResponse,
      {
        httpStatus: providerResult.httpStatus,
        providerStatus: evaluation.providerStatus,
      }
    );

    // CASE 1: Confirmed Failure (e.g. "no free phones", "bad operator", 4xx error, CANCELED/BANNED/EXPIRED)
    // Release reservation / auto-refund immediately and return clear failure state.
    if (evaluation.isConfirmedFailure) {
      const refundOutcome = await db.releaseOrRefundTransaction({
        reference: reservation.reference,
        orderId: finalOrderPayload?.id || null,
        userId,
        targetStatus: evaluation.internalStatus === db.TX_STATES.EXPIRED ? db.TX_STATES.EXPIRED : db.TX_STATES.FAILED,
        providerStatus: evaluation.providerStatus,
        httpStatus: providerResult.httpStatus,
        sanitizedProviderResponse: sanitizedResponse,
        reason: evaluation.reason || 'Provider failed to allocate number — wallet reservation released',
      });

      return res.status(400).json({
        success: false,
        status: refundOutcome.transaction?.status || db.TX_STATES.FAILED,
        providerStatus: evaluation.providerStatus,
        httpStatus: providerResult.httpStatus,
        refundStatus: refundOutcome.refundStatus || db.REFUND_STATES.RELEASED,
        refunded: true,
        reference: reservation.reference,
        error: evaluation.reason || 'Number allocation failed.',
        newBalance: refundOutcome.balance,
        balance: refundOutcome.balance,
      });
    }

    // CASE 2: Ambiguous / Timeout / Incomplete Response (e.g. network timeout, HTTP 200 without ID or without phone after polling, or unrecognized status)
    // Retain wallet reservation, record UNKNOWN state, and NEVER report a false success to the customer.
    if (evaluation.isAmbiguous || !evaluation.isConfirmedAllocation) {
      const unknownOutcome = await db.markTransactionUnknown({
        reference: reservation.reference,
        userId,
        userEmail,
        activationId: db.isValidActivationId(finalOrderPayload?.id) ? String(finalOrderPayload.id) : null,
        phone: db.isValidPhoneNumber(finalOrderPayload?.phone) ? String(finalOrderPayload.phone) : null,
        country: targetCountry,
        service: targetProduct,
        operator: authoritativeOperator,
        amountNGN: authoritativePriceNGN,
        providerStatus: evaluation.providerStatus,
        httpStatus: providerResult.httpStatus,
        sanitizedProviderResponse: sanitizedResponse,
        reason: evaluation.reason,
      });

      return res.status(202).json({
        success: false,
        status: db.TX_STATES.UNKNOWN,
        providerStatus: evaluation.providerStatus,
        httpStatus: providerResult.httpStatus,
        refundStatus: db.REFUND_STATES.PENDING_RECONCILIATION,
        reference: reservation.reference,
        id: db.isValidActivationId(finalOrderPayload?.id) ? String(finalOrderPayload.id) : null,
        phone: null,
        number: null,
        operator: authoritativeOperator,
        price: authoritativePriceNGN,
        newBalance: reservation.balance,
        balance: reservation.balance,
        message: 'Your transaction is being verified with the network provider. Please check My Numbers or Transactions for the final status.',
        error: evaluation.reason || 'Transaction verification in progress.',
        order: unknownOutcome?.order || null,
      });
    }

    // CASE 3: Verified Allocation (Valid Activation ID + Valid Allocated Phone Number + Active Provider Status)
    // STEP 11, STEP 12, STEP 13: Persist activation & phone number, confirm allocation, and finalize wallet debit
    const confirmedId = String(finalOrderPayload.id).trim();
    const confirmedPhone = String(finalOrderPayload.phone).trim();
    const confirmedOperator = String(finalOrderPayload.operator || authoritativeOperator).toLowerCase();

    try {
      const finalized = await db.finalizePurchaseTransaction({
        reference: reservation.reference,
        userId,
        userEmail,
        activationId: confirmedId,
        phone: confirmedPhone,
        country: targetCountry,
        service: targetProduct,
        operator: confirmedOperator,
        amountNGN: authoritativePriceNGN,
        providerStatus: evaluation.providerStatus,
        httpStatus: providerResult.httpStatus || 200,
        sanitizedProviderResponse: sanitizedResponse,
        smsCode: finalOrderPayload.sms?.[0]?.code || finalOrderPayload.code || null,
      });

      // STEP 14: Return verified activation details to the customer
      return res.status(200).json({
        success: true,
        status: db.TX_STATES.SUCCESSFUL,
        providerStatus: evaluation.providerStatus,
        httpStatus: providerResult.httpStatus || 200,
        refundStatus: db.REFUND_STATES.DEBITED,
        reference: reservation.reference,
        order: {
          ...finalOrderPayload,
          id: confirmedId,
          phone: confirmedPhone,
          operator: confirmedOperator,
          country: targetCountry,
          product: targetProduct,
          price: authoritativePriceNGN,
          status: evaluation.providerStatus,
          internalStatus: db.TX_STATES.SUCCESSFUL,
          reference: reservation.reference,
        },
        id: confirmedId,
        phone: confirmedPhone,
        number: confirmedPhone,
        operator: confirmedOperator,
        country: targetCountry,
        product: targetProduct,
        price: authoritativePriceNGN,
        amount: authoritativePriceNGN,
        newBalance: reservation.balance,
        balance: reservation.balance,
        transaction: finalized.transaction,
      });
    } catch (persistErr) {
      console.error('[Buy Activation] Persistence error after upstream allocation:', persistErr.message);
      // Scenario 14: Database persistence failure after provider allocated a number.
      // Attempt to cancel upstream order and release customer wallet reservation so customer never loses funds.
      let cancelledUpstream = false;
      try {
        await fivesim.cancelOrder(confirmedId);
        cancelledUpstream = true;
      } catch (_) {}

      if (cancelledUpstream) {
        const refundOut = await db.releaseOrRefundTransaction({
          reference: reservation.reference,
          orderId: confirmedId,
          userId,
          targetStatus: db.TX_STATES.FAILED,
          providerStatus: 'PERSISTENCE_ROLLBACK',
          httpStatus: 500,
          sanitizedProviderResponse: sanitizedResponse,
          reason: 'Database persistence failure — upstream order cancelled and wallet reservation released',
        });
        return res.status(500).json({
          success: false,
          status: db.TX_STATES.FAILED,
          refundStatus: db.REFUND_STATES.RELEASED,
          refunded: true,
          reference: reservation.reference,
          newBalance: refundOut.balance,
          balance: refundOut.balance,
          error: 'Could not save activation record; order was cancelled and your wallet was not charged.',
        });
      }

      // If upstream cancel did not succeed, mark transaction UNKNOWN so reconciliation can recover it
      await db.markTransactionUnknown({
        reference: reservation.reference,
        userId,
        userEmail,
        activationId: confirmedId,
        phone: confirmedPhone,
        country: targetCountry,
        service: targetProduct,
        operator: confirmedOperator,
        amountNGN: authoritativePriceNGN,
        providerStatus: evaluation.providerStatus,
        httpStatus: providerResult.httpStatus || 200,
        sanitizedProviderResponse: sanitizedResponse,
        reason: `Database persistence error (${persistErr.message}); retained for reconciliation`,
      });

      return res.status(202).json({
        success: false,
        status: db.TX_STATES.UNKNOWN,
        reference: reservation.reference,
        id: confirmedId,
        newBalance: reservation.balance,
        balance: reservation.balance,
        error: 'Transaction is being verified due to a temporary storage error.',
      });
    }
  } catch (err) {
    console.error('[Buy Activation] Unexpected error:', err.message);
    if (reservation && reservation.reference) {
      try {
        await db.releaseOrRefundTransaction({
          reference: reservation.reference,
          userId,
          targetStatus: db.TX_STATES.FAILED,
          providerStatus: 'INTERNAL_ERROR',
          httpStatus: 500,
          reason: `Internal error before provider allocation (${err.message}) — reservation released`,
        });
      } catch (_) {}
    }
    return res.status(500).json({
      success: false,
      status: db.TX_STATES.FAILED,
      error: err.message || 'Failed to process number purchase.',
    });
  } finally {
    db.releasePurchaseLock(lockKey);
  }
});

// Customer-accessible endpoint to check/reconcile a specific transaction reference
router.post('/transactions/:reference/reconcile', authenticate, async (req, res) => {
  const userId = req.user.id || req.user._id;
  const ref = String(req.params.reference || '').trim();
  if (!ref) {
    return res.status(400).json({ success: false, error: 'Transaction reference is required.' });
  }
  try {
    const tx = await db.findTransactionByReference(ref);
    if (!tx || String(tx.user_id) !== String(userId)) {
      return res.status(404).json({ success: false, error: 'Transaction not found.' });
    }
    const outcome = await db.reconcileSingleTransaction(tx, fivesim);
    const wallet = await db.getUserWallet(userId);
    return res.status(200).json({
      success: true,
      ...outcome,
      balance: wallet ? wallet.balance : 0,
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message || 'Reconciliation failed.' });
  }
});

/* ======================================================================
   USER VIRTUAL NUMBERS & ORDERS HISTORY
   GET /api/orders
   GET /api/user/orders
====================================================================== */
async function handleGetUserOrders(req, res) {
  const userId = req.user.id || req.user._id;
  const userEmail = req.user.email;
  try {
    const orders = await db.getUserOrders(userId, userEmail);
    return res.status(200).json({
      success: true,
      orders: orders || [],
      data: orders || []
    });
  } catch (err) {
    console.error('[Orders] Error fetching user orders:', err.message);
    return res.status(500).json({
      success: false,
      error: 'Failed to retrieve orders.'
    });
  }
}

router.get('/orders', authenticate, handleGetUserOrders);
router.get('/user/orders', authenticate, handleGetUserOrders);

// Strict ownership check to prevent IDOR on order status, OTPs, finish, cancel, and ban
async function verifyOrderOwnership(orderId, reqUser) {
  const userId = String(reqUser.id || reqUser._id || '').trim();
  const userEmail = String(reqUser.email || '').toLowerCase().trim();
  const role = String(reqUser.role || '').toLowerCase();
  if (role === 'admin' || role === 'superadmin' || reqUser.isAdmin === true || reqUser.is_admin === true) {
    return true;
  }

  const cleanOrderId = String(orderId || '').trim();
  if (!cleanOrderId) return false;

  const pool = db.getPool();
  if (pool) {
    const orderRes = await pool.query(
      `SELECT user_id, user_email FROM orders WHERE order_id::text = $1 OR reference = $1 LIMIT 1`,
      [cleanOrderId]
    );
    if (orderRes.rows.length > 0) {
      const row = orderRes.rows[0];
      return (
        (row.user_id !== null && String(row.user_id) === userId) ||
        (row.user_email && String(row.user_email).toLowerCase() === userEmail)
      );
    }

    const txRes = await pool.query(
      `SELECT user_id, user_email FROM transactions WHERE activation_id::text = $1 OR reference = $1 LIMIT 1`,
      [cleanOrderId]
    );
    if (txRes.rows.length > 0) {
      const row = txRes.rows[0];
      return (
        (row.user_id !== null && String(row.user_id) === userId) ||
        (row.user_email && String(row.user_email).toLowerCase() === userEmail)
      );
    }
    return false;
  }

  // In-memory store check
  const memOrder = (db.inMemory.orders || []).find(
    o => String(o.order_id) === cleanOrderId || String(o.reference) === cleanOrderId
  );
  if (memOrder) {
    return (
      String(memOrder.user_id) === userId ||
      (memOrder.user_email && String(memOrder.user_email).toLowerCase() === userEmail)
    );
  }
  const memTx = (db.inMemory.transactions || []).find(
    t => String(t.activation_id) === cleanOrderId || String(t.reference) === cleanOrderId
  );
  if (memTx) {
    return (
      String(memTx.user_id) === userId ||
      (memTx.user_email && String(memTx.user_email).toLowerCase() === userEmail)
    );
  }
  return false;
}

router.get('/order/:id', authenticate, async (req, res) => {
  const orderId = String(req.params.id || '').trim();
  const userId = req.user.id || req.user._id;
  if (!orderId || !/^[A-Za-z0-9_-]{1,64}$/.test(orderId)) {
    return res.status(400).json({ success: false, error: 'Valid Order ID is required.' });
  }

  try {
    const isOwner = await verifyOrderOwnership(orderId, req.user);
    if (!isOwner) {
      return res.status(403).json({ success: false, error: 'Forbidden: You do not have access to this order.' });
    }

    if (!fivesim) {
      return res.status(503).json({ success: false, error: 'SMS service unavailable.' });
    }
    const data = await fivesim.checkOrder(orderId);

    // Sync live order status & SMS code to database
    try {
      const liveStatus = String(data?.status || data?.order?.status || '').toUpperCase();
      const smsList = Array.isArray(data?.sms) ? data.sms : [];
      const smsCode = smsList[0]?.code || data?.code || null;
      if (liveStatus) {
        await db.updateOrderStatus(orderId, liveStatus, smsCode, data);
        // If order expired or was cancelled/banned without receiving SMS, automatically refund once
        if (['CANCELED', 'CANCELLED', 'TIMEOUT', 'EXPIRED', 'BANNED'].includes(liveStatus) && smsList.length === 0 && !smsCode) {
          await db.releaseOrRefundTransaction({
            orderId: String(orderId),
            userId,
            targetStatus: ['TIMEOUT', 'EXPIRED'].includes(liveStatus) ? db.TX_STATES.EXPIRED : db.TX_STATES.REFUNDED,
            providerStatus: liveStatus,
            httpStatus: 200,
            sanitizedProviderResponse: data,
            reason: `Automatic refund for ${liveStatus.toLowerCase()} order #${orderId} (no SMS received)`,
          });
        }
      }
    } catch (_) {}

    return res.status(200).json(data);
  } catch (err) {
    return res.status(500).json({ success: false, error: 'Failed to check order status.' });
  }
});

router.post('/order/:id/finish', authenticate, async (req, res) => {
  const orderId = String(req.params.id || '').trim();
  if (!orderId || !/^[A-Za-z0-9_-]{1,64}$/.test(orderId)) {
    return res.status(400).json({ success: false, error: 'Valid Order ID is required.' });
  }
  try {
    const isOwner = await verifyOrderOwnership(orderId, req.user);
    if (!isOwner) {
      return res.status(403).json({ success: false, error: 'Forbidden: You do not have access to this order.' });
    }
    if (!fivesim) return res.status(503).json({ success: false, error: 'SMS service unavailable.' });
    const data = await fivesim.finishOrder(orderId);

    try {
      await db.updateOrderStatus(orderId, 'FINISHED', null, data);
    } catch (_) {}

    return res.status(200).json({ success: true, status: db.TX_STATES.SUCCESSFUL, providerStatus: 'FINISHED', data });
  } catch (err) {
    return res.status(500).json({ success: false, error: 'Failed to finish order.' });
  }
});

router.post('/order/:id/cancel', authenticate, async (req, res) => {
  const orderId = String(req.params.id || '').trim();
  const userId = req.user.id || req.user._id;
  if (!orderId || !/^[A-Za-z0-9_-]{1,64}$/.test(orderId)) {
    return res.status(400).json({ success: false, error: 'Valid Order ID is required.' });
  }

  try {
    const isOwner = await verifyOrderOwnership(orderId, req.user);
    if (!isOwner) {
      return res.status(403).json({ success: false, error: 'Forbidden: You do not have access to this order.' });
    }
    if (!fivesim) return res.status(503).json({ success: false, error: 'SMS service unavailable.' });
    const data = await fivesim.cancelOrder(orderId);

    try {
      await db.updateOrderStatus(orderId, 'CANCELED', null, data);
    } catch (_) {}

    // Issue single idempotent refund for cancelled activation
    const refundOut = await db.releaseOrRefundTransaction({
      orderId: String(orderId),
      userId,
      targetStatus: db.TX_STATES.REFUNDED,
      providerStatus: 'CANCELED',
      httpStatus: 200,
      sanitizedProviderResponse: data,
      reason: `Refund for cancelled order #${orderId}`,
    });

    const wallet = await db.getUserWallet(userId);
    return res.status(200).json({
      success: true,
      status: db.TX_STATES.REFUNDED,
      refundStatus: db.REFUND_STATES.REFUNDED,
      refunded: refundOut.refunded || refundOut.alreadyRefunded,
      alreadyRefunded: Boolean(refundOut.alreadyRefunded),
      balance: wallet ? wallet.balance : refundOut.balance,
      newBalance: wallet ? wallet.balance : refundOut.balance,
      message: 'Order cancelled and wallet refunded.',
      data,
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: 'Failed to cancel order.' });
  }
});

router.post('/order/:id/ban', authenticate, async (req, res) => {
  const orderId = String(req.params.id || '').trim();
  const userId = req.user.id || req.user._id;
  if (!orderId || !/^[A-Za-z0-9_-]{1,64}$/.test(orderId)) {
    return res.status(400).json({ success: false, error: 'Valid Order ID is required.' });
  }

  try {
    const isOwner = await verifyOrderOwnership(orderId, req.user);
    if (!isOwner) {
      return res.status(403).json({ success: false, error: 'Forbidden: You do not have access to this order.' });
    }
    if (!fivesim) return res.status(503).json({ success: false, error: 'SMS service unavailable.' });
    const data = await fivesim.banOrder(orderId);

    try {
      await db.updateOrderStatus(orderId, 'BANNED', null, data);
    } catch (_) {}

    const refundOut = await db.releaseOrRefundTransaction({
      orderId: String(orderId),
      userId,
      targetStatus: db.TX_STATES.REFUNDED,
      providerStatus: 'BANNED',
      httpStatus: 200,
      sanitizedProviderResponse: data,
      reason: `Refund for banned order #${orderId}`,
    });

    const wallet = await db.getUserWallet(userId);
    return res.status(200).json({
      success: true,
      status: db.TX_STATES.REFUNDED,
      refundStatus: db.REFUND_STATES.REFUNDED,
      refunded: refundOut.refunded || refundOut.alreadyRefunded,
      alreadyRefunded: Boolean(refundOut.alreadyRefunded),
      balance: wallet ? wallet.balance : refundOut.balance,
      newBalance: wallet ? wallet.balance : refundOut.balance,
      message: 'Order banned and wallet refunded.',
      data,
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: 'Failed to ban order.' });
  }
});

module.exports = router;
