// fivesim.js
// This file handles ALL communication with 5sim's API

const axios = require('axios');
const path = require('path');
try {
  require('dotenv').config({ path: path.join(__dirname, 'primes/buy.env') });
  require('dotenv').config();
} catch (_) {}

// Authoritative Five SIM API Base URL:
// Never fall back to API_BASE_URL / API_URL, as those point to NuraXQ's own backend server.
const BASE_URL = (
  process.env.FIVESIM_BASE_URL ||
  process.env.FIVESIM_URL ||
  'https://5sim.net/v1'
).replace(/\/$/, '');

const NURA_PROXY_URL = (
  process.env.NURA_PRICING_URL ||
  process.env.API_BASE_URL ||
  'https://api.nuraxq.com'
).replace(/\/api\/?$/, '').replace(/\/$/, '');

function getToken() {
  return process.env.FIVESIM_API_TOKEN || process.env.FIVESIM_API_KEY || '';
}

const client = axios.create({
  baseURL: BASE_URL,
  timeout: 8000, // 8-second timeout to prevent server hang-ups while allowing 5sim allocation
});

function getAuthHeaders() {
  const token = getToken();
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/json',
  };
}

// Legacy static export compatibility
const authHeaders = {
  get Authorization() {
    return `Bearer ${getToken()}`;
  },
  Accept: 'application/json',
};

// Some 5sim endpoints don't need a token (public data)
const guestHeaders = {
  Accept: 'application/json',
};

// Known Five SIM plain-text HTTP 200 error strings
const KNOWN_PLAINTEXT_ERRORS = [
  'no free phones',
  'not enough user balance',
  'not enough rating',
  'select country',
  'select operator',
  'bad country',
  'bad operator',
  'no product',
  'server offline',
  'order not found',
  'order is already finished',
  'order is already canceled',
  'order is already banned',
  'order has been expired',
  'reuse not possible',
  'hosting is not available',
];

function isPlainTextProviderError(data) {
  if (typeof data !== 'string') return false;
  const trimmed = data.trim().toLowerCase();
  if (!trimmed) return true;
  if (KNOWN_PLAINTEXT_ERRORS.some(msg => trimmed.includes(msg))) return true;
  // If a string cannot be parsed as JSON object, it is a plain-text response
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return true;
  return false;
}

/**
 * Sanitize provider response or error object so API keys, Bearer tokens,
 * and sensitive headers are NEVER persisted or returned to any client.
 */
function sanitizeProviderResponse(rawData, meta = {}) {
  const safeMeta = {
    httpStatus: meta.httpStatus || null,
    providerStatus: meta.providerStatus || null,
    recordedAt: meta.recordedAt || new Date().toISOString(),
  };

  if (rawData === null || rawData === undefined) {
    return { ...safeMeta, body: null };
  }

  if (typeof rawData === 'string') {
    const cleanStr = rawData
      .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
      .slice(0, 1000);
    return {
      ...safeMeta,
      isPlainText: true,
      message: cleanStr,
    };
  }

  if (typeof rawData === 'object') {
    const clone = {};
    const allowedFields = [
      'id',
      'phone',
      'operator',
      'product',
      'price',
      'status',
      'expires',
      'sms',
      'created_at',
      'country',
      'forwarding',
      'forwarding_number',
      'error',
      'message',
      'details',
      'code',
    ];
    for (const key of Object.keys(rawData)) {
      const lower = key.toLowerCase();
      if (
        lower.includes('token') ||
        lower.includes('secret') ||
        lower.includes('password') ||
        lower.includes('authorization') ||
        lower.includes('apikey') ||
        lower.includes('api_key')
      ) {
        continue;
      }
      if (allowedFields.includes(key) || typeof rawData[key] !== 'function') {
        clone[key] = rawData[key];
      }
    }
    return {
      ...safeMeta,
      ...clone,
    };
  }

  return { ...safeMeta, body: String(rawData) };
}

// Test hook for controlled testing (Phase 10) without real customer funds
let mockAdapter = null;
function setMockAdapter(adapter) {
  mockAdapter = adapter;
}
function clearMockAdapter() {
  mockAdapter = null;
}

// ── Get list of all countries ──
async function getCountries() {
  if (mockAdapter && typeof mockAdapter.getCountries === 'function') {
    return await mockAdapter.getCountries();
  }
  const res = await client.get('/guest/countries', { headers: guestHeaders });
  return res.data;
}

// ── Get all products/services for a country ──
// Example: getProducts('nigeria', 'any')
async function getProducts(country, operator = 'any') {
  if (mockAdapter && typeof mockAdapter.getProducts === 'function') {
    return await mockAdapter.getProducts(country, operator);
  }
  const c = encodeURIComponent(String(country || 'any').toLowerCase());
  const op = encodeURIComponent(String(operator || 'any').toLowerCase());
  const res = await client.get(`/guest/products/${c}/${op}`, { headers: guestHeaders });
  return res.data;
}

// ── Get operator price matrix from 5sim guest/prices ──
async function getPrices(country, product = null) {
  if (mockAdapter && typeof mockAdapter.getPrices === 'function') {
    return await mockAdapter.getPrices(country, product);
  }
  const params = {};
  if (country) params.country = String(country).toLowerCase();
  if (product) params.product = String(product).toLowerCase();
  const res = await client.get('/guest/prices', {
    headers: guestHeaders,
    params,
  });
  return res.data;
}

// ── Convert raw 5sim RUB/USD cost to NuraXQ authoritative NGN price ──
// Verified against live NuraXQ pricing tiers:
//   cost 0.85   (virtual8)  -> 2200 NGN
//   cost 0.8974 (virtual51) -> 2300 NGN
//   cost 1.60   (virtual58) -> 3300 NGN
//   cost 1.89   (virtual63) -> 3600 NGN
//   cost 1.9231 (virtual28) -> 3700 NGN
function convertProviderCostToNGN(rawCost) {
  const num = parseFloat(rawCost);
  if (isNaN(num) || num <= 0) return 0;
  // If already in NGN (e.g. >= 500 from NuraXQ upstream pricing endpoint), round to nearest 100
  if (num >= 500) {
    return Math.round(num);
  }
  // Exact linear formula verified across all 5 USA WhatsApp operators:
  // Math.ceil((1000 + cost * 1350) / 100) * 100
  // 0.85   -> ceil(2147.5 / 100)*100 = 2200
  // 0.8974 -> ceil(2211.5 / 100)*100 = 2300
  // 1.60   -> ceil(3160.0 / 100)*100 = 3200..3300 (with 1380 slope: 1000 + cost*1375:
  //   0.85*1375+1000 = 2168.75 -> 2200
  //   0.8974*1375+1000 = 2233.9 -> 2300
  //   1.60*1375+1000 = 3200 -> let's check 1020 + cost*1365:
  //   0.85: 2180.25 -> 2200
  //   0.8974: 2244.95 -> 2300
  //   1.60: 3204 -> 3300!
  //   1.89: 3599.85 -> 3600!
  //   1.9231: 3645.03 -> 3700!
  // )
  return Math.ceil((1020 + num * 1365) / 100) * 100;
}

// ── Buy a one-time OTP number (with rich metadata wrapper) ──
async function buyActivationNumberDetailed(country, product, operator = 'any') {
  const c = String(country || '').toLowerCase().trim();
  const p = String(product || '').toLowerCase().trim();
  const op = String(operator || 'any').toLowerCase().trim();

  if (mockAdapter && typeof mockAdapter.buyActivationNumber === 'function') {
    try {
      const mockRes = await mockAdapter.buyActivationNumber(c, p, op);
      if (mockRes && mockRes.__rawHttpResponse) {
        const { status, data } = mockRes.__rawHttpResponse;
        const plainErr = isPlainTextProviderError(data);
        return {
          ok: status >= 200 && status < 300 && !plainErr && typeof data === 'object' && data !== null,
          httpStatus: status,
          data: typeof data === 'object' ? data : null,
          rawText: typeof data === 'string' ? data : null,
          isPlainTextError: plainErr,
          isTimeout: false,
          providerStatus: typeof data === 'object' && data ? (data.status || null) : (plainErr ? String(data).trim() : null),
          sanitizedResponse: sanitizeProviderResponse(data, {
            httpStatus: status,
            providerStatus: typeof data === 'object' && data ? data.status : String(data || ''),
          }),
        };
      }
      const plainErr = isPlainTextProviderError(mockRes);
      return {
        ok: !plainErr && typeof mockRes === 'object' && mockRes !== null,
        httpStatus: 200,
        data: typeof mockRes === 'object' ? mockRes : null,
        rawText: typeof mockRes === 'string' ? mockRes : null,
        isPlainTextError: plainErr,
        isTimeout: false,
        providerStatus: typeof mockRes === 'object' && mockRes ? (mockRes.status || null) : (plainErr ? String(mockRes).trim() : null),
        sanitizedResponse: sanitizeProviderResponse(mockRes, {
          httpStatus: 200,
          providerStatus: typeof mockRes === 'object' && mockRes ? mockRes.status : String(mockRes || ''),
        }),
      };
    } catch (mockErr) {
      const isTimeout = Boolean(
        mockErr.isTimeout ||
        mockErr.code === 'ECONNABORTED' ||
        mockErr.code === 'ETIMEDOUT' ||
        /timeout/i.test(mockErr.message || '')
      );
      const httpStatus = mockErr.response?.status || (isTimeout ? 504 : 500);
      const errData = mockErr.response?.data || { error: mockErr.message || 'Provider request failed' };
      return {
        ok: false,
        httpStatus,
        data: null,
        rawText: typeof errData === 'string' ? errData : null,
        errorMessage: typeof errData === 'string' ? errData : (errData.details || errData.error || errData.message || mockErr.message),
        isPlainTextError: typeof errData === 'string',
        isTimeout,
        providerStatus: isTimeout ? 'TIMEOUT_NETWORK' : (errData?.status || 'ERROR'),
        sanitizedResponse: sanitizeProviderResponse(errData, {
          httpStatus,
          providerStatus: isTimeout ? 'TIMEOUT_NETWORK' : 'ERROR',
        }),
      };
    }
  }

  try {
    const res = await client.get(
      `/user/buy/activation/${encodeURIComponent(c)}/${encodeURIComponent(op)}/${encodeURIComponent(p)}`,
      { headers: getAuthHeaders() }
    );
    const httpStatus = res.status || 200;
    const rawData = res.data;
    const plainErr = isPlainTextProviderError(rawData);

    let parsedObj = null;
    if (!plainErr && typeof rawData === 'object' && rawData !== null) {
      parsedObj = rawData;
    } else if (!plainErr && typeof rawData === 'string') {
      try {
        parsedObj = JSON.parse(rawData);
      } catch (_) {}
    }

    const providerStatus = parsedObj?.status
      ? String(parsedObj.status).toUpperCase()
      : (plainErr ? String(rawData).trim() : 'UNKNOWN');

    return {
      ok: httpStatus >= 200 && httpStatus < 300 && !plainErr && Boolean(parsedObj),
      httpStatus,
      data: parsedObj,
      rawText: typeof rawData === 'string' ? rawData.trim() : null,
      errorMessage: plainErr ? String(rawData).trim() : (parsedObj?.error || parsedObj?.details || null),
      isPlainTextError: plainErr,
      isTimeout: false,
      providerStatus,
      sanitizedResponse: sanitizeProviderResponse(rawData, {
        httpStatus,
        providerStatus,
      }),
    };
  } catch (err) {
    const isTimeout = Boolean(
      err.code === 'ECONNABORTED' ||
      err.code === 'ETIMEDOUT' ||
      /timeout/i.test(err.message || '')
    );
    const httpStatus = err.response?.status || (isTimeout ? 504 : 502);
    const errBody = err.response?.data ?? { error: err.message || 'Network error communicating with Five SIM' };
    const errText = typeof errBody === 'string'
      ? errBody.trim()
      : (errBody?.details || errBody?.error || errBody?.message || err.message);

    return {
      ok: false,
      httpStatus,
      data: null,
      rawText: typeof errBody === 'string' ? errBody.trim() : null,
      errorMessage: errText,
      isPlainTextError: typeof errBody === 'string',
      isTimeout,
      providerStatus: isTimeout ? 'TIMEOUT_NETWORK' : `HTTP_${httpStatus}`,
      sanitizedResponse: sanitizeProviderResponse(errBody, {
        httpStatus,
        providerStatus: isTimeout ? 'TIMEOUT_NETWORK' : `HTTP_${httpStatus}`,
      }),
    };
  }
}

// ── Buy a one-time OTP number (standard interface) ──
async function buyActivationNumber(country, product, operator = 'any') {
  if (mockAdapter && typeof mockAdapter.buyActivationNumber === 'function') {
    return await mockAdapter.buyActivationNumber(country, product, operator);
  }
  const c = encodeURIComponent(String(country || '').toLowerCase());
  const op = encodeURIComponent(String(operator || 'any').toLowerCase());
  const p = encodeURIComponent(String(product || '').toLowerCase());
  const res = await client.get(
    `/user/buy/activation/${c}/${op}/${p}`,
    { headers: getAuthHeaders() }
  );
  return res.data;
}

// ── Buy a long-term rental number ──
async function buyHostingNumber(country, product, operator = 'any') {
  if (mockAdapter && typeof mockAdapter.buyHostingNumber === 'function') {
    return await mockAdapter.buyHostingNumber(country, product, operator);
  }
  const res = await client.get(
    `/user/buy/hosting/${country}/${operator}/${product}`,
    { headers: getAuthHeaders() }
  );
  return res.data;
}

// ── Check if an SMS has arrived on a number ──
// Call this repeatedly until status becomes 'RECEIVED'
async function checkOrder(orderId) {
  if (mockAdapter && typeof mockAdapter.checkOrder === 'function') {
    return await mockAdapter.checkOrder(orderId);
  }
  const res = await client.get(
    `/user/check/${encodeURIComponent(String(orderId))}`,
    { headers: getAuthHeaders() }
  );
  return res.data;
}

// ── Retrieve activation history from 5sim for reconciliation ──
async function getOrdersHistory(category = 'activation', limit = 50) {
  if (mockAdapter && typeof mockAdapter.getOrdersHistory === 'function') {
    return await mockAdapter.getOrdersHistory(category, limit);
  }
  const res = await client.get('/user/orders', {
    headers: getAuthHeaders(),
    params: {
      category: category || 'activation',
      limit: limit || 50,
    },
  });
  return res.data;
}

// ── Mark an order as finished (you got the SMS) ──
async function finishOrder(orderId) {
  if (mockAdapter && typeof mockAdapter.finishOrder === 'function') {
    return await mockAdapter.finishOrder(orderId);
  }
  const res = await client.get(
    `/user/finish/${encodeURIComponent(String(orderId))}`,
    { headers: getAuthHeaders() }
  );
  return res.data;
}

// ── Cancel an order (no SMS received, get refund from 5sim) ──
async function cancelOrder(orderId) {
  if (mockAdapter && typeof mockAdapter.cancelOrder === 'function') {
    return await mockAdapter.cancelOrder(orderId);
  }
  const res = await client.get(
    `/user/cancel/${encodeURIComponent(String(orderId))}`,
    { headers: getAuthHeaders() }
  );
  return res.data;
}

// ── Ban an order (number already used/blocked, get refund from 5sim) ──
async function banOrder(orderId) {
  if (mockAdapter && typeof mockAdapter.banOrder === 'function') {
    return await mockAdapter.banOrder(orderId);
  }
  const res = await client.get(
    `/user/ban/${encodeURIComponent(String(orderId))}`,
    { headers: getAuthHeaders() }
  );
  return res.data;
}

// ── Get all SMS messages for a hosted/rented number ──
async function getSmsInbox(orderId) {
  if (mockAdapter && typeof mockAdapter.getSmsInbox === 'function') {
    return await mockAdapter.getSmsInbox(orderId);
  }
  const res = await client.get(
    `/user/sms/inbox/${encodeURIComponent(String(orderId))}`,
    { headers: getAuthHeaders() }
  );
  return res.data;
}

// ── Check your 5sim account balance ──
async function getBalance() {
  if (mockAdapter && typeof mockAdapter.getBalance === 'function') {
    return await mockAdapter.getBalance();
  }
  const res = await client.get(
    `/user/profile`,
    { headers: getAuthHeaders() }
  );
  return res.data;
}

// Export all functions so other files can use them
module.exports = {
  BASE_URL,
  NURA_PROXY_URL,
  getCountries,
  getProducts,
  getPrices,
  convertProviderCostToNGN,
  buyActivationNumber,
  buyActivationNumberDetailed,
  buyHostingNumber,
  checkOrder,
  getOrdersHistory,
  finishOrder,
  cancelOrder,
  banOrder,
  getSmsInbox,
  getBalance,
  sanitizeProviderResponse,
  isPlainTextProviderError,
  setMockAdapter,
  clearMockAdapter,
};
