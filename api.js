/* ======================================================================
   api.js - NuraXQ Centralized API Client & Integration Layer
   Base URL: https://nuraxq.com/api
   All dashboard and application API communication is centralized here.
====================================================================== */

// CENTRALIZED & REUSABLE API BASE URL
// Automatically detects environment setting from window.ENV, Node process.env, or falls back to production endpoint
const API_BASE_URL = (function() {
    if (typeof window !== 'undefined') {
        if (window.location && (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')) {
            return '';
        }
        const injected = (window.ENV && (window.ENV.API_BASE_URL || window.ENV.API_URL)) || window.API_BASE_URL || window.API_URL;
        if (injected) {
            return String(injected).trim();
        }
        return 'https://api.nuraxq.com';
    }

    if (typeof process !== 'undefined' && process.env) {
        if (process.env.API_BASE_URL || process.env.API_URL) {
            return String(process.env.API_BASE_URL || process.env.API_URL).trim();
        }
    }

    return 'https://api.nuraxq.com';
})();

const API_URL = API_BASE_URL;

if (typeof window !== 'undefined') {
    window.API_BASE_URL = API_BASE_URL;
    window.API_URL = API_URL;
}
const REQUEST_TIMEOUT_MS = 25000; // 25s ceiling as specified in project requirements

/**
 * Construct a clean, fully-qualified API URL.
 * Automatically handles base URLs with or without '/api' suffix, strips duplicate '/api'
 * segments, and ensures slashes are correctly formatted.
 *
 * Examples:
 *   buildApiUrl('/login') -> "https://nuraxq.com/api/login"
 *   buildApiUrl('/api/login') -> "https://nuraxq.com/api/login"
 *   buildApiUrl('/order/123') -> "https://nuraxq.com/api/order/123"
 */
function buildApiUrl(endpoint = '') {
    const activeBase = (typeof window !== 'undefined' && (window.API_BASE_URL || (window.ENV && window.ENV.API_BASE_URL))) || API_BASE_URL;
    if (!endpoint) return activeBase;
    if (endpoint.startsWith('http://') || endpoint.startsWith('https://')) {
        return endpoint;
    }
    const cleanBase = activeBase.replace(/\/+$/, '');
    let path = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;

    // Avoid duplicate /api segments if base already ends with /api
    if (cleanBase.endsWith('/api') && path.startsWith('/api/')) {
        path = path.slice(4); // Remove leading /api
    } else if (cleanBase.endsWith('/api') && path === '/api') {
        path = '';
    } else if (!cleanBase.endsWith('/api') && !path.startsWith('/api/') && path !== '/api') {
        // If base does not have /api suffix, ensure /api prefix so route reaches Render backend
        path = `/api${path}`;
    }
    return `${cleanBase}${path}`;
}

/* ==========================================
   AUTHENTICATION & STORAGE HELPERS
========================================== */

function getAuthToken() {
    let token = localStorage.getItem('primes_token');
    if (!token) {
        // One-time fallback and migration from legacy token keys
        token = localStorage.getItem('accessToken') || localStorage.getItem('token');
        if (token) {
            localStorage.setItem('primes_token', token);
        }
    }
    return token || null;
}

function setAuthToken(token) {
    if (token) {
        localStorage.setItem('primes_token', token);
        // Also mirror to legacy keys for compatibility across old/new code
        localStorage.setItem('accessToken', token);
        localStorage.setItem('token', token);
    }
}

function clearAuth() {
    localStorage.removeItem('primes_token');
    localStorage.removeItem('accessToken');
    localStorage.removeItem('token');
    localStorage.removeItem('primes_session');
    localStorage.removeItem('currentOrderId');
    localStorage.removeItem('_walletBalance');
    localStorage.removeItem('_walletBalance_NGN');
    localStorage.removeItem('_walletBalance_USD');
    localStorage.removeItem('_actual_usd_balance');
    localStorage.removeItem('_actual_ngn_balance');
    localStorage.removeItem('primes_notifications');
    localStorage.removeItem('primes_va_NGN');
    localStorage.removeItem('primes_va_USD');
    localStorage.removeItem('primes_orders');
    localStorage.removeItem('primes_active_orders');
    localStorage.removeItem('primes_active_count');
    localStorage.removeItem('primes_total_numbers');
    localStorage.removeItem('primes_referral_code');

    try {
        const keysToRemove = [];
        for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (k && (k.startsWith('primes_notifications_') || k.startsWith('primes_va_') || k.startsWith('_walletBalance'))) {
                keysToRemove.push(k);
            }
        }
        keysToRemove.forEach(k => localStorage.removeItem(k));
    } catch (_) {}
}

function requireAuth() {
    const token = getAuthToken();
    if (!token) {
        window.location.href = 'login.html';
        return false;
    }
    return true;
}

function getSession() {
    try {
        return JSON.parse(localStorage.getItem('primes_session') || 'null');
    } catch (_) {
        return null;
    }
}

function setSession(session) {
    if (session) {
        localStorage.setItem('primes_session', JSON.stringify(session));
    }
}

function logout() {
    clearAuth();
    localStorage.removeItem('primes_currency');
    window.location.href = 'login.html';
}

function isAdmin(userObj) {
    let u = userObj;
    if (!u) {
        if (typeof getSession === 'function') {
            u = getSession();
        } else {
            try {
                u = JSON.parse(localStorage.getItem('primes_session') || 'null');
            } catch (_) {
                u = null;
            }
        }
    }
    if (!u) {
        try {
            const rawAdmin = localStorage.getItem('primes_admin_session');
            if (rawAdmin) {
                const parsed = JSON.parse(rawAdmin);
                if (parsed && parsed.loggedIn) return true;
            }
        } catch (_) {}
        const adminTok = localStorage.getItem('primes_admin_token');
        if (adminTok) return true;
        return false;
    }

    const role = String(u.role || u.user_role || u.userRole || '').toLowerCase().trim();
    if (role === 'admin' || role === 'superadmin' || role === 'super_admin' || role === 'owner') {
        return true;
    }
    if (u.isAdmin === true || u.is_admin === true || u.admin === true) {
        return true;
    }
    return false;
}

/* ==========================================
   CENTRALIZED FETCH WRAPPER
========================================== */

async function apiRequest(endpoint, options = {}) {
    const method = (options.method || 'GET').toUpperCase();
    const token  = getAuthToken();
    const headers = {};

    let requestBody = options.body;
    if (requestBody && typeof requestBody === 'object') {
        requestBody = JSON.stringify(requestBody);
        headers['Content-Type'] = 'application/json';
    } else if (requestBody && typeof requestBody === 'string') {
        if (!headers['Content-Type']) {
            headers['Content-Type'] = 'application/json';
        }
    }

    const isAuthRoute = endpoint.includes('/login') || endpoint.includes('/signup') || endpoint.includes('/register');
    if (token && !isAuthRoute) {
        headers['Authorization'] = `Bearer ${token}`;
    }

    if (options.headers) {
        Object.assign(headers, options.headers);
    }

    const fetchOptions = { ...options, method, body: requestBody };
    delete fetchOptions.suppressAuthRedirect;
    fetchOptions.headers = headers;

    // Log request without exposing sensitive tokens
    console.log(`[API Request] ${method} ${endpoint}`);

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    fetchOptions.signal = controller.signal;

    const requestUrl = buildApiUrl(endpoint);
    let response;
    try {
        response = await fetch(requestUrl, fetchOptions);
    } catch (networkErr) {
        clearTimeout(timeoutId);

        let errMsg = 'Network error. Unable to connect to the server. Please check your connection and try again.';
        if (networkErr.name === 'AbortError') {
            errMsg = `The server took too long to respond (> ${REQUEST_TIMEOUT_MS / 1000}s). Please check your connection and try again.`;
        }

        const err = new Error(errMsg);
        err.status = 0;
        err.endpoint = endpoint;
        err.method = method;
        err.isNetworkError = true;
        err.originalError = networkErr;
        console.error(`[API Error] 0 ${method} ${typeof requestUrl !== 'undefined' ? requestUrl : endpoint}:`, errMsg);
        throw err;
    }
    clearTimeout(timeoutId);

    console.log(`[API Response] ${response.status} ${method} ${typeof requestUrl !== 'undefined' ? requestUrl : endpoint}`);

    let data = {};
    let textResponse = '';
    try {
        textResponse = await response.text();
        if (textResponse) {
            try {
                data = JSON.parse(textResponse);
            } catch (_) {
                data = {};
            }
        }
    } catch (_) {
        data = {};
    }

    if (!response.ok) {
        let errorMsg = data.details || data.upstreamError || (typeof data.error === 'object' ? data.error?.message : data.error) || data.message || data.msg;
        if (!errorMsg && textResponse && !textResponse.trim().startsWith('<')) {
            errorMsg = textResponse.trim();
        }

        // Standard fallback messages per HTTP status code if backend didn't supply one
        if (!errorMsg) {
            switch (response.status) {
                case 400:
                    errorMsg = 'Bad request. Please verify your submitted information.';
                    break;
                case 401:
                    errorMsg = 'Your session has expired. Please log in again.';
                    break;
                case 403:
                    errorMsg = 'You do not have permission to perform this action.';
                    break;
                case 404:
                    errorMsg = 'The requested resource was not found.';
                    break;
                case 409:
                    errorMsg = 'A conflict occurred. Please try again.';
                    break;
                case 422:
                    errorMsg = 'Validation failed. Please verify your submitted information.';
                    break;
                case 429:
                    errorMsg = 'Too many requests. Please wait a moment and try again.';
                    break;
                case 500:
                default:
                    errorMsg = response.status >= 500
                        ? 'Server error. Please try again later.'
                        : `Request failed with status ${response.status}`;
                    break;
            }
        }

        const throwWithStatus = (message) => {
            const err = new Error(message);
            err.status = response.status;
            err.endpoint = endpoint;
            err.method = method;
            err.data = data;
            if (!options.silent) {
                console.error(`[API Error] ${response.status} ${method} ${endpoint}: ${message}`);
            }
            throw err;
        };

        if (response.status === 401) {
            if (!options.suppressAuthRedirect) {
                clearAuth();
                try {
                    sessionStorage.setItem('auth_message', 'Your session has expired. Please log in again.');
                } catch (_) {}
                setTimeout(() => {
                    window.location.href = 'login.html';
                }, 600);
            }
            throwWithStatus(errorMsg);
        }

        // For all non-200 responses, preserve the real status and message
        throwWithStatus(errorMsg);
    }

    return data;
}

/* ==========================================
   DYNAMIC EXCHANGE RATE RESOLVER
   Resolves the NGN / USD exchange rate dynamically.
   1. API / backend provided rate if present in local cache
   2. Admin-configured exchange rate (from admin panel: 'adminRate')
   3. Platform configuration ('primes_platform_config')
   4. Stored 'exchangeRate'
   5. Fallback production rate: 1500 (₦1,500 = $1.00)
========================================== */
function getExchangeRate() {
    const apiRate = parseFloat(localStorage.getItem('primes_api_exchange_rate'));
    if (!isNaN(apiRate) && apiRate > 0) return apiRate;

    const adminRate = parseFloat(localStorage.getItem('adminRate'));
    if (!isNaN(adminRate) && adminRate > 0) return adminRate;

    try {
        const config = JSON.parse(localStorage.getItem('primes_platform_config') || '{}');
        if (config && config.rate && parseFloat(config.rate) > 0) {
            return parseFloat(config.rate);
        }
    } catch (_) {}

    const stored = parseFloat(localStorage.getItem('exchangeRate'));
    if (!isNaN(stored) && stored > 0) return stored;

    return 1500;
}

/* ==========================================
   WALLET BALANCE NORMALIZER
   Extracts authoritative balance from backend response.
   When currency is USD and the wallet is stored in NGN, converts to USD equivalent
   using the dynamic exchange rate (e.g. ₦30,000 / 1,500 = $20.00).
   When currency is NGN, returns the original NGN balance (₦30,000).
========================================== */
function normalizeWalletBalance(data, currency = 'NGN') {
    if (!data || typeof data !== 'object') return 0;
    const isUSD = String(currency).toUpperCase() === 'USD';
    const rate  = getExchangeRate();

    // Unnest if backend encapsulates in wallet or data object
    const src = (data.wallet && typeof data.wallet === 'object') ? data.wallet : ((data.data && typeof data.data === 'object') ? data.data : data);

    // Extract explicit NGN balance
    let rawNgn = null;
    if (src.ngnBalance !== undefined) rawNgn = parseFloat(src.ngnBalance);
    else if (data.ngnBalance !== undefined) rawNgn = parseFloat(data.ngnBalance);
    else if (src.balance !== undefined && (src.currency || data.currency || '').toUpperCase() !== 'USD') {
        rawNgn = parseFloat(src.balance);
    } else if (data.balance !== undefined && (data.currency || '').toUpperCase() !== 'USD') {
        rawNgn = parseFloat(data.balance);
    }

    // Extract explicit USD balance if tracked separately by backend
    let rawUsd = null;
    if (src.usdBalance !== undefined) rawUsd = parseFloat(src.usdBalance);
    else if (data.usdBalance !== undefined) rawUsd = parseFloat(data.usdBalance);
    else if (src.balanceUSD !== undefined) rawUsd = parseFloat(src.balanceUSD);
    else if (data.balanceUSD !== undefined) rawUsd = parseFloat(data.balanceUSD);
    else if ((src.currency || data.currency || '').toUpperCase() === 'USD') {
        rawUsd = parseFloat(src.balance ?? data.balance ?? 0);
    }

    if (isUSD) {
        // If backend explicitly tracked a separate non-zero USD balance, return it;
        // otherwise calculate the exact USD equivalent from the authoritative NGN balance:
        if (rawUsd !== null && rawUsd > 0) return rawUsd;
        if (rawNgn !== null) return rawNgn / rate;
        return 0;
    } else {
        // Return authoritative NGN balance. If only USD exists, convert to NGN:
        if (rawNgn !== null) return rawNgn;
        if (rawUsd !== null) return rawUsd * rate;
        return 0;
    }
}

/* ==========================================
   VIRTUAL ACCOUNT NORMALIZER
   Paystack's dedicated-account response nests everything inside a
   "dedicatedAccount" object (bank, account_name, account_number, etc.)
   instead of putting those fields at the top level. Any code that was
   reading data.account_number directly off the raw response would get
   undefined. This flattens the shape once, here, so every caller of
   getVirtualAccount() gets the same predictable fields no matter which
   shape the backend actually sends.
========================================== */
function normalizeVirtualAccount(data) {
    if (!data || typeof data !== 'object') return null;

    // Inspect possible nested objects from Paystack, custom backends, and data wrappers
    // Includes account.dedicated_account from POST /api/create-virtual-account (Section 6.3, Gotcha #7)
    const candidates = [
        data.dedicatedAccount,
        data.dedicated_account,
        data.account?.dedicated_account,
        data.account?.dedicatedAccount,
        data.virtualAccount,
        data.virtual_account,
        data.account,
        data.data?.dedicatedAccount,
        data.data?.dedicated_account,
        data.data?.account?.dedicated_account,
        data.data?.account?.dedicatedAccount,
        data.data?.virtualAccount,
        data.data?.virtual_account,
        data.data?.account,
        data.data,
        data
    ];

    let src = null;
    for (const c of candidates) {
        if (c && typeof c === 'object' && (c.account_number || c.accountNumber || c.account_no || c.accountNo)) {
            src = c;
            break;
        }
    }
    if (!src) {
        src = data.dedicatedAccount || data.dedicated_account || data.virtualAccount || data.virtual_account || data.account || data.data || data;
    }

    if (!src || typeof src !== 'object') return null;

    const accNum  = src.account_number || src.accountNumber || src.account_no || src.accountNo || null;
    const accName = src.account_name || src.accountName || src.name || null;
    const bank    = (src.bank && (src.bank.name || src.bank.slug)) || src.bank_name || src.bankName || (typeof src.bank === 'string' ? src.bank : null);

    return {
        raw: data,
        accountName: accName,
        accountNumber: accNum,
        bankName: bank,
        currency: src.currency || data.currency || 'NGN',
        active: src.active !== undefined ? src.active : (data.active !== undefined ? data.active : null),
        assigned: src.assigned !== undefined ? src.assigned : null,
        id: src.id || src._id || data.id || data._id || null,
        createdAt: src.created_at || src.createdAt || null,
        updatedAt: src.updated_at || src.updatedAt || null,
    };
}

/* ==========================================
   REUSABLE API ENDPOINT METHODS
========================================== */

async function createVirtualAccount() {
    // PDF Spec (Page 1): POST /api/create-virtual-account, no request body required
    const data = await apiRequest('/api/create-virtual-account', {
        method: 'POST'
    });
    return normalizeVirtualAccount(data);
}

async function getVirtualAccount() {
    // PDF Spec (Page 1): GET /api/get-virtual-account with Bearer token
    const data = await apiRequest('/api/get-virtual-account', {
        method: 'GET'
    });
    return normalizeVirtualAccount(data);
}


async function rechargeWallet(amount, reference, currency = 'NGN') {
    if (!amount || isNaN(parseFloat(amount)) || parseFloat(amount) <= 0) {
        throw new Error('Valid recharge amount is required.');
    }
    if (!reference) {
        throw new Error('Transaction reference is required.');
    }
    return await apiRequest('/api/wallet/recharge', {
        method: 'POST',
        body: JSON.stringify({
            amount: parseFloat(amount),
            reference: String(reference).trim(),
            currency: String(currency || 'NGN').toUpperCase().trim()
        })
    });
}

async function getWalletBalance() {
    // PDF Spec (Page 2): GET /api/get-wallet-balance with Bearer token
    return await apiRequest('/api/get-wallet-balance', {
        method: 'GET'
    });
}

async function getTransactions(page = 1, limit = 20, currency = 'NGN') {
    const params = new URLSearchParams({
        page: String(page || 1),
        limit: String(limit || 20),
        currency: currency || 'NGN'
    });
    return await apiRequest(`/api/get-transactions?${params.toString()}`, {
        method: 'GET'
    });
}

async function getCountries() {
    return await apiRequest('/api/countries', {
        method: 'GET'
    });
}

async function getProducts(country) {
    if (!country) throw new Error('Country parameter is required.');
    return await apiRequest(`/api/products/${encodeURIComponent(country)}`, {
        method: 'GET'
    });
}

async function getPrices(country, product = null) {
    if (!country) throw new Error('Country parameter is required.');
    let url = `/api/prices?country=${encodeURIComponent(country)}`;
    if (product) {
        url += `&product=${encodeURIComponent(product)}`;
    }
    return await apiRequest(url, {
        method: 'GET'
    });
}

async function buyActivation(country, product, operator = null, currency = null, extraOptions = {}) {
    if (!country || !product) {
        throw new Error('Both country and product are required to purchase a number.');
    }
    const payload = {
        country: String(country).toLowerCase().trim(),
        product: String(product).toLowerCase().trim()
    };
    // Support either buyActivation(country, product, operator, currency)
    // or buyActivation(country, product, currency) if 3rd arg is currency string like 'NGN' / 'USD'
    if (operator && typeof operator === 'string') {
        const opUpper = operator.toUpperCase().trim();
        if ((opUpper === 'NGN' || opUpper === 'USD') && !currency) {
            currency = opUpper;
            operator = null;
        } else {
            payload.operator = String(operator).trim().toLowerCase();
        }
    }
    if (currency) {
        payload.currency = String(currency).toUpperCase().trim();
    }
    if (extraOptions && typeof extraOptions === 'object') {
        if (extraOptions.expectedPrice !== undefined && extraOptions.expectedPrice !== null) {
            payload.expectedPrice = parseFloat(extraOptions.expectedPrice);
        }
        if (extraOptions.idempotencyKey) {
            payload.idempotencyKey = String(extraOptions.idempotencyKey);
        }
    }
    return await apiRequest('/api/buy/activation', {
        method: 'POST',
        body: JSON.stringify(payload)
    });
}

async function reconcileTransaction(reference) {
    if (!reference) throw new Error('Transaction reference is required.');
    return await apiRequest(`/api/transactions/${encodeURIComponent(String(reference).trim())}/reconcile`, {
        method: 'POST'
    });
}

async function getOrder(orderId) {
    if (!orderId) throw new Error('Order ID is required.');
    return await apiRequest(`/api/order/${encodeURIComponent(orderId)}`, {
        method: 'GET'
    });
}

async function finishOrder(orderId) {
    if (!orderId) throw new Error('Order ID is required.');
    return await apiRequest(`/api/order/${encodeURIComponent(orderId)}/finish`, {
        method: 'POST'
    });
}

async function cancelOrder(orderId) {
    if (!orderId) throw new Error('Order ID is required.');
    return await apiRequest(`/api/order/${encodeURIComponent(orderId)}/cancel`, {
        method: 'POST'
    });
}

async function banOrder(orderId) {
    if (!orderId) throw new Error('Order ID is required.');
    return await apiRequest(`/api/order/${encodeURIComponent(orderId)}/ban`, {
        method: 'POST'
    });
}

async function getUserOrders() {
    try {
        const res = await apiRequest('/api/orders', { method: 'GET' });
        return res?.orders || res?.data || (Array.isArray(res) ? res : []);
    } catch (_) {
        try {
            const fallback = await apiRequest('/api/user/orders', { method: 'GET' });
            return fallback?.orders || fallback?.data || (Array.isArray(fallback) ? fallback : []);
        } catch (_) {
            return [];
        }
    }
}

async function loginUser(identifier, password) {
    let id = identifier;
    let pwd = password;
    if (typeof identifier === 'object' && identifier !== null) {
        id = identifier.identifier || identifier.email || identifier.username;
        pwd = identifier.password !== undefined ? identifier.password : password;
    }
    const cleanId = String(id || '').trim();
    const isEmail = cleanId.includes('@');

    const body = {
        identifier: cleanId,
        password: pwd
    };
    if (isEmail) {
        body.email = cleanId;
    } else {
        body.username = cleanId;
    }

    return await apiRequest('/api/login', {
        method: 'POST',
        body,
        suppressAuthRedirect: true
    });
}

async function signupUser(userData) {
    if (!userData || typeof userData !== 'object') {
        throw new Error('Registration details are required.');
    }
    const cleanUsername = String(userData.username || '').trim();
    const cleanEmail = String(userData.email || '').trim().toLowerCase();
    const cleanPhone = String(userData.phoneNumber || userData.phone || '').trim();
    const cleanFirstName = String(userData.firstName || '').trim();
    const cleanLastName = String(userData.lastName || '').trim();

    const payload = {
        username: cleanUsername,
        email: cleanEmail,
        password: userData.password,
        firstName: cleanFirstName,
        lastName: cleanLastName,
        phoneNumber: cleanPhone
    };

    const ref = userData.referralCode || userData.referral_code;
    if (ref && String(ref).trim()) {
        payload.referralCode = String(ref).trim().toUpperCase();
    }

    return await apiRequest('/api/signup', {
        method: 'POST',
        body: JSON.stringify(payload),
        suppressAuthRedirect: true
    });
}

async function forgotPassword(email) {
    if (!email) throw new Error('Email is required.');
    return await apiRequest('/api/forgot-password', {
        method: 'POST',
        body: JSON.stringify({ email: String(email).trim().toLowerCase() }),
        suppressAuthRedirect: true
    });
}

async function resetPassword(token, newPassword) {
    if (!token) throw new Error('Reset token is required.');
    if (!newPassword) throw new Error('New password is required.');
    const cleanToken = typeof token === 'string' ? token.trim() : token;
    return await apiRequest('/api/reset-password', {
        method: 'POST',
        body: JSON.stringify({
            token: cleanToken,
            password: newPassword
        }),
        suppressAuthRedirect: true
    });
}

/* ==========================================
   REFERRAL SYSTEM INTEGRATION (Section 7)
========================================== */

async function getReferralMe() {
    return await apiRequest('/api/referral/me', {
        method: 'GET'
    });
}

async function getReferralStats() {
    return await getReferralMe();
}

async function validateReferralCode(code) {
    if (!code) throw new Error('Referral code is required.');
    return await apiRequest(`/api/referrals/validate/${encodeURIComponent(String(code).trim().toUpperCase())}`, {
        method: 'GET',
        suppressAuthRedirect: true
    });
}


/* ==========================================
   USER-SPECIFIC NOTIFICATION SYSTEM
========================================== */

function getUserNotificationKey() {
    const session = getSession();
    const id = session?._id || session?.id || session?.email || session?.username;
    if (id) {
        return `primes_notifications_${String(id).toLowerCase().trim()}`;
    }
    return 'primes_notifications_guest';
}

let isNotificationsEndpointAvailable = true;
let lastNotificationsCheckTime = 0;
const NOTIFICATIONS_CHECK_INTERVAL_MS = 60000; // Check once per minute max if unavailable

async function createNotification(notifData) {
    if (!notifData || typeof notifData !== 'object') return null;
    const session = getSession();
    const userKey = session?._id || session?.id || session?.email || session?.username || 'user';
    const userEmail = (session?.email || '').toLowerCase();
    const storageKey = getUserNotificationKey();

    const newNotif = {
        id: 'notif_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6),
        userId: String(userKey),
        userEmail: userEmail,
        title: notifData.title || 'Notification',
        message: notifData.message || '',
        type: notifData.type || 'system',
        createdAt: new Date().toISOString(),
        read: false
    };

    // 1. Attempt backend notification creation (if server endpoint is available)
    if (isNotificationsEndpointAvailable) {
        try {
            await apiRequest('/api/notifications', {
                method: 'POST',
                body: JSON.stringify(newNotif),
                suppressAuthRedirect: true,
                silent: true
            });
        } catch (err) {
            if (err && err.status === 404) {
                isNotificationsEndpointAvailable = false;
            }
        }
    }

    // 2. Persist in user-specific storage
    try {
        let list = [];
        const raw = localStorage.getItem(storageKey);
        if (raw) {
            try { list = JSON.parse(raw); } catch (_) { list = []; }
        }
        if (!Array.isArray(list)) list = [];
        list.unshift(newNotif);
        localStorage.setItem(storageKey, JSON.stringify(list.slice(0, 100)));

        // Dispatch events so dropdown updates immediately in all open pages/tabs
        window.dispatchEvent(new CustomEvent('primes_notification_created', { detail: newNotif }));
        window.dispatchEvent(new CustomEvent('primes_notification_updated', { detail: list }));
    } catch (err) {
        console.warn('[Notifications] Error saving notification:', err);
    }

    return newNotif;
}

async function getNotifications() {
    const session = getSession();
    const userKey = session?._id || session?.id || session?.email || session?.username;
    const userEmail = (session?.email || '').toLowerCase().trim();
    const storageKey = getUserNotificationKey();

    // 1. Query remote backend endpoint if token is present and not currently in backoff
    const token = getAuthToken();
    const now = Date.now();
    const shouldCheckBackend = token && (isNotificationsEndpointAvailable || (now - lastNotificationsCheckTime > NOTIFICATIONS_CHECK_INTERVAL_MS));

    if (shouldCheckBackend) {
        lastNotificationsCheckTime = now;
        try {
            const res = await apiRequest('/api/notifications', {
                method: 'GET',
                suppressAuthRedirect: true,
                silent: true
            });
            isNotificationsEndpointAvailable = true;
            if (res && (res.notifications !== undefined || res.data !== undefined || Array.isArray(res))) {
                const list = Array.isArray(res.notifications) ? res.notifications : (Array.isArray(res.data) ? res.data : (Array.isArray(res) ? res : []));
                const filtered = userKey 
                    ? list.filter(n => (n.userId && String(n.userId) === String(userKey)) || (n.userEmail && n.userEmail.toLowerCase() === userEmail))
                    : list;
                localStorage.setItem(storageKey, JSON.stringify(filtered.slice(0, 100)));
                return filtered;
            }
        } catch (err) {
            if (err && err.status === 404) {
                isNotificationsEndpointAvailable = false;
            }
        }
    }

    // 2. Load user-specific notifications from storage
    try {
        const raw = localStorage.getItem(storageKey);
        if (raw) {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) return parsed;
        }

        // Migration from legacy primes_notifications (strictly matched to user)
        const legacy = JSON.parse(localStorage.getItem('primes_notifications') || '[]');
        if (Array.isArray(legacy) && legacy.length > 0) {
            const filtered = legacy.filter(n => 
                (userEmail && n.userEmail && n.userEmail.toLowerCase() === userEmail) ||
                (userKey && n.userId && String(n.userId) === String(userKey))
            );
            if (filtered.length > 0) {
                localStorage.setItem(storageKey, JSON.stringify(filtered));
                return filtered;
            }
        }
    } catch (_) {}

    return [];
}

async function markAllNotificationsRead() {
    const storageKey = getUserNotificationKey();

    if (isNotificationsEndpointAvailable) {
        try {
            await apiRequest('/api/notifications/read-all', {
                method: 'POST',
                suppressAuthRedirect: true,
                silent: true
            });
        } catch (_) {}
    }

    try {
        const list = await getNotifications();
        list.forEach(n => { n.read = true; });
        localStorage.setItem(storageKey, JSON.stringify(list));
        window.dispatchEvent(new CustomEvent('primes_notification_updated', { detail: list }));
        return list;
    } catch (_) {
        return [];
    }
}

/* ==========================================
   EXPORT TO GLOBAL NAMESPACE
========================================== */
if (typeof window !== "undefined") {
window.API_BASE_URL = API_BASE_URL;
window.apiRequest = apiRequest;
window.getAuthToken = getAuthToken;
window.setAuthToken = setAuthToken;
window.clearAuth = clearAuth;
window.requireAuth = requireAuth;
window.getSession = getSession;
window.setSession = setSession;
window.logout = logout;
window.normalizeVirtualAccount = normalizeVirtualAccount;
window.normalizeWalletBalance = normalizeWalletBalance;
window.getExchangeRate = getExchangeRate;

window.createVirtualAccount = createVirtualAccount;
window.getVirtualAccount = getVirtualAccount;
window.getWalletBalance = getWalletBalance;
window.getTransactions = getTransactions;
window.getCountries = getCountries;
window.getProducts = getProducts;
window.getPrices = getPrices;
window.buyActivation = buyActivation;
window.reconcileTransaction = reconcileTransaction;
window.getOrder = getOrder;
window.getUserOrders = getUserOrders;
window.finishOrder = finishOrder;
window.cancelOrder = cancelOrder;
window.banOrder = banOrder;
window.loginUser = loginUser;
window.login = loginUser;
window.signupUser = signupUser;
window.signup = signupUser;
window.forgotPassword = forgotPassword;
window.resetPassword = resetPassword;
window.getReferralMe = getReferralMe;
window.getReferralStats = getReferralStats;
window.validateReferralCode = validateReferralCode;
window.getNotifications = getNotifications;
window.createNotification = createNotification;
window.markAllNotificationsRead = markAllNotificationsRead;
window.getUserNotificationKey = getUserNotificationKey;

window.NuraAPI = {
    BASE_URL: API_BASE_URL,
    API_URL: API_URL,
    buildApiUrl: buildApiUrl,
    buildAdminUrl: buildAdminUrl,
    request: apiRequest,
    apiRequest,
    getAuthToken,
    setAuthToken,
    clearAuth,
    requireAuth,
    getSession,
    setSession,
    logout,
    getExchangeRate,
    normalizeVirtualAccount,
    normalizeWalletBalance,
    createVirtualAccount,
    getVirtualAccount,
    getWalletBalance,
    getTransactions,
    getCountries,
    getProducts,
    getPrices,
    buyActivation,
    getOrder,
    finishOrder,
    cancelOrder,
    banOrder,
    getNotifications,
    createNotification,
    markAllNotificationsRead,
    getUserNotificationKey,
    login: loginUser,
    loginUser,
    signup: signupUser,
    signupUser,
    forgotPassword,
    resetPassword,
    getReferralMe,
    getReferralStats,
    validateReferralCode
};

}

/* ======================================================================
   NURASMS ADMIN API CLIENT (Specification: NuraSMS Admin API v1)
   Base URL: /api/admin
   Centralized Admin API layer strictly adhering to the API specification.
====================================================================== */

const ADMIN_API_BASE = (function() {
    const cleanBase = API_BASE_URL.replace(/\/+$/, '');
    return cleanBase.endsWith('/api') ? `${cleanBase}/admin` : `${cleanBase}/api/admin`;
})();

function getAdminAuthToken() {
    return localStorage.getItem('primes_admin_token') || null;
}

function setAdminAuthToken(token) {
    if (token) localStorage.setItem('primes_admin_token', token);
}

function clearAdminAuthToken() {
    localStorage.removeItem('primes_admin_token');
    localStorage.removeItem('primes_admin_session');
}

function buildAdminUrl(endpoint) {
    if (!endpoint) return ADMIN_API_BASE;
    if (endpoint.startsWith('http://') || endpoint.startsWith('https://')) {
        return endpoint;
    }
    const clean = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
    if (clean.startsWith('/api/admin/')) {
        return `${ADMIN_API_BASE}${clean.slice(10)}`;
    }
    if (clean === '/api/admin') {
        return ADMIN_API_BASE;
    }
    if (clean.startsWith('/admin/')) {
        return `${ADMIN_API_BASE}${clean.slice(6)}`;
    }
    if (clean === '/admin') {
        return ADMIN_API_BASE;
    }
    return `${ADMIN_API_BASE}${clean}`;
}

async function adminApiRequest(endpoint, options = {}) {
    const method = (options.method || 'GET').toUpperCase();
    const url = buildAdminUrl(endpoint);
    const token = getAdminAuthToken();
    const headers = {
        'Accept': 'application/json'
    };

    let bodyPayload = options.body;
    if (bodyPayload && typeof bodyPayload === 'object' && !(bodyPayload instanceof FormData)) {
        bodyPayload = JSON.stringify(bodyPayload);
        headers['Content-Type'] = 'application/json';
    } else if (bodyPayload && typeof bodyPayload === 'string') {
        if (!headers['Content-Type']) headers['Content-Type'] = 'application/json';
    }

    const isAdminAuthRoute = url.endsWith('/auth/login') || url.endsWith('/auth/register');
    if (token && !isAdminAuthRoute) {
        headers['Authorization'] = `Bearer ${token}`;
    }

    if (options.headers) {
        Object.assign(headers, options.headers);
    }

    const fetchOptions = { ...options, method, headers, body: bodyPayload };
    delete fetchOptions.suppressAuthRedirect;

    console.log(`[Admin API Request] ${method} ${url}`);

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    fetchOptions.signal = controller.signal;

    let response;
    try {
        response = await fetch(url, fetchOptions);
    } catch (networkErr) {
        clearTimeout(timeoutId);
        let errMsg = 'Network error. Unable to connect to Admin API. Please check your connection.';
        if (networkErr.name === 'AbortError') {
            errMsg = `Admin API timed out (> ${REQUEST_TIMEOUT_MS / 1000}s).`;
        } else if (networkErr.message) {
            errMsg = `Admin API Network Error: ${networkErr.message}`;
        }
        const err = new Error(errMsg);
        err.status = 0;
        err.endpoint = url;
        err.method = method;
        err.isNetworkError = true;
        console.error(`[Admin API Error] 0 ${method} ${url}:`, errMsg);
        throw err;
    }
    clearTimeout(timeoutId);

    console.log(`[Admin API Response] ${response.status} ${method} ${url}`);

    let data = null;
    let responseText = '';
    try {
        responseText = await response.text();
        if (responseText) {
            try {
                data = JSON.parse(responseText);
            } catch (_) {
                data = null;
            }
        }
    } catch (_) {
        data = null;
    }

    if (!response.ok) {
        let errorMsg = data?.message || data?.error || data?.msg || data?.details;
        if (!errorMsg && responseText) {
            const cleanText = responseText.replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
                                          .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
                                          .replace(/<[^>]+>/g, ' ')
                                          .replace(/\s+/g, ' ')
                                          .trim();
            if (cleanText && cleanText.length < 200 && !cleanText.toLowerCase().includes('cannot post') && !cleanText.toLowerCase().includes('cannot get')) {
                errorMsg = cleanText;
            }
        }

        if (!errorMsg) {
            switch (response.status) {
                case 400:
                    errorMsg = 'Bad request. Please verify your submitted parameters.';
                    break;
                case 401:
                    errorMsg = 'Admin authentication expired or invalid. Please sign in again.';
                    break;
                case 403:
                    errorMsg = 'Access forbidden. Administrator privileges required.';
                    break;
                case 404:
                    errorMsg = `Admin endpoint not found on server (404: ${method} ${url.replace(API_BASE_URL, '')}). The backend service needs to be updated with the latest routes.`;
                    break;
                case 409:
                    errorMsg = 'Conflict occurred. Please refresh and try again.';
                    break;
                case 422:
                    errorMsg = 'Validation failed. Please verify the submitted data.';
                    break;
                case 429:
                    errorMsg = 'Rate limit reached. Please wait a moment and try again.';
                    break;
                case 500:
                default:
                    errorMsg = response.status >= 500
                        ? `Server error (${response.status}). Please try again later.`
                        : `Admin API request failed with status ${response.status}`;
                    break;
            }
        }

        const err = new Error(errorMsg);
        err.status = response.status;
        err.endpoint = url;
        err.method = method;
        err.data = data;
        err.rawText = responseText;

        if (response.status === 401 && !options.suppressAuthRedirect) {
            clearAdminAuthToken();
            window.dispatchEvent(new CustomEvent('admin_auth_expired', { detail: { message: errorMsg } }));
        }

        console.error(`[Admin API Error] ${response.status} ${method} ${url}:`, errorMsg);
        throw err;
    }

    return data;
}

// ── Admin Authentication (PDF Page 1) ──
async function adminRegisterApi({ name, email, password, role, setupKey } = {}) {
    const headers = {};
    if (setupKey) {
        headers['x-admin-setup-key'] = setupKey;
    }
    const body = { name, email, password };
    if (role) body.role = role;
    return await adminApiRequest('/auth/register', {
        method: 'POST',
        headers,
        body
    });
}

async function adminLoginApi(email, password) {
    const res = await adminApiRequest('/auth/login', {
        method: 'POST',
        body: { email, password }
    });
    const token = res?.token || res?.accessToken || res?.data?.token;
    if (token) {
        setAdminAuthToken(token);
    }
    return res;
}

async function adminGetProfileApi() {
    return await adminApiRequest('/auth/me');
}

async function adminLogoutApi() {
    try {
        await adminApiRequest('/auth/logout', { method: 'POST' });
    } finally {
        clearAdminAuthToken();
    }
}

// ── Admin Dashboard Statistics (PDF Page 2) ──
async function adminGetDashboardStats() {
    return await adminApiRequest('/dashboard/stats');
}

// ── Admin User Management (PDF Page 2-3) ──
async function adminGetUsers(params = {}) {
    const q = new URLSearchParams();
    if (params.page !== undefined && params.page !== null) q.set('page', params.page);
    if (params.limit !== undefined && params.limit !== null) q.set('limit', params.limit);
    if (params.search) q.set('search', params.search);
    if (params.isSuspended !== undefined && params.isSuspended !== null && params.isSuspended !== '') {
        q.set('isSuspended', String(params.isSuspended));
    }
    const qs = q.toString() ? `?${q.toString()}` : '';
    return await adminApiRequest(`/users${qs}`);
}

async function adminGetUser(id) {
    if (!id) throw new Error('User ID is required');
    return await adminApiRequest(`/users/${encodeURIComponent(id)}`);
}

async function adminUpdateUser(id, body = {}) {
    if (!id) throw new Error('User ID is required');
    const payload = {};
    if (body.firstName !== undefined) payload.firstName = body.firstName;
    if (body.lastName !== undefined) payload.lastName = body.lastName;
    if (body.email !== undefined) payload.email = body.email;
    if (body.phoneNumber !== undefined) payload.phoneNumber = body.phoneNumber;
    if (body.username !== undefined) payload.username = body.username;

    return await adminApiRequest(`/users/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: payload
    });
}

async function adminSuspendUser(id, reason = '') {
    if (!id) throw new Error('User ID is required');
    const body = reason ? { reason } : {};
    return await adminApiRequest(`/users/${encodeURIComponent(id)}/suspend`, {
        method: 'POST',
        body
    });
}

async function adminUnsuspendUser(id) {
    if (!id) throw new Error('User ID is required');
    return await adminApiRequest(`/users/${encodeURIComponent(id)}/unsuspend`, {
        method: 'POST'
    });
}

// ── Admin Wallets Management (PDF Page 3-4) ──
async function adminGetWallets(params = {}) {
    const q = new URLSearchParams();
    if (params.page !== undefined && params.page !== null) q.set('page', params.page);
    if (params.limit !== undefined && params.limit !== null) q.set('limit', params.limit);
    if (params.isFrozen !== undefined && params.isFrozen !== null && params.isFrozen !== '') {
        q.set('isFrozen', String(params.isFrozen));
    }
    const qs = q.toString() ? `?${q.toString()}` : '';
    return await adminApiRequest(`/wallets${qs}`);
}

async function adminGetUserWallet(userId) {
    if (!userId) throw new Error('User ID is required');
    return await adminApiRequest(`/wallets/${encodeURIComponent(userId)}`);
}

async function adminCreditWallet(userId, amount, reason = 'Admin credit') {
    if (!userId) throw new Error('User ID is required');
    const numAmount = Number(amount);
    if (isNaN(numAmount) || numAmount <= 0) throw new Error('Valid credit amount is required');
    return await adminApiRequest(`/wallets/${encodeURIComponent(userId)}/credit`, {
        method: 'POST',
        body: { amount: numAmount, reason: reason || 'Admin wallet credit' }
    });
}

async function adminDebitWallet(userId, amount, reason = 'Admin debit') {
    if (!userId) throw new Error('User ID is required');
    const numAmount = Number(amount);
    if (isNaN(numAmount) || numAmount <= 0) throw new Error('Valid debit amount is required');
    return await adminApiRequest(`/wallets/${encodeURIComponent(userId)}/debit`, {
        method: 'POST',
        body: { amount: numAmount, reason: reason || 'Admin wallet debit' }
    });
}

async function adminFreezeWallet(userId) {
    if (!userId) throw new Error('User ID is required');
    return await adminApiRequest(`/wallets/${encodeURIComponent(userId)}/freeze`, {
        method: 'POST'
    });
}

async function adminUnfreezeWallet(userId) {
    if (!userId) throw new Error('User ID is required');
    return await adminApiRequest(`/wallets/${encodeURIComponent(userId)}/unfreeze`, {
        method: 'POST'
    });
}

// ── Admin Transactions (PDF Page 4-5) ──
async function adminGetTransactions(params = {}) {
    const q = new URLSearchParams();
    if (params.page !== undefined && params.page !== null) q.set('page', params.page);
    if (params.limit !== undefined && params.limit !== null) q.set('limit', params.limit);
    if (params.user) q.set('user', params.user);
    if (params.type) q.set('type', params.type);
    if (params.status) q.set('status', params.status);
    if (params.from) q.set('from', params.from);
    if (params.to) q.set('to', params.to);
    const qs = q.toString() ? `?${q.toString()}` : '';
    return await adminApiRequest(`/transactions${qs}`);
}

async function adminGetTransaction(id) {
    if (!id) throw new Error('Transaction ID is required');
    return await adminApiRequest(`/transactions/${encodeURIComponent(id)}`);
}

async function adminUpdateTransactionStatus(id, status) {
    if (!id) throw new Error('Transaction ID is required');
    return await adminApiRequest(`/transactions/${encodeURIComponent(id)}/status`, {
        method: 'PATCH',
        body: { status }
    });
}

// ── Admin Virtual Accounts (PDF Page 5) ──
async function adminGetVirtualAccounts(params = {}) {
    const q = new URLSearchParams();
    if (params.page !== undefined && params.page !== null) q.set('page', params.page);
    if (params.limit !== undefined && params.limit !== null) q.set('limit', params.limit);
    const qs = q.toString() ? `?${q.toString()}` : '';
    return await adminApiRequest(`/virtual-accounts${qs}`);
}

async function adminGetUserVirtualAccount(userId) {
    if (!userId) throw new Error('User ID is required');
    return await adminApiRequest(`/virtual-accounts/${encodeURIComponent(userId)}`);
}

// ── Admin 5SIM Orders Management (PDF Pages 6-7) ──
async function adminGetFivesimOrders(params = {}) {
    const q = new URLSearchParams();
    if (params.page !== undefined && params.page !== null) q.set('page', params.page);
    if (params.limit !== undefined && params.limit !== null) q.set('limit', params.limit);
    if (params.user) q.set('user', params.user);
    if (params.country) q.set('country', params.country);
    if (params.product) q.set('product', params.product);
    if (params.search) q.set('search', params.search);
    const qs = q.toString() ? ('?' + q.toString()) : '';
    return await adminApiRequest('/fivesim/orders' + qs);
}

async function adminGetFivesimOrder(orderId) {
    if (!orderId) throw new Error('5sim order ID is required');
    return await adminApiRequest('/fivesim/orders/' + encodeURIComponent(orderId));
}

// ── Admin Orders & Virtual Numbers Auditing ──
async function adminGetOrders(params = {}) {
    try {
        const fivesimRes = await adminGetFivesimOrders(params);
        if (fivesimRes && (fivesimRes.data || fivesimRes.orders)) {
            return {
                orders: fivesimRes.data || fivesimRes.orders,
                data: fivesimRes.data || fivesimRes.orders,
                pagination: fivesimRes.pagination
            };
        }
        return fivesimRes;
    } catch (_) {
        const q = new URLSearchParams();
        if (params.page !== undefined && params.page !== null) q.set('page', params.page);
        if (params.limit !== undefined && params.limit !== null) q.set('limit', params.limit);
        if (params.status) q.set('status', params.status);
        if (params.search) q.set('search', params.search);
        if (params.country) q.set('country', params.country);
        if (params.operator) q.set('operator', params.operator);
        if (params.from) q.set('from', params.from);
        if (params.to) q.set('to', params.to);
        const qs = q.toString() ? ('?' + q.toString()) : '';
        return await adminApiRequest('/orders' + qs);
    }
}

async function adminGetOrder(orderId) {
    if (!orderId) throw new Error('Order ID is required');
    try {
        const res = await adminGetFivesimOrder(orderId);
        return res?.order || res?.data || res;
    } catch (_) {
        return await adminApiRequest('/orders/' + encodeURIComponent(orderId));
    }
}

async function adminGetOrderStats() {
    return await adminApiRequest('/orders/stats');
}

// ── Announcement Storage System (Application State) ──
async function fetchActiveAnnouncementFromApi() {
    try {
        const raw = localStorage.getItem('primes_active_announcement') || localStorage.getItem('global_announcement');
        if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed && (parsed.title || parsed.message || parsed.content) && parsed.active !== false) {
                return parsed;
            }
        }
    } catch (_) {}

    return null;
}

async function publishAnnouncementToApi(announcementPayload) {
    if (!announcementPayload) return null;

    if (announcementPayload.active !== false) {
        try {
            localStorage.setItem('primes_active_announcement', JSON.stringify(announcementPayload));
            localStorage.setItem('global_announcement', JSON.stringify(announcementPayload));
        } catch (_) {}
    } else {
        try {
            localStorage.removeItem('primes_active_announcement');
            const rawG = localStorage.getItem('global_announcement');
            if (rawG) {
                const g = JSON.parse(rawG);
                if (g.id === announcementPayload.id) {
                    localStorage.removeItem('global_announcement');
                }
            }
        } catch (_) {}
    }

    try {
        const list = JSON.parse(localStorage.getItem('primes_announcements') || '[]');
        const idx = list.findIndex(a => a.id === announcementPayload.id);
        if (idx !== -1) {
            list[idx] = { ...list[idx], ...announcementPayload };
        } else {
            list.unshift(announcementPayload);
        }
        localStorage.setItem('primes_announcements', JSON.stringify(list));
    } catch (_) {}

    return announcementPayload;
}

// ── Centralized Admin API Client (Section 33) ──
const adminApi = {
    BASE_URL: ADMIN_API_BASE,
    request: adminApiRequest,
    getToken: getAdminAuthToken,
    setToken: setAdminAuthToken,
    clearToken: clearAdminAuthToken,

    // Authentication (PDF Page 1)
    register: adminRegisterApi,
    login: adminLoginApi,
    me: adminGetProfileApi,
    logout: adminLogoutApi,

    // Dashboard (PDF Page 2)
    getDashboardStats: adminGetDashboardStats,

    // Users (PDF Page 2-3)
    getUsers: adminGetUsers,
    getUser: adminGetUser,
    updateUser: adminUpdateUser,
    suspendUser: adminSuspendUser,
    unsuspendUser: adminUnsuspendUser,

    // Wallets (PDF Page 3-4)
    getWallets: adminGetWallets,
    getWallet: adminGetUserWallet,
    creditWallet: adminCreditWallet,
    debitWallet: adminDebitWallet,
    freezeWallet: adminFreezeWallet,
    unfreezeWallet: adminUnfreezeWallet,

    // Transactions (PDF Page 4-5)
    getTransactions: adminGetTransactions,
    getTransaction: adminGetTransaction,
    updateTransactionStatus: adminUpdateTransactionStatus,

    // Virtual Accounts (PDF Page 5)
    getVirtualAccounts: adminGetVirtualAccounts,
    getUserVirtualAccount: adminGetUserVirtualAccount,

    // Orders & Virtual Numbers Auditing (5SIM Orders PDF Pages 6-7)
    getFivesimOrders: adminGetFivesimOrders,
    getFivesimOrder: adminGetFivesimOrder,
    getOrders: adminGetOrders,
    getOrder: adminGetOrder,
    getOrderStats: adminGetOrderStats
};

// Global exports
if (typeof window !== "undefined") {
window.ADMIN_API_BASE                 = ADMIN_API_BASE;
window.buildAdminUrl                  = buildAdminUrl;
window.adminApi                       = adminApi;
window.getAdminAuthToken              = getAdminAuthToken;
window.setAdminAuthToken              = setAdminAuthToken;
window.clearAdminAuthToken            = clearAdminAuthToken;
window.adminApiRequest                = adminApiRequest;
window.adminRegisterApi               = adminRegisterApi;
window.adminLoginApi                  = adminLoginApi;
window.adminGetProfileApi             = adminGetProfileApi;
window.adminLogoutApi                 = adminLogoutApi;
window.adminGetDashboardStats         = adminGetDashboardStats;
window.adminGetUsers                  = adminGetUsers;
window.adminGetUser                   = adminGetUser;
window.adminUpdateUser                = adminUpdateUser;
window.adminSuspendUser               = adminSuspendUser;
window.adminUnsuspendUser             = adminUnsuspendUser;
window.adminGetWallets                = adminGetWallets;
window.adminGetUserWallet             = adminGetUserWallet;
window.adminCreditWallet              = adminCreditWallet;
window.adminDebitWallet               = adminDebitWallet;
window.adminFreezeWallet              = adminFreezeWallet;
window.adminUnfreezeWallet            = adminUnfreezeWallet;
window.adminGetTransactions           = adminGetTransactions;
window.adminGetTransaction            = adminGetTransaction;
window.adminUpdateTransactionStatus   = adminUpdateTransactionStatus;
window.adminGetVirtualAccounts        = adminGetVirtualAccounts;
window.adminGetUserVirtualAccount     = adminGetUserVirtualAccount;
window.adminGetFivesimOrders          = adminGetFivesimOrders;
window.adminGetFivesimOrder           = adminGetFivesimOrder;
window.adminGetOrders                 = adminGetOrders;
window.adminGetOrder                  = adminGetOrder;
window.adminGetOrderStats             = adminGetOrderStats;
window.fetchActiveAnnouncementFromApi = fetchActiveAnnouncementFromApi;
window.publishAnnouncementToApi       = publishAnnouncementToApi;
window.isAdmin                        = isAdmin;
}


if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        API_BASE_URL,
        API_URL,
        ADMIN_API_BASE,
        buildApiUrl,
        buildAdminUrl,
        apiRequest,
        adminApiRequest
    };
}

if (typeof window !== 'undefined') {
    window.rechargeWallet = typeof rechargeWallet === 'function' ? rechargeWallet : undefined;
}
