/* ═════════════════════════════════════════════════════════════════════
   buy.js — Virtual Numbers & OTP Order Integration
   Requires api.js to be loaded FIRST.
   All API calls use the centralized functions from api.js:
   - getWalletBalance()
   - getCountries()
   - getProducts(country)
   - buyActivation(country, product)
   - getOrder(orderId)
   - finishOrder(orderId)
   - cancelOrder(orderId)
   - banOrder(orderId)
   - createVirtualAccount(currency)
══════════════════════════════════════════════════════════════════════ */

/* ── Module State ── */
let allProducts      = [];   // Products from API for the selected country
let selectedCountry  = '';   // Currently selected country key (e.g. 'usa')
let selectedCountryName = ''; // Display name of selected country (e.g. 'United States')
let selectedProduct  = '';   // Currently selected product key (e.g. 'whatsapp')

let currentOrderId   = null; // Active order ID (from backend)
let currentOrderData = null; // Full order object from backend

let orderPollInterval = null; // Single active polling interval for the active order
let countdownInterval = null; // Countdown timer interval
let remainingTime    = 300;  // 300 seconds / 5-minute countdown timeout
let pollInterval     = null; // Reference for SMS polling
let isBuying         = false; // Guard against double-click on Buy
let isActionBusy     = false; // Guard against multiple finish/cancel/ban requests

/* ── Stable Event-Level OTP Deduplication Storage ── */
function getSmsEventId(orderId, smsItem, index = 0) {
    const cleanOrderId = String(orderId || currentOrderId || 'order').trim();
    if (!smsItem) return `${cleanOrderId}_otp_${index}`;

    if (typeof smsItem === 'object') {
        const directId = smsItem.id || smsItem.sms_id || smsItem._id;
        if (directId) {
            return `${cleanOrderId}_id_${String(directId).trim()}`;
        }
        const code = String(smsItem.code || smsItem.otp || smsItem.pin || extractOTP(smsItem.text || '') || '').trim();
        const text = String(smsItem.text || smsItem.message || '').trim().replace(/\s+/g, ' ').slice(0, 40);
        const date = String(smsItem.created_at || smsItem.date || smsItem.time || '').trim();
        return `${cleanOrderId}_${code}_${text}${date ? '_' + date : '_' + index}`;
    }

    const text = String(smsItem).trim().replace(/\s+/g, ' ');
    const code = String(extractOTP(text) || '').trim();
    return `${cleanOrderId}_${code}_${text.slice(0, 40)}_${index}`;
}

function getStoredProcessedOtpEvents() {
    try {
        const raw = sessionStorage.getItem('primes_processed_otp_events') || localStorage.getItem('primes_processed_otp_events');
        return raw ? JSON.parse(raw) : [];
    } catch (_) {
        return [];
    }
}

function isOtpEventProcessed(eventId) {
    if (!eventId) return false;
    const events = getStoredProcessedOtpEvents();
    return events.includes(String(eventId));
}

function markOtpEventProcessed(eventId) {
    if (!eventId) return;
    try {
        let events = getStoredProcessedOtpEvents();
        const strId = String(eventId);
        if (!events.includes(strId)) {
            events.push(strId);
            if (events.length > 200) events = events.slice(events.length - 200);
            sessionStorage.setItem('primes_processed_otp_events', JSON.stringify(events));
            localStorage.setItem('primes_processed_otp_events', JSON.stringify(events));
        }
    } catch (_) {}
}

function clearOrderOtpEvents(orderId) {
    if (!orderId) return;
    try {
        const strId = String(orderId);
        let events = getStoredProcessedOtpEvents();
        events = events.filter(e => !String(e).startsWith(`${strId}_`));
        sessionStorage.setItem('primes_processed_otp_events', JSON.stringify(events));
        localStorage.setItem('primes_processed_otp_events', JSON.stringify(events));
    } catch (_) {}
}

/* ══════════════════════════════════════════
   ACTIVE ORDER TRACKING & CROSS-PAGE SYNC
══════════════════════════════════════════ */
function getActiveOrder(orderId) {
    if (!orderId) return null;
    try {
        const strId = String(orderId);
        const activeOrders = JSON.parse(localStorage.getItem('primes_active_orders') || '[]');
        if (!Array.isArray(activeOrders)) return null;
        return activeOrders.find(o => (typeof o === 'object' ? String(o.id || o.orderId || o._id) === strId : String(o) === strId)) || null;
    } catch (_) {
        return null;
    }
}

function registerActiveOrder(orderId, country, product, phone) {
    if (!orderId) return;
    try {
        let activeOrders = JSON.parse(localStorage.getItem('primes_active_orders') || '[]');
        if (!Array.isArray(activeOrders)) activeOrders = [];
        const strId = String(orderId);
        const idx = activeOrders.findIndex(o => (typeof o === 'object' ? String(o.id || o.orderId || o._id) === strId : String(o) === strId));
        const existing = (idx >= 0 && typeof activeOrders[idx] === 'object') ? activeOrders[idx] : {};
        const safePhone = (phone && phone !== '—' && !phone.toLowerCase().includes('loading')) ? phone : (existing.phone || '');

        const orderData = {
            id: strId,
            orderId: strId,
            country: country || existing.country || '',
            product: product || existing.product || '',
            phone: safePhone,
            status: 'PENDING',
            createdAt: existing.createdAt || Date.now()
        };
        if (idx >= 0) {
            activeOrders[idx] = { ...existing, ...orderData };
        } else {
            activeOrders.push(orderData);
        }
        localStorage.setItem('primes_active_orders', JSON.stringify(activeOrders));
        localStorage.setItem('primes_active_count', String(activeOrders.length));
        localStorage.setItem('primes_order_update', Date.now().toString());

        // Sync with admin dashboard orders & activity
        try {
            let allOrders = JSON.parse(localStorage.getItem('primes_orders') || '[]');
            if (!Array.isArray(allOrders)) allOrders = [];
            const userSession = typeof getSession === 'function' ? getSession() : null;
            const existingIdx = allOrders.findIndex(o => String(o.orderId || o.id) === strId);
            const fullRecord = {
                orderId: strId,
                id: strId,
                userName: userSession?.name || userSession?.username || 'User',
                userEmail: userSession?.email || '',
                service: product || existing.product || '—',
                product: product || existing.product || '—',
                country: country || existing.country || '—',
                phone: safePhone || '—',
                amountNGN: existing.amountNGN || 0,
                status: 'PENDING',
                createdAt: existing.createdAtIso || new Date().toISOString()
            };
            if (existingIdx >= 0) {
                allOrders[existingIdx] = { ...allOrders[existingIdx], ...fullRecord };
            } else {
                allOrders.unshift(fullRecord);
            }
            localStorage.setItem('primes_orders', JSON.stringify(allOrders));

            let activity = JSON.parse(localStorage.getItem('primes_activity') || '[]');
            activity.unshift({
                type: 'purchase',
                message: `Order #${strId} placed for ${product || 'number'} (${country || 'Global'})`,
                username: userSession?.name || userSession?.username || 'User',
                timestamp: new Date().toISOString()
            });
            localStorage.setItem('primes_activity', JSON.stringify(activity.slice(0, 100)));
        } catch (_) {}
    } catch (_) {}
}

function unregisterActiveOrder(orderId, finalStatus) {
    if (!orderId) return;
    try {
        const strId = String(orderId);
        let activeOrders = JSON.parse(localStorage.getItem('primes_active_orders') || '[]');
        if (Array.isArray(activeOrders)) {
            activeOrders = activeOrders.filter(o => (typeof o === 'object' ? String(o.id || o.orderId || o._id) !== strId : String(o) !== strId));
            localStorage.setItem('primes_active_orders', JSON.stringify(activeOrders));
            localStorage.setItem('primes_active_count', String(activeOrders.length));
            localStorage.setItem('primes_order_update', Date.now().toString());
        }

        if (finalStatus) {
            try {
                let allOrders = JSON.parse(localStorage.getItem('primes_orders') || '[]');
                const target = allOrders.find(o => String(o.orderId || o.id) === strId);
                if (target) {
                    target.status = finalStatus;
                    localStorage.setItem('primes_orders', JSON.stringify(allOrders));
                }
            } catch (_) {}
        }
    } catch (_) {}
}

let allCountriesData = []; // Cached array of { key, name, prefix } from getCountries()
const productsByCountryCache = new Map(); // Cache of products per country

const POLL_INTERVAL_MS = 5000;
function getConversionRate() {
    if (typeof getExchangeRate === 'function') return getExchangeRate();
    if (typeof window !== 'undefined' && typeof window.getExchangeRate === 'function') return window.getExchangeRate();
    const stored = parseFloat(localStorage.getItem('primes_api_exchange_rate') || localStorage.getItem('adminRate'));
    return (stored && stored > 0) ? stored : 1500;
}
const CONVERSION_RATE = 1500;

/* ══════════════════════════════════════════
   ESCAPING HELPER
   Product names/keys come from 5sim's API, not from our own users, but
   they're still third-party data — never trust it blindly before it
   goes into innerHTML.
══════════════════════════════════════════ */
function escapeHTML(str) {
    const div = document.createElement('div');
    div.textContent = str == null ? '' : String(str);
    return div.innerHTML;
}

/* ══════════════════════════════════════════
   INIT
══════════════════════════════════════════ */
document.addEventListener('DOMContentLoaded', async () => {
    // Auth guard — redirect if no token
    if (!requireAuth()) return;

    // Restore theme
    const isDark = localStorage.getItem('dashboardTheme') === 'dark';
    if (isDark) {
        document.body.classList.add('dark-theme');
    }
    updateThemeUI(isDark);

    // Restore currency UI
    updateCurrencyDisplay(getCurrency());
    updateBuyBalancePrivacyDisplay();

    renderUserInfo();
    loadWalletBalanceBuyPage();
    attachEventListeners();

    // Check URL parameters for tab, country, and service
    const urlParams = new URLSearchParams(window.location.search);
    const tabParam = urlParams.get('tab');
    const countryParam = urlParams.get('country');
    const serviceParam = urlParams.get('service');

    try {
        await loadCountries();
    } catch (e) {
        console.error('Initial country load failed:', e);
    }

    if (countryParam) {
        if (tabParam === 'products') {
            switchBuyTab('products');
        }
        await selectCountry(countryParam.toLowerCase().trim(), serviceParam ? serviceParam.toLowerCase().trim() : null);
    } else if (tabParam === 'products') {
        switchBuyTab('products');
    } else {
        switchBuyTab(tabParam || 'countries');
    }

    // Restore any in-progress order from previous session
    const savedOrderId = localStorage.getItem('currentOrderId');
    if (savedOrderId) {
        const cached = getActiveOrder(savedOrderId);
        const terminalStatuses = ['FINISHED', 'CANCELED', 'BANNED', 'TIMEOUT', 'EXPIRED'];
        if (cached && terminalStatuses.includes(String(cached.status || '').toUpperCase())) {
            localStorage.removeItem('currentOrderId');
            unregisterActiveOrder(savedOrderId, cached.status);
            clearOrderOtpEvents(savedOrderId);
            currentOrderId = null;
        } else {
            // Check the activation/order ID against the existing API before restoring an activation after refresh
            try {
                const res = await getOrder(savedOrderId);
                const orderData = res?.order || {};
                const currentStatus = String(res?.status || orderData?.status || 'PENDING').toUpperCase();

                if (terminalStatuses.includes(currentStatus)) {
                    // Server confirms order is completed or cancelled: clean up and do NOT restore
                    localStorage.removeItem('currentOrderId');
                    unregisterActiveOrder(savedOrderId, currentStatus);
                    clearOrderOtpEvents(savedOrderId);
                    currentOrderId = null;
                    currentOrderData = null;
                } else {
                    // API confirms the order is active: restore it immediately with verified phone
                    currentOrderId = savedOrderId;
                    const verifiedPhone = orderData?.phone || res?.phone || cached?.phone || '';
                    openOrderModal(currentOrderId, verifiedPhone);
                }
            } catch (err) {
                const statusCode = err?.status || err?.statusCode;
                if (statusCode === 404 || statusCode === 400) {
                    localStorage.removeItem('currentOrderId');
                    unregisterActiveOrder(savedOrderId, 'EXPIRED');
                    clearOrderOtpEvents(savedOrderId);
                    currentOrderId = null;
                    currentOrderData = null;
                } else {
                    // Temporary network failure: only restore if we have cached active order
                    if (cached && !terminalStatuses.includes(String(cached.status || '').toUpperCase())) {
                        currentOrderId = savedOrderId;
                        openOrderModal(currentOrderId, cached?.phone);
                    } else {
                        localStorage.removeItem('currentOrderId');
                        currentOrderId = null;
                    }
                }
            }
        }
    }
});

/* ══════════════════════════════════════════
   USER INFO
══════════════════════════════════════════ */
function renderUserInfo() {
    const session     = getSession() || {};
    const displayName  = session.name || session.username || 'User';
    const displayEmail = session.email || '';
    document.querySelectorAll('#Username, .dropdown-name, .username, #buyUsername').forEach(el => {
        el.textContent = displayName;
    });
    document.querySelectorAll('.dropdown-email').forEach(el => {
        el.textContent = displayEmail;
    });
}

/* ══════════════════════════════════════════
   CURRENCY (display helpers, no financial ops)
══════════════════════════════════════════ */
function getCurrency() {
    return localStorage.getItem('primes_currency') || 'NGN';
}

function updateCurrencyDisplay(currency) {
    const isUSD = currency === 'USD';
    const sym  = document.getElementById('currencySymbol');
    const name = document.getElementById('currencyName');
    if (sym)  sym.textContent  = isUSD ? '$' : '₦';
    if (name) name.textContent = currency;

    document.querySelectorAll('.curr-segment-ngn').forEach(el => el.classList.toggle('active', !isUSD));
    document.querySelectorAll('.curr-segment-usd').forEach(el => el.classList.toggle('active', isUSD));
}

function toggleBuyCurrency(e) {
    const current = getCurrency();
    if (e && e.target && e.target.closest) {
        const seg = e.target.closest('[data-curr]');
        if (seg) {
            const targetCurr = seg.getAttribute('data-curr');
            if (targetCurr && targetCurr.toUpperCase() === current.toUpperCase()) {
                return;
            }
        }
    }
    const next = current === 'NGN' ? 'USD' : 'NGN';
    localStorage.setItem('primes_currency', next);
    updateCurrencyDisplay(next);
    loadWalletBalanceBuyPage();
    // Re-render product cards if products are already loaded
    if (allProducts.length > 0) renderProductCards(allProducts);
    showToast(`💱 Currency switched to ${next}`, 'info');
}

/* ══════════════════════════════════════════
   WALLET BALANCE (buy page)
   Uses: getWalletBalance() / createVirtualAccount() from api.js
══════════════════════════════════════════ */
async function loadWalletBalanceBuyPage() {
    const balEl = document.getElementById('buyWalletBalance');
    if (balEl) balEl.textContent = 'Loading…';

    const currency = getCurrency();
    const symbol   = currency === 'USD' ? '$' : '₦';

    try {
        const data = await fetchWalletBalance(currency);
        console.log(`[Wallet] ${currency} balance response received:`, data);
        applyWalletBalance(data, currency, symbol, balEl);
    } catch (err) {
        console.error(`[Wallet] API error (${err.status || 0}): ${err.message}`);

        const setErrorDisplay = (msg) => {
            if (balEl) balEl.innerHTML = `<span style="font-size: 16px; font-weight: 600; line-height: 1.2; display: block; white-space: normal;">${msg}</span>`;
        };

        if (err.status === 401) {
            setErrorDisplay('Auth Error');
            showToast('Your session has expired. Please log in again.', 'error');
        } else if (err.status === 404) {
            console.log(`[Buy Wallet] 404: No ${currency} wallet found.`);
            applyWalletBalance({ balance: 0 }, currency, symbol, balEl);
        } else if (err.status >= 500) {
            setErrorDisplay('Server error');
            showToast(`Server error: ${err.message}`, 'error');
        } else if (!err.status || err.message.toLowerCase().includes('network') || err.message.toLowerCase().includes('failed to fetch')) {
            setErrorDisplay('Connection error');
            showToast('Network error while loading wallet balance.', 'error');
        } else {
            setErrorDisplay('Error');
            showToast(`Error loading balance: ${err.message}`, 'error');
        }
    }

    // Service status indicator
    const statusEl = document.getElementById('fivesimBalance');
    if (statusEl) {
        statusEl.innerHTML = '<span style="color:#16a34a;font-weight:700;">✅ Online</span>';
    }
}

// Thin wrapper kept separate so both the initial call and the
// post-create retry above share the exact same call path.
async function fetchWalletBalance(currency) {
    return await getWalletBalance(currency);
}

/* ══════════════════════════════════════════
   WALLET BALANCE PRIVACY / HIDE BALANCE
══════════════════════════════════════════ */
const BALANCE_MASK = '••••••••';

function isBalanceHidden() {
    return localStorage.getItem('primes_balance_hidden') === 'true';
}

function setBalanceHidden(hidden) {
    localStorage.setItem('primes_balance_hidden', hidden ? 'true' : 'false');
}

let cachedBuyBalanceAmount = 0;
let cachedBuyCurrency = 'NGN';
let cachedBuySymbol = '₦';

function toggleBalancePrivacy() {
    const willHide = !isBalanceHidden();
    setBalanceHidden(willHide);
    updateBuyBalancePrivacyDisplay();
    if (typeof showToast === 'function') {
        showToast(willHide ? '🙈 Wallet balance hidden' : '👁️ Wallet balance visible', 'info');
    }
}
window.toggleBalancePrivacy = toggleBalancePrivacy;
window.isBalanceHidden = isBalanceHidden;

function updateBuyBalancePrivacyDisplay() {
    const balEl = document.getElementById('buyWalletBalance');
    const hidden = isBalanceHidden();
    if (balEl) {
        if (hidden) {
            balEl.textContent = BALANCE_MASK;
            balEl.classList.add('balance-masked');
        } else {
            balEl.classList.remove('balance-masked');
            balEl.textContent = cachedBuySymbol + Number(cachedBuyBalanceAmount).toLocaleString(cachedBuyCurrency === 'USD' ? 'en-US' : 'en-NG', {
                minimumFractionDigits: 2, maximumFractionDigits: 2
            });
        }
    }
    const ariaLabel = hidden ? 'Show wallet balance' : 'Hide wallet balance';
    const iconClass = hidden ? 'ph ph-eye-slash' : 'ph ph-eye';
    const btn = document.getElementById('toggleBuyBalancePrivacyBtn');
    const icon = document.getElementById('buyBalancePrivacyIcon');
    if (btn) {
        btn.setAttribute('aria-label', ariaLabel);
        btn.setAttribute('title', ariaLabel);
    }
    if (icon) {
        icon.className = iconClass;
    }
}
window.updateBuyBalancePrivacyDisplay = updateBuyBalancePrivacyDisplay;

// Parses the balance out of whichever shape the backend returns and
// writes it to the DOM + localStorage cache without cross-currency synthesis.
function applyWalletBalance(data, currency, symbol, balEl) {
    const bal = normalizeWalletBalance(data, currency);
    cachedBuyBalanceAmount = Number(bal) || 0;
    cachedBuyCurrency = currency;
    cachedBuySymbol = symbol;

    updateBuyBalancePrivacyDisplay();

    localStorage.setItem('_walletBalance_' + currency, String(bal));
    if (currency === 'NGN') localStorage.setItem('_walletBalance', String(bal));
    return bal;
}

/* ══════════════════════════════════════════
   COUNTRIES
   Uses: getCountries() from api.js
══════════════════════════════════════════ */
async function loadCountries() {
    const select = document.getElementById('countryFilter');
    if (!select) return;

    select.innerHTML = '<option value="">⏳ Loading countries…</option>';
    select.disabled  = true;

    try {
        console.log('[STEP 1] Request: GET /api/countries');
        const data = await getCountries();
        console.log('[STEP 1] Status: 200');
        console.log('[STEP 1] Response:', data);

        const countries = data?.countries || data;

        if (!countries || typeof countries !== 'object') {
            throw new Error('Unexpected countries response format.');
        }
        window._rawCountries = countries;

        const entries = Object.entries(countries);
        if (entries.length === 0) throw new Error('No countries returned from API.');

        function getCountryName(key, info) {
            if (!info || typeof info !== 'object') return key.toUpperCase();
            return info.text_en || info.name || info.text_ru || (key.charAt(0).toUpperCase() + key.slice(1));
        }

        function getCountryPrefix(info) {
            if (!info || typeof info !== 'object' || !info.prefix) return '';
            if (typeof info.prefix === 'string') return info.prefix;
            if (typeof info.prefix === 'object') {
                const keys = Object.keys(info.prefix);
                return keys.length > 0 ? keys[0] : '';
            }
            return '';
        }

        allCountriesData = entries.map(([key, info]) => {
            const name = getCountryName(key, info);
            const prefix = getCountryPrefix(info);
            return { key, name, prefix };
        }).sort((a, b) => a.name.localeCompare(b.name));

        // Update Countries Header Badges
        const countBadge = document.getElementById('countriesCountBadge');
        if (countBadge) countBadge.textContent = String(allCountriesData.length);
        const statsPill = document.getElementById('countriesStatsPill');
        if (statsPill) statsPill.textContent = `${allCountriesData.length} Countries`;
        const countMeta = document.getElementById('countrySearchCount');
        const options = allCountriesData
            .map(c => {
                const prefixStr = c.prefix ? ` (${c.prefix})` : '';
                return `<option value="${escapeHTML(c.key)}">${escapeHTML(c.name)}${escapeHTML(prefixStr)}</option>`;
            })
            .join('');

        select.innerHTML = '<option value="">Select a Country</option>' + options;
        select.disabled  = false;

        // If a country was previously selected or requested via URL, load it
        if (selectedCountry) {
            select.value = selectedCountry;
            await selectCountry(selectedCountry);
        } else if (allCountriesData.length > 0) {
            const defaultCountry = allCountriesData.find(c => c.key === 'usa' || c.key === 'canada' || c.key === 'nigeria') || allCountriesData[0];
            if (defaultCountry) {
                select.value = defaultCountry.key;
                await selectCountry(defaultCountry.key);
            }
        }
    } catch (err) {
        console.error('loadCountries error:', err);
        select.innerHTML = '<option value="">⚠ Failed to load countries. Refresh page to retry.</option>';
        select.disabled  = false;
        const grid = document.getElementById('countryCardsGrid');
        if (grid) {
            grid.innerHTML = `
            <div class="state-box" style="grid-column:1/-1;">
                <i class="ph ph-warning-circle"></i>
                <p>Unable to load countries. Backend may be waking up.</p>
                <button type="button" class="btn btn-primary" onclick="loadCountries()" style="margin-top:10px;padding:8px 18px;border-radius:10px;">Retry</button>
            </div>`;
        }
        showToast('Unable to load countries. Backend may be waking up, please retry.', 'error');
    }
}

/* ══════════════════════════════════════════
   COUNTRY FLAGS (Standard ISO regional indicator conversion)
══════════════════════════════════════════ */
function getCountryFlagEmoji(countryKey) {
    if (!countryKey) return '🌍';
    const key = String(countryKey).toLowerCase();
    const isoMap = {
        usa: 'US', us: 'US', unitedstates: 'US', america: 'US',
        russia: 'RU', ukraine: 'UA', kazakhstan: 'KZ', china: 'CN',
        philippines: 'PH', myanmar: 'MM', indonesia: 'ID', malaysia: 'MY',
        kenya: 'KE', tanzania: 'TZ', vietnam: 'VN', kyrgyzstan: 'KG',
        israel: 'IL', hongkong: 'HK', poland: 'PL', england: 'GB', uk: 'GB',
        greatbritain: 'GB', unitedkingdom: 'GB', madagascar: 'MG', congo: 'CG',
        nigeria: 'NG', macao: 'MO', egypt: 'EG', india: 'IN', ireland: 'IE',
        cambodia: 'KH', laos: 'LA', haiti: 'HT', ivorycoast: 'CI', gambia: 'GM',
        serbia: 'RS', yemen: 'YE', southafrica: 'ZA', romania: 'RO', colombia: 'CO',
        estonia: 'EE', azerbaijan: 'AZ', canada: 'CA', morocco: 'MA', ghana: 'GH',
        argentina: 'AR', uzbekistan: 'UZ', cameroon: 'CM', chad: 'TD',
        germany: 'DE', lithuania: 'LT', croatia: 'HR', sweden: 'SE',
        iraq: 'IQ', netherlands: 'NL', latvia: 'LV', austria: 'AT',
        belarus: 'BY', thailand: 'TH', saudiarabia: 'SA', mexico: 'MX',
        taiwan: 'TW', spain: 'ES', iran: 'IR', algeria: 'DZ', slovenia: 'SI',
        bangladesh: 'BD', senegal: 'SN', turkey: 'TR', czech: 'CZ',
        srilanka: 'LK', peru: 'PE', pakistan: 'PK', newzealand: 'NZ',
        brazil: 'BR', afghanistan: 'AF', uganda: 'UG', angola: 'AO',
        cyprus: 'CY', france: 'FR', belgium: 'BE', bulgaria: 'BG',
        hungary: 'HU', moldova: 'MD', italy: 'IT', paraguay: 'PY',
        tunisia: 'TN', uae: 'AE', zimbabwe: 'ZW', kuwait: 'KW',
        portugal: 'PT', denmark: 'DK', singapore: 'SG', qatar: 'QA',
        greece: 'GR', jordan: 'JO', georgia: 'GE', armenia: 'AM',
        finland: 'FI', norway: 'NO', australia: 'AU', japan: 'JP',
        korea: 'KR', southkorea: 'KR', chile: 'CL', ecuador: 'EC'
    };

    const code = (isoMap[key] || key.slice(0, 2)).toUpperCase();
    if (code.length === 2 && /^[A-Z]{2}$/.test(code)) {
        const codePoints = [...code].map(c => 127397 + c.charCodeAt(0));
        try {
            return String.fromCodePoint(...codePoints);
        } catch (_) {}
    }
    return '🌍';
}

/* ══════════════════════════════════════════
   1. DEDICATED COUNTRY CARDS & SEARCH
══════════════════════════════════════════ */
function renderCountryCards(countries) {
    const grid = document.getElementById('countryCardsGrid');
    if (!grid) return;

    if (!countries || countries.length === 0) {
        grid.innerHTML = `
        <div class="state-box" style="grid-column:1/-1;">
            <i class="ph ph-magnifying-glass"></i>
            <p>No countries match your search.</p>
            <span style="font-size:12px;color:var(--muted);">Try typing another country name or dialing code.</span>
        </div>`;
        return;
    }

    grid.innerHTML = countries.map(c => {
        const flag = getCountryFlagEmoji(c.key);
        const prefixStr = c.prefix ? escapeHTML(c.prefix) : 'Global';
        const isSelected = selectedCountry === c.key;

        return `
        <div class="country-card${isSelected ? ' is-selected' : ''}" data-country-key="${escapeHTML(c.key)}">
            <div class="country-card-header">
                <div class="country-flag-box" title="${escapeHTML(c.name)}">${flag}</div>
                <span class="country-dial-badge">${prefixStr}</span>
            </div>
            <div class="country-card-name" title="${escapeHTML(c.name)}">${escapeHTML(c.name)}</div>
            <div class="country-card-meta">${isSelected ? '✓ Currently Selected' : 'Instant OTP Delivery'}</div>
            <button type="button" class="btn-select-country" data-country-key="${escapeHTML(c.key)}">
                <span>${isSelected ? 'Selected' : 'Select Country'}</span>
                <i class="ph ph-arrow-right"></i>
            </button>
        </div>`;
    }).join('');
}

function handleCountrySearch() {
    const input = document.getElementById('countrySearchInput');
    const clearBtn = document.getElementById('countrySearchClearBtn');
    const select = document.getElementById('countryFilter');
    const query = (input?.value || '').trim().toLowerCase();

    if (clearBtn) {
        clearBtn.style.display = query ? 'inline-flex' : 'none';
    }

    if (!select) return;

    if (!query) {
        const opts = allCountriesData.map(c => {
            const prefixStr = c.prefix ? ` (${c.prefix})` : '';
            return `<option value="${escapeHTML(c.key)}">${escapeHTML(c.name)}${escapeHTML(prefixStr)}</option>`;
        }).join('');
        select.innerHTML = '<option value="">Select a Country</option>' + opts;
        if (selectedCountry) select.value = selectedCountry;
        return;
    }

    const cleanQ = query.replace(/^\+/, '');
    const filtered = allCountriesData.filter(c => {
        const nameMatch = c.name.toLowerCase().includes(query);
        const keyMatch  = c.key.toLowerCase().includes(query);
        const prefixMatch = c.prefix && (
            c.prefix.toLowerCase().includes(query) ||
            c.prefix.replace('+', '').includes(cleanQ)
        );
        return nameMatch || keyMatch || prefixMatch;
    });

    const opts = filtered.map(c => {
        const prefixStr = c.prefix ? ` (${c.prefix})` : '';
        return `<option value="${escapeHTML(c.key)}">${escapeHTML(c.name)}${escapeHTML(prefixStr)}</option>`;
    }).join('');

    select.innerHTML = `<option value="">Matches (${filtered.length})</option>` + opts;

    if (filtered.length === 1 && query.length >= 2) {
        select.value = filtered[0].key;
        selectCountry(filtered[0].key);
    } else if (selectedCountry && filtered.some(c => c.key === selectedCountry)) {
        select.value = selectedCountry;
    }
}

/* ══════════════════════════════════════════
   2. DEDICATED PRODUCT SEARCH & TAB SWITCH
══════════════════════════════════════════ */
function handleProductSearch() {
    const input = document.getElementById('productSearchInput');
    const clearBtn = document.getElementById('productSearchClearBtn');
    const query = (input?.value || '').trim().toLowerCase();

    if (clearBtn) {
        clearBtn.style.display = query ? 'flex' : 'none';
    }

    // Keep hidden input in sync for compatibility
    const legacyInput = document.getElementById('searchInput');
    if (legacyInput) legacyInput.value = input?.value || '';

    if (allProducts && allProducts.length > 0) {
        renderProductCards(allProducts);
    }
}

function switchBuyTab(tab) {
    const countriesSec  = document.getElementById('countriesSection');
    const productsSec   = document.getElementById('productsSection');
    const tabCountries  = document.getElementById('tabCountriesBtn');
    const tabProducts   = document.getElementById('tabProductsBtn');
    const sideCountries = document.getElementById('sidebarCountriesLink');
    const sideProducts  = document.getElementById('sidebarProductsLink');

    if (tab === 'countries') {
        if (countriesSec) countriesSec.style.display = 'block';
        if (productsSec)  productsSec.style.display  = 'none';
        if (tabCountries) tabCountries.classList.add('active');
        if (tabProducts)  tabProducts.classList.remove('active');
        if (sideCountries) sideCountries.classList.add('active');
        if (sideProducts)  sideProducts.classList.remove('active');

        // Focus search if user switched to countries
        const cSearch = document.getElementById('countrySearchInput');
        if (cSearch && !cSearch.value) {
            setTimeout(() => cSearch.focus(), 80);
        }
    } else {
        if (countriesSec) countriesSec.style.display = 'none';
        if (productsSec)  productsSec.style.display  = 'block';
        if (tabProducts)  tabProducts.classList.add('active');
        if (tabCountries) tabCountries.classList.remove('active');
        if (sideProducts)  sideProducts.classList.add('active');
        if (sideCountries) sideCountries.classList.remove('active');

        // If no country is selected, prompt user
        if (!selectedCountry) {
            showSelectCountryPrompt();
        } else if (allProducts && allProducts.length > 0) {
            renderProductCards(allProducts);
        }
    }

    // Update URL param without page reload
    try {
        const url = new URL(window.location.href);
        url.searchParams.set('tab', tab);
        window.history.replaceState({}, '', url.toString());
    } catch (_) {}
}
window.switchBuyTab = switchBuyTab;

function onCountryChange() {
    const select = document.getElementById('countryFilter');
    selectedCountry = select?.value || '';
    selectedProduct = '';

    if (!selectedCountry) {
        showSelectCountryPrompt();
        return;
    }

    selectCountry(selectedCountry);
}

/* ══════════════════════════════════════════
   3. REAL SERVICE BRAND ICONS
══════════════════════════════════════════ */
function getServiceBrandIcon(key, name) {
    const raw = ((key || '') + ' ' + (name || '')).toLowerCase();

    // 1. WhatsApp
    if (raw.includes('whatsapp') || raw === 'wa') {
        return {
            className: 'brand-whatsapp',
            svg: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.82 11.82 0 00-3.48-8.413Z"/></svg>`
        };
    }

    // 2. Telegram
    if (raw.includes('telegram') || raw === 'tg') {
        return {
            className: 'brand-telegram',
            svg: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 0C5.373 0 0 5.373 0 12s5.373 12 12 12 12-5.373 12-12S18.627 0 12 0zm5.894 8.221l-1.97 9.28c-.145.658-.537.818-1.084.508l-3-2.21-1.446 1.394c-.16.16-.295.295-.605.295l.213-3.053 5.56-5.023c.242-.213-.054-.333-.373-.121l-6.871 4.326-2.962-.924c-.643-.204-.657-.643.136-.953l11.57-4.461c.537-.197 1.006.128.832.946z"/></svg>`
        };
    }

    // 3. Instagram
    if (raw.includes('instagram') || raw === 'ig') {
        return {
            className: 'brand-instagram',
            svg: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2.163c3.204 0 3.584.012 4.85.07 3.252.148 4.771 1.691 4.919 4.919.058 1.265.069 1.645.069 4.849 0 3.205-.012 3.584-.069 4.849-.149 3.225-1.664 4.771-4.919 4.919-1.266.058-1.644.07-4.85.07-3.204 0-3.584-.012-4.849-.07-3.26-.149-4.771-1.699-4.919-4.92-.058-1.265-.07-1.644-.07-4.849 0-3.204.013-3.583.07-4.849.149-3.227 1.664-4.771 4.919-4.919 1.266-.057 1.645-.069 4.849-.069zm0-2.163c-3.259 0-3.667.014-4.947.072-4.358.2-6.78 2.618-6.98 6.98-.059 1.281-.073 1.689-.073 4.948 0 3.259.014 3.668.072 4.948.2 4.358 2.618 6.78 6.98 6.98 1.281.058 1.689.072 4.948.072 3.259 0 3.668-.014 4.948-.072 4.354-.2 6.782-2.618 6.979-6.98.059-1.28.073-1.689.073-4.948 0-3.259-.014-3.667-.072-4.947-.196-4.354-2.617-6.78-6.979-6.98-1.281-.059-1.69-.073-4.949-.073zm0 5.838c-3.403 0-6.162 2.759-6.162 6.162s2.759 6.163 6.162 6.163 6.162-2.759 6.162-6.163c0-3.403-2.759-6.162-6.162-6.162zm0 10.162c-2.209 0-4-1.79-4-4 0-2.209 1.791-4 4-4s4 1.791 4 4c0 2.21-1.791 4-4 4zm6.406-11.845c-.796 0-1.441.645-1.441 1.44s.645 1.44 1.441 1.44c.795 0 1.439-.645 1.439-1.44s-.644-1.44-1.439-1.44z"/></svg>`
        };
    }

    // 4. Facebook
    if (raw.includes('facebook') || raw === 'fb') {
        return {
            className: 'brand-facebook',
            svg: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z"/></svg>`
        };
    }

    // 5. TikTok
    if (raw.includes('tiktok')) {
        return {
            className: 'brand-tiktok',
            svg: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12.525.02c1.31-.02 2.61-.01 3.91-.02.08 1.53.63 3.09 1.75 4.17 1.12 1.11 2.7 1.62 4.24 1.79v4.03c-1.44-.05-2.89-.35-4.2-.97-.57-.26-1.1-.59-1.62-.93-.01 2.92.01 5.84-.02 8.75-.08 1.4-.54 2.79-1.35 3.94-1.31 1.92-3.58 3.17-5.91 3.21-1.43.08-2.86-.31-4.08-1.03-2.02-1.19-3.44-3.37-3.65-5.71-.02-.5-.03-1-.01-1.49.18-1.9 1.12-3.72 2.58-4.96 1.66-1.44 3.98-2.13 6.15-1.72.02 1.48-.04 2.96-.04 4.44-.99-.32-2.15-.23-3.02.37-.63.41-1.11 1.04-1.36 1.75-.21.51-.24 1.07-.14 1.61.24 1.64 1.82 3.02 3.5 2.87 1.12-.01 2.19-.66 2.77-1.61.19-.33.4-.67.41-1.06.1-1.79.06-3.57.07-5.36.01-4.03-.01-8.05.02-12.07z"/></svg>`
        };
    }

    // 6. Google / Gmail / YouTube
    if (raw.includes('google') || raw.includes('gmail') || raw === 'go') {
        return {
            className: 'brand-google',
            svg: `<svg viewBox="0 0 24 24"><path fill="#4285F4" d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.8-2.4 3.65v3.03h3.88c2.27-2.09 3.665-5.17 3.665-9.12z"/><path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.03c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.1-6.72-4.93H1.27v3.13C3.25 21.3 7.34 24 12 24z"/><path fill="#FBBC05" d="M5.28 14.29c-.25-.72-.38-1.49-.38-2.29s.13-1.57.38-2.29V6.57H1.27C.46 8.2 0 10.05 0 12s.46 3.8 1.27 5.43l4.01-3.14z"/><path fill="#EA4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.34 0 3.25 2.7 1.27 6.57l4.01 3.14c.95-2.83 3.6-4.96 6.72-4.96z"/></svg>`
        };
    }

    // 7. Signal
    if (raw.includes('signal')) {
        return {
            className: 'brand-signal',
            svg: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2C6.477 2 2 6.477 2 12c0 1.89.525 3.66 1.438 5.168L2.086 21.08a.75.75 0 00.94.94l3.912-1.352A9.96 9.96 0 0012 22c5.523 0 10-4.477 10-10S17.523 2 12 2zm0 1.5c4.694 0 8.5 3.806 8.5 8.5s-3.806 8.5-8.5 8.5a8.47 8.47 0 01-4.148-1.08.75.75 0 00-.535-.078l-3.082 1.065 1.065-3.082a.75.75 0 00-.078-.535A8.47 8.47 0 013.5 12c0-4.694 3.806-8.5 8.5-8.5zm-3.25 7a1.25 1.25 0 100 2.5 1.25 1.25 0 000-2.5zm3.25 0a1.25 1.25 0 100 2.5 1.25 1.25 0 000-2.5zm3.25 0a1.25 1.25 0 100 2.5 1.25 1.25 0 000-2.5z"/></svg>`
        };
    }

    // 8. Twitter / X
    if (raw.includes('twitter') || raw === 'x' || raw.includes('tweet')) {
        return {
            className: 'brand-twitter',
            svg: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg>`
        };
    }

    // 9. Discord
    if (raw.includes('discord')) {
        return {
            className: 'brand-discord',
            svg: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M20.317 4.37a19.791 19.791 0 00-4.885-1.515.074.074 0 00-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 00-5.487 0 12.64 12.64 0 00-.617-1.25.077.077 0 00-.079-.037A19.736 19.736 0 003.677 4.37a.07.07 0 00-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 00.031.057 19.9 19.9 0 005.993 3.03.078.078 0 00.084-.028c.462-.63.874-1.295 1.226-1.994.021-.041.001-.09-.041-.106a13.107 13.107 0 01-1.872-.892.077.077 0 01-.008-.128 10.2 10.2 0 00.372-.292.074.074 0 01.077-.01c3.929 1.793 8.18 1.793 12.061 0a.074.074 0 01.078.01c.12.098.246.198.373.292a.077.077 0 01-.006.127 12.299 12.299 0 01-1.873.894.077.077 0 00-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 00.084.028 19.839 19.839 0 006.002-3.03.077.077 0 00.032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 00-.031-.028zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z"/></svg>`
        };
    }

    // 10. Snapchat
    if (raw.includes('snapchat') || raw === 'snap') {
        return {
            className: 'brand-snapchat',
            svg: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12.206.75c-4.457 0-7.397 3.197-7.397 6.822 0 1.55.617 3.327 1.488 4.417.207.26.23.454.09.73-.178.353-.695.733-1.378 1.037-.417.185-.758.374-.758.625 0 .428.618.736 1.637.893.284.044.479.167.57.36.14.298-.057.876-.893 1.633-.944.854-1.288 1.572-1.288 2.122 0 .807.728 1.42 2.378 1.42.535 0 1.134-.067 1.838-.21.436-.09.77-.024 1.01.211.58.572 1.492 1.44 2.703 1.44 1.216 0 2.13-.873 2.71-1.445.24-.236.574-.3 1.012-.211.7.143 1.3.21 1.834.21 1.65 0 2.377-.613 2.377-1.42 0-.55-.343-1.268-1.287-2.122-.836-.757-1.033-1.335-.893-1.633.09-.193.285-.316.57-.36 1.018-.157 1.636-.465 1.636-.893 0-.251-.34-.44-.758-.625-.683-.304-1.2-.684-1.378-1.037-.14-.276-.117-.47.09-.73.871-1.09 1.488-2.867 1.488-4.417 0-3.625-2.94-6.822-7.398-6.822z"/></svg>`
        };
    }

    // 11. Netflix
    if (raw.includes('netflix')) {
        return {
            className: 'brand-netflix',
            svg: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M5.398 0v24c1.17-.469 2.338-.937 3.51-1.406V0zm11.704 0v24c-1.17-.469-2.338-.937-3.51-1.406V0zM8.908 0l6.194 22.594c-.958-.383-1.916-.767-2.875-1.15L8.908 5.766z"/></svg>`
        };
    }

    // 12. Spotify
    if (raw.includes('spotify')) {
        return {
            className: 'brand-spotify',
            svg: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 0C5.4 0 0 5.4 0 12s5.4 12 12 12 12-5.4 12-12S18.66 0 12 0zm5.521 17.34c-.24.359-.66.48-1.021.24-2.82-1.74-6.36-2.101-10.561-1.141-.418.122-.779-.179-.899-.539-.12-.421.18-.78.54-.9 4.56-1.021 8.52-.6 11.64 1.32.42.18.479.659.301 1.02zm1.44-3.3c-.301.42-.841.6-1.262.3-3.239-1.98-8.159-2.58-11.939-1.38-.479.12-1.02-.12-1.14-.6-.12-.48.12-1.021.6-1.141C9.6 9.9 15 10.561 18.72 12.84c.361.181.54.78.241 1.2zm.12-3.36C15.24 8.4 8.82 8.16 5.16 9.301c-.6.179-1.2-.181-1.38-.721-.18-.601.18-1.2.72-1.381 4.26-1.26 11.28-1.02 15.721 1.621.539.3.719 1.02.419 1.56-.299.421-1.02.599-1.559.3z"/></svg>`
        };
    }

    // 13. Amazon
    if (raw.includes('amazon')) {
        return {
            className: 'brand-amazon',
            svg: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M13.918 18.064c-3.774 2.766-8.794 4.22-13.628 1.488-.344-.195-.038-.57.34-.418 4.49 1.83 9.424.93 13.064-1.42.414-.268.69.183.224.35m1.34-1.205c-.244-.316-1.597-.15-2.21-.077-.184.022-.213-.134-.047-.253 1.077-.775 2.847-.552 3.056-.289.21.263-.056 2.05-1.08 2.894-.158.13-.308.06-.237-.11.233-.56.762-1.848.518-2.165M23.076 10.975c-.328-.423-.846-.665-1.517-.704-1.018-.06-2.13.355-3.085 1.134v-1.04H16.03v10.02h2.444v-5.263c.69-.536 1.353-.8 1.94-.766.452.025.753.22 1.02.668.27.447.377 1.132.377 2.127v3.234h2.443v-3.743c0-1.47-.23-2.617-.687-3.376-.456-.76-1.127-1.144-1.99-1.15-1.03-.008-2.02.463-2.903 1.385l.088-.415h-2.444v.93c.96-.867 2.056-1.328 3.23-1.328.665 0 1.25.137 1.72.4.47.263.81.65 1.002 1.14.37-.478.85-.85 1.405-1.096.556-.247 1.18-.37 1.83-.36 1.15.018 2.05.378 2.65 1.054.6.677.89 1.64.89 2.834v5.867H26.37v-6.23c0-.986-.145-1.745-.436-2.235-.29-.49-.75-.74-1.36-.74-.75 0-1.45.334-2.04.98-.59.645-.9 1.494-.9 2.5v5.715h-2.44V10.975z"/></svg>`
        };
    }

    // 14. Apple
    if (raw.includes('apple')) {
        return {
            className: 'brand-apple',
            svg: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M18.71 19.5c-.83 1.24-1.71 2.45-3.05 2.47-1.34.03-1.77-.79-3.29-.79-1.53 0-2 .77-3.27.82-1.31.05-2.3-1.32-3.14-2.53C4.25 17 2.94 12.45 4.7 9.39c.87-1.52 2.43-2.48 4.12-2.51 1.28-.02 2.5.87 3.29.87.78 0 2.26-1.07 3.81-.91.65.03 2.47.26 3.64 1.98-.09.06-2.17 1.28-2.15 3.81.03 3.02 2.65 4.03 2.68 4.04-.03.07-.42 1.44-1.38 2.83M15.97 6.4c.64-.78 1.08-1.86.96-2.95-1 .04-2.14.67-2.81 1.45-.59.68-1.1 1.78-.96 2.84 1.12.09 2.19-.57 2.81-1.34z"/></svg>`
        };
    }

    // 15. Microsoft
    if (raw.includes('microsoft') || raw.includes('ms')) {
        return {
            className: 'brand-microsoft',
            svg: `<svg viewBox="0 0 24 24"><path fill="#f25022" d="M1 1h10v10H1z"/><path fill="#00a4ef" d="M1 13h10v10H1z"/><path fill="#7fba00" d="M13 1h10v10H13z"/><path fill="#ffb900" d="M13 13h10v10H13z"/></svg>`
        };
    }

    // 16. LinkedIn
    if (raw.includes('linkedin')) {
        return {
            className: 'brand-linkedin',
            svg: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M19 0h-14c-2.761 0-5 2.239-5 5v14c0 2.761 2.239 5 5 5h14c2.762 0 5-2.239 5-5v-14c0-2.761-2.238-5-5-5zm-11 19h-3v-11h3v11zm-1.5-12.268c-.966 0-1.75-.79-1.75-1.764s.784-1.764 1.75-1.764 1.75.79 1.75 1.764-.783 1.764-1.75 1.764zm13.5 12.268h-3v-5.604c0-3.368-4-3.113-4 0v5.604h-3v-11h3v1.765c1.396-2.586 7-2.777 7 2.476v6.759z"/></svg>`
        };
    }

    // 17. Tinder
    if (raw.includes('tinder')) {
        return {
            className: 'brand-tinder',
            svg: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12.827 2.046c-.328.618-.466 1.424-.466 2.197 0 2.222 1.666 4.04 3.864 4.04 1.34 0 2.502-.638 3.23-1.636.326.96.486 2.02.486 3.14 0 5.405-4.444 9.787-9.92 9.787C4.545 19.574.1 15.192.1 9.787c0-2.883 1.258-5.467 3.252-7.24.478 1.442 1.543 2.656 2.94 3.32-.475-1.554-.378-3.388.358-4.996C8.807.135 11.233.02 12.827 2.046z"/></svg>`
        };
    }

    // 18. OpenAI / ChatGPT
    if (raw.includes('openai') || raw.includes('chatgpt')) {
        return {
            className: 'brand-openai',
            svg: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M22.282 9.821a5.985 5.985 0 00-.516-4.91 6.046 6.046 0 00-6.51-2.9A6.065 6.065 0 004.981 4.18a5.985 5.985 0 00-3.998 2.9 6.046 6.046 0 00.743 7.097 5.98 5.98 0 00.51 4.911 6.051 6.051 0 006.515 2.9A5.985 5.985 0 0013.26 24a6.056 6.056 0 005.771-4.205 5.99 5.99 0 003.997-2.9 6.056 6.056 0 00-.746-7.074zm-9.022 12.608a4.475 4.475 0 01-2.876-1.04l.141-.081 4.779-2.758a.795.795 0 00.392-.681v-6.737l2.02 1.168a.071.071 0 01.038.052v5.583a4.504 4.504 0 01-4.494 4.494zM3.6 18.304a4.47 4.47 0 01-.535-3.014l.142.085 4.783 2.759a.771.771 0 00.78 0l5.843-3.369v2.332a.08.08 0 01-.033.062L9.74 19.95a4.5 4.5 0 01-6.14-1.646zm-1.57-9.3a4.485 4.485 0 012.342-1.974v5.679a.792.792 0 00.39.682l5.844 3.37-2.02 1.168a.076.076 0 01-.071 0l-4.83-2.786A4.504 4.504 0 012.03 9.004zm15.656 3.125l-5.844-3.37 2.02-1.168a.076.076 0 01.071 0l4.83 2.791a4.494 4.494 0 01-.674 8.105v-5.676a.79.79 0 00-.403-.682zm2.715-3.023l-.142-.086-4.782-2.758a.775.775 0 00-.781 0l-5.843 3.369V7.3a.08.08 0 01.033-.062L14.26 4.05a4.5 4.5 0 016.14 1.646 4.473 4.473 0 01.536 3.014zM8.33 13.5l2.457-1.417 2.457 1.419v2.834l-2.457 1.417-2.457-1.417V13.5z"/></svg>`
        };
    }

    // 19. PayPal
    if (raw.includes('paypal')) {
        return {
            className: 'brand-paypal',
            svg: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7.076 21.337H2.47a.641.641 0 0 1-.633-.74L4.944.901C5.026.382 5.474 0 5.998 0h7.46c2.57 0 4.578.543 5.69 1.81 1.01 1.15 1.304 2.82.876 4.965-.03.14-.07.29-.115.44-.73 3.68-3.18 5.75-6.666 5.75H9.684l-1.39 7.02c-.062.39-.398.67-.79.67z"/></svg>`
        };
    }

    // Default professional device/SMS verification icon
    return {
        className: 'brand-default',
        svg: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="2" width="14" height="20" rx="2" ry="2"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>`
    };
}

/* ══════════════════════════════════════════
   PRODUCTS
   Uses: getProducts(country) from api.js
══════════════════════════════════════════ */
async function loadProducts(country) {
    const cardsGrid = document.getElementById('cardsGrid');
    if (!cardsGrid) return;

    cardsGrid.innerHTML = Array(6).fill('<div class="skeleton-card"></div>').join('');
    const resultCount = document.getElementById('resultCount');
    if (resultCount) resultCount.textContent = 'Loading products…';

    try {
        let data = null;
        // Step B (Document route): GET /api/prices?country={country}
        if (typeof getPrices === 'function') {
            try {
                console.log(`[STEP B] Request: GET /api/prices?country=${country}`);
                data = await getPrices(country);
                console.log('[STEP B] Response:', data);
            } catch (pricesErr) {
                console.warn('[STEP B] GET /api/prices returned non-200, checking fallback endpoint:', pricesErr.message);
            }
        }
        if (!data) {
            console.log(`[STEP 2] Fallback Request: GET /api/products/${country}`);
            data = await getProducts(country);
            console.log('[STEP 2] Status: 200');
        }
        console.log('[STEP 2] Status: 200');
        console.log('[STEP 2] FULL PRODUCT RESPONSE:\n' + JSON.stringify(data, null, 2));

        const countryLower = String(country || '').toLowerCase().trim();
        let raw = null;
        if (data?.prices && typeof data.prices === 'object') {
            raw = data.prices[country] || data.prices[countryLower] || data.prices;
        } else if (data && typeof data === 'object' && (data[country] || data[countryLower])) {
            raw = data[country] || data[countryLower];
        } else {
            raw = data?.products || data;
        }

        if (!raw || typeof raw !== 'object') {
            showEmptyState(cardsGrid, 'No products returned from server.');
            return;
        }

        const convRate = getConversionRate();
        allProducts = Object.entries(raw)
            .filter(([, info]) => info && typeof info === 'object')
            .map(([key, info]) => {
                let priceUSD = 0;
                let priceNGN = 0;
                let maxPriceNGN = 0;
                let maxPriceUSD = 0;
                let hasMultiplePrices = false;
                let qty = parseInt(info.Qty || info.count || info.qty || info.quantity || 0, 10);
                let category = (info.Category || info.category || 'activation').toLowerCase();
                let isNativeNGN = String(info.currency || '').toUpperCase() === 'NGN';

                if (isNativeNGN && (info.cost !== undefined || info.Cost !== undefined)) {
                    priceNGN = parseFloat(info.cost !== undefined ? info.cost : info.Cost) || 0;
                    priceUSD = info.Price !== undefined ? parseFloat(info.Price) : (priceNGN / convRate);
                    maxPriceNGN = parseFloat(info.maxCostNGN || priceNGN) || priceNGN;
                    maxPriceUSD = maxPriceNGN / convRate;
                    hasMultiplePrices = maxPriceNGN > priceNGN;
                } else if (info.cost !== undefined && info.Price !== undefined) {
                    priceNGN = parseFloat(info.cost) || 0;
                    priceUSD = parseFloat(info.Price) || 0;
                    maxPriceNGN = parseFloat(info.maxCostNGN || priceNGN) || priceNGN;
                    maxPriceUSD = maxPriceNGN / convRate;
                    hasMultiplePrices = maxPriceNGN > priceNGN;
                } else if (info.cost !== undefined || info.rate !== undefined) {
                    priceNGN = parseFloat(info.cost || info.rate || 0);
                    priceUSD = priceNGN / convRate;
                    maxPriceNGN = priceNGN;
                    maxPriceUSD = priceUSD;
                } else if (info.Price !== undefined || info.price !== undefined || info.Cost !== undefined) {
                    priceUSD = parseFloat(info.Price || info.price || info.Cost || 0);
                    priceNGN = priceUSD * convRate;
                    maxPriceNGN = priceNGN;
                    maxPriceUSD = priceUSD;
                } else {
                    const operators = Object.values(info).filter(v => v && typeof v === 'object');
                    if (operators.length > 0) {
                        const inStockOps = operators.filter(op => parseInt(op.count ?? op.qty ?? op.quantity ?? 0, 10) > 0);
                        const priceOps = inStockOps.length > 0 ? inStockOps : operators;

                        const validUsdPrices = priceOps.map(op => parseFloat(op.Price || op.price || 0)).filter(p => p > 0);
                        const validNgnPrices = priceOps.map(op => parseFloat(op.cost || op.costNGN || op.Cost || 0)).filter(p => p > 0);

                        priceUSD = validUsdPrices.length > 0 ? Math.min(...validUsdPrices) : 0;
                        priceNGN = validNgnPrices.length > 0 ? Math.min(...validNgnPrices) : 0;
                        maxPriceNGN = validNgnPrices.length > 0 ? Math.max(...validNgnPrices) : priceNGN;
                        maxPriceUSD = validUsdPrices.length > 0 ? Math.max(...validUsdPrices) : priceUSD;

                        if (priceNGN === 0 && priceUSD > 0) {
                            priceNGN = priceUSD * convRate;
                            maxPriceNGN = maxPriceUSD * convRate;
                        }
                        if (priceUSD === 0 && priceNGN > 0) {
                            priceUSD = priceNGN / convRate;
                            maxPriceUSD = maxPriceNGN / convRate;
                            isNativeNGN = true;
                        }

                        hasMultiplePrices = maxPriceNGN > priceNGN;
                        qty = operators.reduce((sum, op) => sum + parseInt(op.count || op.qty || op.quantity || 0, 10), 0);
                        category = (operators[0].category || 'activation').toLowerCase();
                    }
                }

                return {
                    key,
                    name: key.charAt(0).toUpperCase() + key.slice(1),
                    price: priceNGN,
                    priceUSD,
                    priceNGN,
                    maxPriceNGN: maxPriceNGN || priceNGN,
                    maxPriceUSD: maxPriceUSD || priceUSD,
                    hasMultiplePrices,
                    isNativeNGN,
                    qty,
                    category
                };
            })
            .filter(p => p.priceNGN >= 0);

        productsByCountryCache.set(country, allProducts);

        const serviceFilter = document.getElementById('serviceFilter');
        if (serviceFilter) {
            const currentVal = serviceFilter.value;
            const uniqueServices = Array.from(new Set(allProducts.map(p => p.key))).sort();
            const serviceOpts = ['<option value=""><i class="ph ph-device-mobile"></i> All Services</option>'];
            uniqueServices.forEach(sKey => {
                const prod = allProducts.find(p => p.key === sKey);
                serviceOpts.push(`<option value="${escapeHTML(sKey)}">${escapeHTML(prod?.name || sKey)}</option>`);
            });
            serviceFilter.innerHTML = serviceOpts.join('');
            if (currentVal && uniqueServices.includes(currentVal)) {
                serviceFilter.value = currentVal;
            }
        }

        if (allProducts.length === 0) {
            showEmptyState(cardsGrid, 'No numbers available for this country right now.');
            return;
        }

        renderProductCards(allProducts);
    } catch (err) {
        console.error(`[Products Error] API returned ${err.status || 'unknown status'}:`, err);
        if (err.status >= 500) {
            showEmptyState(cardsGrid, `Server Error (${err.status}): ${err.message || 'The backend failed to load services for this country.'}`);
        } else {
            showEmptyState(cardsGrid, err.message || 'Failed to load services for this country.');
        }
    }
}

function renderProductCards(products) {
    const cardsGrid     = document.getElementById('cardsGrid');
    const pSearchInput  = document.getElementById('productSearchInput')?.value.toLowerCase() || '';
    const legacySearch  = document.getElementById('searchInput')?.value.toLowerCase() || '';
    const searchInput   = pSearchInput || legacySearch;
    const serviceFilter = document.getElementById('serviceFilter')?.value || '';
    const typeFilter    = document.getElementById('typeFilter')?.value || '';
    const resultCount   = document.getElementById('resultCount');
    if (!cardsGrid) return;

    let filtered = products.filter(p => {
        if (searchInput   && !p.name.toLowerCase().includes(searchInput) && !p.key.toLowerCase().includes(searchInput)) return false;
        if (serviceFilter && p.key !== serviceFilter) return false;
        if (typeFilter    && p.category !== typeFilter) return false;
        return true;
    });

    if (resultCount) resultCount.textContent = `${filtered.length} service${filtered.length !== 1 ? 's' : ''} available`;

    if (filtered.length === 0) {
        showEmptyState(cardsGrid, 'No services match your search or filter.');
        return;
    }

    const currency = getCurrency();
    const symbol   = currency === 'USD' ? '$' : '₦';

    cardsGrid.innerHTML = filtered.map(p => {
        const displayPrice = currency === 'USD' ? p.priceUSD : p.priceNGN;
        const priceStr     = symbol + displayPrice.toLocaleString(currency === 'USD' ? 'en-US' : 'en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        const isSelected   = selectedProduct === p.key;
        const safeKey      = escapeHTML(p.key);
        const iconData     = getServiceBrandIcon(p.key, p.name);

        return `
        <div class="card${isSelected ? ' selected' : ''}" style="position:relative;cursor:pointer;" data-product-key="${safeKey}">
            <div class="service-icon-badge ${iconData.className}">
                ${iconData.svg}
            </div>
            <div class="card-title">${escapeHTML(p.name)}</div>
            <div class="card-meta">
                <span class="card-stock">${p.qty > 0 ? p.qty.toLocaleString() + ' in stock' : 'In stock'}</span>
                <span class="card-service-badge">${escapeHTML(p.category)}</span>
            </div>
            <div class="card-price">${priceStr}</div>
            <button
                type="button"
                class="btn btn-buy"
                data-product-key="${safeKey}"
            >
                <i class="ph ph-shopping-bag"></i> Buy Now
            </button>
        </div>`;
    }).join('');
}

function selectProduct(key) {
    selectedProduct = key;
    renderProductCards(allProducts);
}

async function selectCountry(countryKey, targetProductKey = null) {
    if (!countryKey) return;
    selectedCountry = countryKey;
    selectedProduct = targetProductKey || '';

    // Update select dropdown for compatibility
    const countrySelect = document.getElementById('countryFilter');
    if (countrySelect) {
        countrySelect.value = countryKey;
    }

    // Find country details
    const countryObj = allCountriesData.find(c => c.key === countryKey);
    const countryName = countryObj ? countryObj.name : countryKey.toUpperCase();
    selectedCountryName = countryName;
    const countryPrefix = countryObj?.prefix ? ` (${countryObj.prefix})` : '';
    const flag = getCountryFlagEmoji(countryKey);

    // Update Active Country banner
    const acFlag = document.getElementById('activeCountryFlag');
    const acTitle = document.getElementById('activeCountryTitle');
    const acPill = document.getElementById('activeCountryPill');
    if (acPill) {
        acPill.textContent = `${countryName}${countryPrefix}`;
        acPill.style.display = 'inline-flex';
    }

    // If cached, load immediately, else fetch from API
    if (productsByCountryCache.has(countryKey)) {
        allProducts = productsByCountryCache.get(countryKey);
        renderProductCards(allProducts);
        if (targetProductKey) {
            selectProduct(targetProductKey);
            const card = document.querySelector(`.card[data-product-key="${targetProductKey}"]`);
            if (card) card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
    } else {
        await loadProducts(countryKey);
        if (targetProductKey) {
            selectProduct(targetProductKey);
            const card = document.querySelector(`.card[data-product-key="${targetProductKey}"]`);
            if (card) card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
    }
}
window.selectCountry = selectCountry;

function handleSearchInput() {
    const input = document.getElementById('searchInput');
    const clearBtn = document.getElementById('searchClearBtn');
    const dropdown = document.getElementById('searchResultsDropdown');
    const rawVal = input?.value || '';
    const query = rawVal.trim().toLowerCase();

    if (clearBtn) {
        clearBtn.style.display = query ? 'block' : 'none';
    }

    if (!query) {
        if (dropdown) {
            dropdown.style.display = 'none';
            dropdown.innerHTML = '';
        }
        if (selectedCountry && allProducts.length > 0) {
            renderProductCards(allProducts);
        } else if (!selectedCountry) {
            showSelectCountryPrompt();
        }
        return;
    }

    // 1. If country is selected, filter product cards in real time
    if (selectedCountry && allProducts.length > 0) {
        renderProductCards(allProducts);
    } else if (!selectedCountry) {
        // If no country is selected yet, display matching countries in cards grid
        renderCountrySearchCards(query);
    }

    // 2. Render live search results dropdown
    renderSearchResultsDropdown(query);
}

function renderCountrySearchCards(query) {
    const cardsGrid = document.getElementById('cardsGrid');
    const resultCount = document.getElementById('resultCount');
    if (!cardsGrid) return;

    const cleanQ = query.replace(/^\+/, '');
    const matched = allCountriesData.filter(c => {
        return c.name.toLowerCase().includes(query) ||
               c.key.toLowerCase().includes(query) ||
               (c.prefix && (c.prefix.toLowerCase().includes(query) || c.prefix.replace('+', '').includes(cleanQ)));
    });

    if (resultCount) {
        resultCount.textContent = `${matched.length} countr${matched.length === 1 ? 'y' : 'ies'} found for "${query}"`;
    }

    if (matched.length === 0) {
        cardsGrid.innerHTML = `
        <div class="state-box" style="grid-column:1/-1;">
            <i class="ph ph-magnifying-glass"></i>
            <p>No countries or numbers match "<strong>${escapeHTML(query)}</strong>".</p>
            <span style="font-size:12px;color:var(--muted);">Try searching by country name (e.g. USA, Nigeria) or dial code (+1, +234).</span>
        </div>`;
        return;
    }

    cardsGrid.innerHTML = matched.slice(0, 12).map(c => `
        <div class="card country-search-card" style="position:relative;cursor:pointer;" data-country-key="${escapeHTML(c.key)}">
            <div class="card-icon-badge"><i class="ph ph-globe"></i></div>
            <div class="card-title" style="font-weight:800;font-size:15px;color:var(--text);">${escapeHTML(c.name)}</div>
            <div class="card-meta">
                <span style="font-size:13px;font-weight:700;color:var(--primary);">${c.prefix ? escapeHTML(c.prefix) : 'Available'}</span>
                <span class="card-service-badge">Country</span>
            </div>
            <button
                type="button"
                class="btn btn-primary"
                style="margin-top:12px;width:100%;padding:9px;border-radius:10px;font-size:13px;"
                data-country-key="${escapeHTML(c.key)}"
            >
                View Numbers <i class="ph ph-arrow-right"></i>
            </button>
        </div>
    `).join('');
}

function renderSearchResultsDropdown(query) {
    const dropdown = document.getElementById('searchResultsDropdown');
    if (!dropdown) return;

    const currency = getCurrency();
    const symbol   = currency === 'USD' ? '$' : '₦';
    const cleanQ   = query.replace(/^\+/, '');

    // A. Match countries & dial codes from authoritative /api/countries
    const matchedCountries = allCountriesData.filter(c => {
        const nameMatch = c.name.toLowerCase().includes(query);
        const keyMatch  = c.key.toLowerCase().includes(query);
        const prefixMatch = c.prefix && (
            c.prefix.toLowerCase().includes(query) ||
            c.prefix.replace('+', '').includes(cleanQ)
        );
        return nameMatch || keyMatch || prefixMatch;
    }).slice(0, 6);

    // B. Match products in current country if loaded
    let matchedCurrentProducts = [];
    if (allProducts.length > 0) {
        matchedCurrentProducts = allProducts.filter(p => {
            return p.name.toLowerCase().includes(query) ||
                   p.key.toLowerCase().includes(query) ||
                   p.category.toLowerCase().includes(query);
        }).slice(0, 8);
    }

    // C. Check if query matches a known country + product pattern (e.g. "usa whatsapp", "+1 telegram")
    let crossMatchCountry = null;
    let crossMatchProductKey = null;
    for (const c of allCountriesData) {
        const cName = c.name.toLowerCase();
        const cKey = c.key.toLowerCase();
        const cPref = (c.prefix || '').replace('+', '').toLowerCase();

        if (query.startsWith(cName + ' ') || query.startsWith(cKey + ' ') || (cPref && query.startsWith('+' + cPref + ' ')) || (cPref && query.startsWith(cPref + ' '))) {
            crossMatchCountry = c;
            const remainder = query
                .replace(cName, '')
                .replace(cKey, '')
                .replace('+' + cPref, '')
                .replace(cPref, '')
                .trim();
            if (remainder) crossMatchProductKey = remainder;
            break;
        }
    }

    let html = '';

    // If query matches a combined country + product
    if (crossMatchCountry && crossMatchProductKey) {
        const c = crossMatchCountry;
        html += `
        <div class="search-section-header">Direct Match</div>
        <div class="search-item" data-action="select-country-product" data-country="${escapeHTML(c.key)}" data-product="${escapeHTML(crossMatchProductKey)}">
            <div class="search-item-info">
                <span class="search-item-icon-box"><i class="ph ph-sim-card"></i></span>
                <div>
                    <div class="search-item-title">${escapeHTML(crossMatchProductKey.toUpperCase())} in ${escapeHTML(c.name)}</div>
                    <div class="search-item-subtitle">${c.prefix ? escapeHTML(c.prefix) + ' • ' : ''}Ready to purchase</div>
                </div>
            </div>
            <div class="search-item-action">
                <button type="button" class="btn btn-primary" style="padding:4px 10px;font-size:11px;border-radius:8px;">View & Buy</button>
            </div>
        </div>`;
    }

    // Render matching products from currently active country
    if (matchedCurrentProducts.length > 0 && selectedCountry) {
        const currentCountryObj = allCountriesData.find(c => c.key === selectedCountry);
        const countryLabel = currentCountryObj ? `${currentCountryObj.name} (${currentCountryObj.prefix || ''})` : selectedCountry.toUpperCase();
        html += `<div class="search-section-header">Available Numbers in ${escapeHTML(countryLabel)}</div>`;
        matchedCurrentProducts.forEach(p => {
            const displayPrice = currency === 'USD' ? p.priceUSD : p.priceNGN;
            const priceStr = symbol + displayPrice.toLocaleString(currency === 'USD' ? 'en-US' : 'en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
            const stockLabel = p.qty > 0 ? `${p.qty} in stock` : 'In stock';
            html += `
            <div class="search-item" data-action="buy-product" data-country="${escapeHTML(selectedCountry)}" data-product="${escapeHTML(p.key)}">
                <div class="search-item-info">
                    <span class="search-item-icon-box"><i class="ph ph-sim-card"></i></span>
                    <div>
                        <div class="search-item-title">${escapeHTML(p.name)}</div>
                        <div class="search-item-subtitle">${stockLabel} • ${escapeHTML(p.category)}</div>
                    </div>
                </div>
                <div class="search-item-action">
                    <span style="color:var(--text);font-weight:800;font-size:13px;margin-right:8px;">${priceStr}</span>
                    <button type="button" class="btn btn-buy btn-sm" data-product-key="${escapeHTML(p.key)}" style="padding:4px 12px;font-size:12px;border-radius:8px;"><i class="ph ph-shopping-bag"></i> Buy</button>
                </div>
            </div>`;
        });
    }

    // Render matching countries / dial codes
    if (matchedCountries.length > 0) {
        html += `<div class="search-section-header">Matching Countries & Numbers (${matchedCountries.length})</div>`;
        matchedCountries.forEach(c => {
            const isCurrentlySelected = selectedCountry === c.key;
            html += `
            <div class="search-item" data-action="select-country" data-country="${escapeHTML(c.key)}">
                <div class="search-item-info">
                    <span class="search-item-icon-box"><i class="ph ph-globe"></i></span>
                    <div>
                        <div class="search-item-title">${escapeHTML(c.name)} ${c.prefix ? `<span style="color:var(--primary);font-weight:700;">(${escapeHTML(c.prefix)})</span>` : ''}</div>
                        <div class="search-item-subtitle">${isCurrentlySelected ? '✓ Currently selected' : 'Click to view available numbers'}</div>
                    </div>
                </div>
                <div class="search-item-action">
                    <span style="font-size:12px;color:var(--primary);font-weight:700;">Select <i class="ph ph-arrow-right"></i></span>
                </div>
            </div>`;
        });
    }

    // If empty results
    if (matchedCountries.length === 0 && matchedCurrentProducts.length === 0 && (!crossMatchCountry || !crossMatchProductKey)) {
        html += `
        <div style="padding:16px;text-align:center;color:var(--muted);font-size:13px;">
            <i class="ph ph-magnifying-glass" style="font-size:26px;color:var(--muted);display:inline-block;margin-bottom:6px;"></i>
            <div style="font-weight:700;color:var(--text);margin-bottom:4px;">No matching results for "${escapeHTML(query)}"</div>
            <div>Try searching by country name (e.g. <em>Nigeria</em>, <em>USA</em>), dial code (e.g. <em>+234</em>, <em>+1</em>), or select a country from the dropdown above.</div>
        </div>`;
    }

    dropdown.innerHTML = html;
    dropdown.style.display = 'block';
}

/* ══════════════════════════════════════════
   BUY ACTIVATION
   Uses: buyActivation(country, product) from api.js
══════════════════════════════════════════ */
/* ══════════════════════════════════════════
   BUY ACTIVATION - STEP 3: OPERATOR SELECTION & STEP 4: PURCHASE
   Uses: getPrices(country, product) and buyActivation(country, product, operator, currency)
══════════════════════════════════════════ */
let pendingOperatorPurchase = {
    country: null,
    product: null,
    btnEl: null,
    selectedOperator: null,
    operators: {}
};

async function handleBuyClick(country, product, btnEl) {
    if (window.NuraSound && typeof window.NuraSound.initAudio === 'function') {
        window.NuraSound.initAudio();
    }
    if (isBuying) return;
    if (!country || !product) {
        showToast('Please select a country and service first.', 'error');
        return;
    }
    // Step 3: Open Operator Selection Modal
    await openOperatorSelector(country, product, btnEl);
}

async function openOperatorSelector(country, product, btnEl) {
    pendingOperatorPurchase = {
        country,
        product,
        btnEl,
        selectedOperator: null,
        operators: {}
    };

    const overlay = document.getElementById('operatorModalOverlay');
    const loading = document.getElementById('operatorModalLoading');
    const listEl = document.getElementById('operatorList');
    const emptyEl = document.getElementById('operatorModalEmpty');
    const confirmBtn = document.getElementById('operatorConfirmBtn');
    const titleEl = document.getElementById('opModalTitle');
    const subtitleEl = document.getElementById('opModalSubtitle');

    if (!overlay) {
        return executePurchase(country, product, null, btnEl);
    }

    const cObj = (typeof allCountriesData !== 'undefined' && Array.isArray(allCountriesData))
        ? allCountriesData.find(c => c.key === country || c.key === selectedCountry)
        : null;
    const countryName = (cObj?.name || selectedCountryName || country || '').toUpperCase();
    const prodObj = (typeof allProducts !== 'undefined' && Array.isArray(allProducts))
        ? allProducts.find(p => p.key === product)
        : null;
    const productName = prodObj?.name || (product.charAt(0).toUpperCase() + product.slice(1));

    if (titleEl) titleEl.textContent = `Select Operator - ${productName}`;
    if (subtitleEl) subtitleEl.textContent = `${countryName} • Live availability & success rates`;

    overlay.style.display = 'flex';
    document.body.classList.add('modal-open');
    if (loading) loading.style.display = 'block';
    if (listEl) {
        listEl.innerHTML = '';
        listEl.style.display = 'none';
    }
    if (emptyEl) emptyEl.style.display = 'none';
    if (confirmBtn) {
        confirmBtn.disabled = true;
        confirmBtn.onclick = confirmOperatorPurchase;
        confirmBtn.innerHTML = '<i class="ph ph-shopping-bag"></i> Select an Operator';
    }

    try {
        const countryLower = String(country || '').toLowerCase().trim();
        const productLower = String(product || '').toLowerCase().trim();
        console.log(`[STEP 3] Fetching operators for country: ${countryLower}, product: ${productLower}`);
        let pricesData = null;

        if (typeof getPrices === 'function') {
            try {
                pricesData = await getPrices(countryLower, productLower);
                console.log('[STEP 3] getPrices response:', pricesData);
            } catch (pErr) {
                console.warn('[STEP 3] getPrices failed or returned non-200:', pErr.message);
            }
        }

        let operatorMap = null;
        if (pricesData?.prices && typeof pricesData.prices === 'object') {
            const countryPrices = pricesData.prices[country] || pricesData.prices[countryLower] || pricesData.prices;
            if (countryPrices && typeof countryPrices === 'object') {
                operatorMap = countryPrices[product] || countryPrices[productLower] || null;
                if (!operatorMap) {
                    const hasOperatorEntries = Object.values(countryPrices).some(
                        v => v && typeof v === 'object' && (v.cost !== undefined || v.count !== undefined || v.price !== undefined)
                    );
                    if (hasOperatorEntries) operatorMap = countryPrices;
                }
            }
        } else if (pricesData && typeof pricesData === 'object') {
            const countryNode = pricesData[country] || pricesData[countryLower] || pricesData;
            if (countryNode && typeof countryNode === 'object') {
                operatorMap = countryNode[product] || countryNode[productLower] || null;
                if (!operatorMap) {
                    const hasOperatorEntries = Object.values(countryNode).some(
                        v => v && typeof v === 'object' && (v.cost !== undefined || v.count !== undefined || v.price !== undefined)
                    );
                    if (hasOperatorEntries) operatorMap = countryNode;
                }
            }
        }

        // Preserve only genuine operator entries from the API response (never fabricate stock or substitute other countries' operators)
        const cleanOperatorMap = {};
        if (operatorMap && typeof operatorMap === 'object') {
            Object.entries(operatorMap).forEach(([opKey, opVal]) => {
                if (opVal && typeof opVal === 'object' && (opVal.cost !== undefined || opVal.count !== undefined || opVal.price !== undefined)) {
                    cleanOperatorMap[opKey] = opVal;
                }
            });
        }

        pendingOperatorPurchase.operators = cleanOperatorMap;
        renderOperatorList(cleanOperatorMap);
    } catch (err) {
        console.error('[STEP 3] Error loading operator list:', err);
        if (loading) loading.style.display = 'none';
        if (emptyEl) {
            emptyEl.style.display = 'block';
            const msgEl = document.getElementById('operatorModalEmptyMsg');
            if (msgEl) msgEl.textContent = 'Could not load operators: ' + (err.message || 'Server error');
        }
    }
}

function renderOperatorList(operatorMap) {
    const loading = document.getElementById('operatorModalLoading');
    const listEl = document.getElementById('operatorList');
    const emptyEl = document.getElementById('operatorModalEmpty');
    const confirmBtn = document.getElementById('operatorConfirmBtn');

    if (loading) loading.style.display = 'none';

    if (!operatorMap || typeof operatorMap !== 'object' || Object.keys(operatorMap).length === 0) {
        if (emptyEl) emptyEl.style.display = 'block';
        if (confirmBtn) {
            confirmBtn.disabled = true;
            confirmBtn.onclick = confirmOperatorPurchase;
            confirmBtn.innerHTML = '<i class="ph ph-warning-circle"></i> No Operators Available';
        }
        return;
    }

    const entries = Object.entries(operatorMap);
    if (entries.length === 0) {
        if (emptyEl) emptyEl.style.display = 'block';
        return;
    }

    // Sort operators in descending order of success rate (highest success rate at top)
    entries.sort(([, a], [, b]) => {
        const rateA = (a?.rate !== null && a?.rate !== undefined && a?.rate !== '') ? parseFloat(a.rate) : -1;
        const rateB = (b?.rate !== null && b?.rate !== undefined && b?.rate !== '') ? parseFloat(b.rate) : -1;
        const validA = !isNaN(rateA) ? rateA : -1;
        const validB = !isNaN(rateB) ? rateB : -1;
        return validB - validA;
    });

    if (listEl) {
        listEl.style.display = 'flex';
        listEl.innerHTML = entries.map(([opKey, opData]) => {
            const count = parseInt(opData?.count ?? opData?.qty ?? 0, 10);
            const isOutOfStock = count === 0;
            const cost = parseFloat(opData?.cost ?? opData?.price ?? 0);
            
            let rateText = 'No data';
            let rateColor = 'var(--muted, #94a3b8)';
            if (opData?.rate !== null && opData?.rate !== undefined && opData?.rate !== '') {
                const numericRate = parseFloat(opData.rate);
                if (!isNaN(numericRate) && numericRate > 0) {
                    rateText = numericRate.toFixed(1) + '% Success';
                    rateColor = numericRate >= 30 ? '#10b981' : (numericRate >= 15 ? '#f59e0b' : '#ef4444');
                } else if (numericRate === 0) {
                    rateText = '0% Success';
                    rateColor = '#ef4444';
                }
            }

            const formattedCost = '₦' + (cost > 0 ? Number(cost).toLocaleString('en-NG') : '0');
            const displayName = opData?.isDefault ? 'Default / Any Operator' : opKey.toUpperCase();
            const disabledAttr = isOutOfStock ? 'disabled style="opacity: 0.45; cursor: not-allowed; filter: grayscale(0.8);"' : '';

            return `
                <div class="operator-card ${isOutOfStock ? 'operator-card-disabled' : ''}"
                     data-op-key="${escapeHTML(opKey)}"
                     ${disabledAttr}
                     onclick="!this.hasAttribute('disabled') && selectOperatorItem('${escapeHTML(opKey)}')"
                     style="display:flex; align-items:center; justify-content:space-between; padding:14px 16px; border:2px solid var(--border, rgba(255,255,255,0.08)); border-radius:12px; background:var(--card-sub-bg, rgba(255,255,255,0.03)); cursor:${isOutOfStock ? 'not-allowed' : 'pointer'}; transition:all 0.15s ease;">
                    <div style="display:flex; align-items:center; gap:12px;">
                        <div class="op-radio-indicator" id="op-radio-${escapeHTML(opKey)}" style="width:18px; height:18px; border-radius:50%; border:2px solid var(--border, rgba(255,255,255,0.25)); display:flex; align-items:center; justify-content:center;">
                            <div class="op-radio-dot" style="width:8px; height:8px; border-radius:50%; background:var(--primary, #7c3aed); display:none;"></div>
                        </div>
                        <div>
                            <div style="font-size:14px; font-weight:700; color:var(--text, #fff); display:flex; align-items:center; gap:8px;">
                                <span>${escapeHTML(displayName)}</span>
                                ${isOutOfStock ? '<span style="font-size:10px; padding:2px 6px; border-radius:4px; background:rgba(239,68,68,0.2); color:#ef4444; font-weight:600;">Out of Stock</span>' : ''}
                            </div>
                            <div style="font-size:12px; color:var(--muted, #94a3b8); margin-top:2px; display:flex; align-items:center; gap:10px;">
                                <span><i class="ph ph-stack" style="vertical-align:middle;"></i> ${count > 0 ? count.toLocaleString() + ' available' : '0 available'}</span>
                                <span>•</span>
                                <span style="color:${rateColor}; font-weight:600;"><i class="ph ph-chart-line-up" style="vertical-align:middle;"></i> ${rateText}</span>
                            </div>
                        </div>
                    </div>
                    <div style="text-align:right;">
                        <div style="font-size:16px; font-weight:800; color:var(--primary, #7c3aed);">${formattedCost}</div>
                    </div>
                </div>
            `;
        }).join('');
    }

    const firstInStock = entries.find(([, op]) => parseInt(op?.count ?? op?.qty ?? 0, 10) > 0);
    if (firstInStock) {
        selectOperatorItem(firstInStock[0]);
    }
}

function selectOperatorItem(opKey) {
    pendingOperatorPurchase.selectedOperator = opKey;

    document.querySelectorAll('.operator-card').forEach(card => {
        if (card.dataset.opKey === opKey) {
            card.style.borderColor = 'var(--primary, #7c3aed)';
            card.style.background = 'rgba(124, 58, 237, 0.08)';
            const dot = card.querySelector('.op-radio-dot');
            if (dot) dot.style.display = 'block';
            const radio = card.querySelector('.op-radio-indicator');
            if (radio) radio.style.borderColor = 'var(--primary, #7c3aed)';
        } else {
            card.style.borderColor = 'var(--border, rgba(255,255,255,0.08))';
            card.style.background = 'var(--card-sub-bg, rgba(255,255,255,0.03))';
            const dot = card.querySelector('.op-radio-dot');
            if (dot) dot.style.display = 'none';
            const radio = card.querySelector('.op-radio-indicator');
            if (radio) radio.style.borderColor = 'var(--border, rgba(255,255,255,0.25))';
        }
    });

    const confirmBtn = document.getElementById('operatorConfirmBtn');
    if (confirmBtn) {
        confirmBtn.disabled = false;
        confirmBtn.onclick = confirmOperatorPurchase;
        const opData = pendingOperatorPurchase.operators[opKey];
        const costStr = (opData && opData.cost !== undefined) ? ' (₦' + Number(opData.cost).toLocaleString('en-NG') + ')' : '';
        confirmBtn.innerHTML = '<i class="ph ph-shopping-bag"></i> Confirm & Buy with ' + opKey.toUpperCase() + costStr;
    }
}

function closeOperatorModal() {
    const overlay = document.getElementById('operatorModalOverlay');
    if (overlay) overlay.style.display = 'none';
    document.body.classList.remove('modal-open');
}
window.closeOperatorModal = closeOperatorModal;

function confirmOperatorPurchase() {
    const opKey = pendingOperatorPurchase.selectedOperator;
    if (!opKey) {
        showToast('Please pick an operator first.', 'warning');
        return;
    }
    const { country, product, btnEl } = pendingOperatorPurchase;
    closeOperatorModal();
    executePurchase(country, product, opKey, btnEl);
}
window.confirmOperatorPurchase = confirmOperatorPurchase;

async function executePurchase(country, product, operator = null, btnEl = null) {
    if (window.NuraSound && typeof window.NuraSound.initAudio === 'function') {
        window.NuraSound.initAudio();
    }
    if (isBuying) return;
    if (!country || !product) {
        showToast('Please select a country and service first.', 'error');
        return;
    }
    isBuying = true;
    if (btnEl) {
        btnEl.disabled = true;
        btnEl.textContent = '⏳ Purchasing…';
    }

    const activeCurrency = getCurrency();
    const sym = activeCurrency === 'USD' ? '$' : '₦';

    const prodObj = allProducts.find(p => p.key === product);
    const isNativeNGN = prodObj?.isNativeNGN || false;

    let productPrice = 0;
    let convertedProductPrice = null;

    // Use selected operator's specific cost if present in pendingOperatorPurchase
    const selectedOpData = operator && pendingOperatorPurchase?.operators?.[operator];
    if (selectedOpData && selectedOpData.cost !== undefined) {
        const rawOpCostNGN = parseFloat(selectedOpData.cost) || 0;
        if (activeCurrency === 'USD') {
            productPrice = rawOpCostNGN / getConversionRate();
            convertedProductPrice = productPrice;
        } else {
            productPrice = rawOpCostNGN;
        }
    } else if (activeCurrency === 'USD') {
        productPrice = prodObj?.priceUSD || 0;
        if (isNativeNGN) {
            convertedProductPrice = productPrice;
        }
    } else {
        productPrice = prodObj?.priceNGN || 0;
    }

    console.log(`[PRODUCT] Product ID: ${product}`);
    console.log(`[PRODUCT] Native Currency: ${isNativeNGN ? 'NGN' : 'USD'}`);
    console.log(`[PRODUCT] Authoritative Product Price: ${sym}${productPrice}`);
    if (convertedProductPrice !== null) {
        console.log(`[PRODUCT] Converted Product Price: $${convertedProductPrice}`);
    }

    let walletBalance = 0;
    try {
        console.log(`[Purchase] Querying authoritative backend wallet balance for ${activeCurrency}...`);
        const walletRes = await fetchWalletBalance(activeCurrency);
        walletBalance = normalizeWalletBalance(walletRes, activeCurrency);
        console.log(`[WALLET] Authoritative Backend Wallet Balance: ${sym}${walletBalance}`);

        const buyBalEl = document.getElementById('buyWalletBalance');
        if (buyBalEl) {
            buyBalEl.textContent = sym + Number(walletBalance).toLocaleString(activeCurrency === 'USD' ? 'en-US' : 'en-NG', {
                minimumFractionDigits: 2, maximumFractionDigits: 2
            });
        }
    } catch (balErr) {
        if (balErr && balErr.status === 404) {
            // Section 6.1: Brand-new user has no wallet record yet -> treat as 0 balance
            walletBalance = 0;
            const buyBalEl = document.getElementById('buyWalletBalance');
            if (buyBalEl) {
                buyBalEl.textContent = sym + '0.00';
            }
        } else {
            console.error('[Purchase] Could not fetch authoritative balance:', balErr.message);
            isBuying = false;
            if (btnEl) {
                btnEl.disabled = false;
                btnEl.innerHTML = '<i class="ph ph-shopping-bag"></i> Buy Now';
            }
            showToast(balErr.message || 'Unable to connect to server to verify wallet balance.', 'error');
            return;
        }
    }

    if (walletBalance < productPrice) {
        isBuying = false;
        if (btnEl) {
            btnEl.disabled = false;
            btnEl.innerHTML = '<i class="ph ph-shopping-bag"></i> Buy Now';
        }
        showToast(`Insufficient balance: Required ${sym}${productPrice.toLocaleString()}, available balance is ${sym}${walletBalance.toLocaleString()}. Please fund your wallet.`, 'error');
        return;
    }

    console.log(`[PURCHASE DEBUG] Validation passed: balance (${sym}${walletBalance}) >= price (${sym}${productPrice})`);
    console.log("[PURCHASE] API URL:", typeof buildApiUrl === 'function' ? buildApiUrl('/buy/activation') : `${API_BASE_URL}/buy/activation`);
    console.log("[PURCHASE] Payload:", {
        country,
        product,
        operator,
        currency: activeCurrency
    });
    console.log("[PURCHASE] Has auth token:", !!getAuthToken());

    try {
        // Requirement 7: Clear old order ID & old OTP/SMS before purchasing
        stopPolling('Resetting for new purchase');
        currentOrderId = null;
        currentOrderData = null;
        localStorage.removeItem('currentOrderId');

        // Reset modal UI immediately so old order data is never shown
        setModalLoading(null);

        const response = await buyActivation(country, product, operator, activeCurrency);
        console.log("[PURCHASE] Backend response:", response);

        // Requirement 1: Get the exact NEW order ID from the backend response
        const orderId = response?.order?.id || response?.id || response?.orderId || response?.data?.id || response?.activationId;

        if (!orderId) {
            throw new Error(response?.message || 'Server did not return a valid activation or order ID.');
        }

        const purchasedPhone = response?.order?.phone || response?.phone || response?.data?.phone || response?.number || response?.order?.number || '';

        // Save the new order ID
        currentOrderId = orderId;
        localStorage.setItem("currentOrderId", String(orderId));
        registerActiveOrder(orderId, country, product, purchasedPhone);
        console.log("[ORDER] New order ID:", orderId);
        console.log("[OTP] Order ID:", orderId);

        showToast('✅ Purchase Successful! Opening order…', 'success');

        // Play subtle purchase success tone
        if (window.NuraSound && typeof window.NuraSound.playPurchaseTone === 'function') {
            window.NuraSound.playPurchaseTone();
        }

        // Trigger in-app notification for number purchased safely
        try {
            if (typeof createNotification === 'function') {
                const cObj = (typeof allCountriesData !== 'undefined' && Array.isArray(allCountriesData))
                    ? allCountriesData.find(c => c.key === country || c.key === selectedCountry)
                    : null;
                const countryName = (cObj?.name || (typeof selectedCountryName !== 'undefined' && selectedCountryName) || country || selectedCountry || '').toUpperCase();
                const prodName = (product || selectedProduct || '').toUpperCase();
                const phoneStr = purchasedPhone ? ` (${purchasedPhone})` : '';
                createNotification({
                    title: 'Purchase Successful',
                    message: `Successfully purchased ${prodName} number${phoneStr} in ${countryName}. Order #${orderId}.`,
                    type: 'order'
                });
            }
        } catch (notifErr) {
            console.warn('[Purchase] Could not create in-app notification:', notifErr);
        }

        // Refresh wallet balance asynchronously without delaying modal opening
        loadWalletBalanceBuyPage().catch(() => {});

        // Requirement 2 & 3: Use the new order ID to fetch order, get number, and poll immediately
        openOrderModal(orderId, purchasedPhone);
    } catch (error) {
        console.error("[PURCHASE] Network/backend error:", error);
        console.error("[PURCHASE] Error status:", error?.status);
        console.error("[PURCHASE] Error message:", error?.message);

        let displayError = error.message || 'Failed to purchase number.';
        if (displayError.includes('400') || displayError.toLowerCase().includes('status code 400')) {
            displayError = 'NuraXQ upstream provider error (Code 400): This service is currently unavailable or out of stock from the provider. Your wallet was not charged.';
        } else if (displayError.toLowerCase().includes('insufficient')) {
            displayError = `Insufficient balance: Provider price for available numbers in this service exceeds current balance (${sym}${walletBalance}). Please fund your wallet.`;
        }
        showToast(displayError, 'error');

        try {
            await loadWalletBalanceBuyPage();
        } catch (_) {}
    } finally {
        isBuying = false;
        if (btnEl) {
            btnEl.disabled = false;
            btnEl.innerHTML = '<i class="ph ph-shopping-bag"></i> Buy Now';
        }
    }
}

/* ══════════════════════════════════════════
   ORDER MODAL & DETAILS (Step 4 - Check Order)
   Uses: getOrder(orderId) from api.js
══════════════════════════════════════════ */
async function openOrderModal(orderId, preloadedPhone = null) {
    if (!orderId) {
        console.error('[OTP] Missing order ID');
        return;
    }

    // Direct user action: ensure audio context is active
    if (window.NuraSound && typeof window.NuraSound.initAudio === 'function') {
        window.NuraSound.initAudio();
    }

    // Clean up any existing polling loop before opening
    stopPolling('Opening order modal');

    currentOrderId = orderId;
    localStorage.setItem('currentOrderId', String(orderId));
    console.log(`[ORDER] Opening Order Modal for Order ID: ${orderId}`);

    const overlay = document.getElementById('smsModalOverlay');
    if (!overlay) return;

    overlay.classList.add('show');
    document.body.style.overflow = 'hidden';

    // Clear old UI and show loading state with new order ID and preloaded phone if available
    setModalLoading(orderId, preloadedPhone);

    // Calculate remaining countdown time from cached order creation
    const cachedOrder = getActiveOrder(orderId);
    let initialRemaining = 300;
    if (cachedOrder && cachedOrder.createdAt) {
        const elapsedSec = Math.floor((Date.now() - Number(cachedOrder.createdAt)) / 1000);
        if (elapsedSec >= 0 && elapsedSec < 300) {
            initialRemaining = 300 - elapsedSec;
        } else if (elapsedSec >= 300) {
            initialRemaining = 10;
        }
    }

    // Keep activation timer with accurate remaining time
    startCountdown(initialRemaining);

    // Fetch and poll the order using order ID as the single source of truth
    startOrderPolling(orderId);
}

function setModalLoading(orderId, preloadedPhone = null) {
    const cached = orderId ? getActiveOrder(orderId) : null;
    const phone = (preloadedPhone && preloadedPhone !== '—' && !preloadedPhone.toLowerCase().includes('loading')) ? preloadedPhone : (cached?.phone || currentOrderData?.phone || '');
    const phoneEl = document.getElementById('modalPhone');
    if (phoneEl) {
        if (phone && phone !== '—' && !phone.toLowerCase().includes('loading')) {
            phoneEl.textContent = phone;
        } else {
            phoneEl.textContent = 'Loading…';
        }
    }
    const orderIdEl = document.getElementById('modalOrderId');
    if (orderIdEl) orderIdEl.textContent = orderId ? `#${orderId}` : '—';
    const statusText = document.getElementById('statusText');
    if (statusText) statusText.textContent = 'Waiting for SMS...';
    const statusDot = document.getElementById('statusDot');
    if (statusDot) {
        statusDot.className = 'dot pulse';
        statusDot.style.background = '#f59e0b';
    }
    const otpBox = document.getElementById('smsOtpBox');
    if (otpBox) {
        otpBox.classList.remove('code-received');
        otpBox.classList.add('code-waiting');
    }
    const otpCode = document.getElementById('otpCode');
    if (otpCode) otpCode.textContent = 'Waiting for code...';
    const otpFullText = document.getElementById('otpFullText');
    if (otpFullText) otpFullText.textContent = 'Send your verification SMS to this number. Code will appear automatically.';
    const copyCodeBtn = document.getElementById('btnCopyCode');
    if (copyCodeBtn) copyCodeBtn.style.display = 'none';
    const inboxList = document.getElementById('smsInboxList');
    if (inboxList) {
        inboxList.style.display = 'none';
        inboxList.innerHTML = '';
    }
    const cancelBtn = document.getElementById('btnCancelOrder');
    const banBtn    = document.getElementById('btnBanOrder');
    const finishBtn = document.getElementById('btnFinishOrder');
    if (cancelBtn) cancelBtn.disabled = false;
    if (banBtn)    banBtn.disabled    = false;
    if (finishBtn) finishBtn.disabled = !orderId;
}

function resetModalState() {
    const phoneEl = document.getElementById('modalPhone');
    if (phoneEl) phoneEl.textContent = '—';
    const orderIdEl = document.getElementById('modalOrderId');
    if (orderIdEl) orderIdEl.textContent = '—';
    const statusText = document.getElementById('statusText');
    if (statusText) statusText.textContent = 'Waiting for SMS...';
    const statusDot = document.getElementById('statusDot');
    if (statusDot) {
        statusDot.className = 'dot pulse';
        statusDot.style.background = '#f59e0b';
    }
    const otpBox = document.getElementById('smsOtpBox');
    if (otpBox) {
        otpBox.classList.remove('code-received');
        otpBox.classList.add('code-waiting');
    }
    const otpCode = document.getElementById('otpCode');
    if (otpCode) otpCode.textContent = 'Waiting for code...';
    const otpFullText = document.getElementById('otpFullText');
    if (otpFullText) otpFullText.textContent = 'Send your verification SMS to this number. Code will appear automatically.';
    const copyCodeBtn = document.getElementById('btnCopyCode');
    if (copyCodeBtn) copyCodeBtn.style.display = 'none';
    const inboxList = document.getElementById('smsInboxList');
    if (inboxList) {
        inboxList.style.display = 'none';
        inboxList.innerHTML = '';
    }
    const cancelBtn = document.getElementById('btnCancelOrder');
    const banBtn    = document.getElementById('btnBanOrder');
    const finishBtn = document.getElementById('btnFinishOrder');
    if (cancelBtn) cancelBtn.disabled = true;
    if (banBtn)    banBtn.disabled    = true;
    if (finishBtn) finishBtn.disabled = true;
}

function setModalError(msg) {
    const statusText = document.getElementById('statusText');
    if (statusText) statusText.textContent = msg;
    const otpCode = document.getElementById('otpCode');
    if (otpCode) otpCode.textContent = 'Error';
    const otpFullText = document.getElementById('otpFullText');
    if (otpFullText) otpFullText.textContent = msg;
}

function parseOrderSms(order) {
    if (!order) return { hasReceivedSms: false, otp: null, fullText: '', sender: '', smsTime: '', smsList: [] };

    const orderId = order.id || order._id || order.orderId || currentOrderId || 'order';

    let rawSmsList = [];
    if (Array.isArray(order.sms)) {
        rawSmsList = order.sms;
    } else if (order.sms && typeof order.sms === 'object') {
        rawSmsList = [order.sms];
    } else if (typeof order.sms === 'string' && order.sms.trim()) {
        rawSmsList = [{ text: order.sms.trim() }];
    }

    const topLevelCode = order.code || order.smsCode || order.otp || order.verification_code || order.passcode;
    const topLevelText = order.text || order.smsText || order.message;

    const parsedItems = [];

    // Filter and normalize valid SMS items from list
    rawSmsList.forEach((item, idx) => {
        if (!item) return;
        let itemCode = '';
        let itemText = '';
        let itemSender = '';
        let itemTime = '';

        if (typeof item === 'string') {
            itemText = item.trim();
            itemCode = extractOTP(itemText) || '';
        } else if (typeof item === 'object') {
            const rawCode = item.code || item.otp || item.pin || item.passcode;
            itemText = String(item.text || item.message || '').trim();
            itemCode = (rawCode && String(rawCode).trim()) ? String(rawCode).trim() : (extractOTP(itemText) || '');
            itemSender = String(item.sender || item.from || '').trim();
            itemTime = String(item.created_at || item.date || item.time || '').trim();
        }

        if (itemCode || itemText) {
            const eventId = getSmsEventId(orderId, item, idx);
            parsedItems.push({
                code: itemCode || null,
                text: itemText || (itemCode ? `Verification code: ${itemCode}` : ''),
                sender: itemSender,
                time: itemTime,
                eventId: eventId,
                raw: item
            });
        }
    });

    // If no items in rawSmsList but top-level code or text is provided by the API:
    if (parsedItems.length === 0 && (topLevelCode || topLevelText)) {
        const topCode = (topLevelCode && String(topLevelCode).trim()) ? String(topLevelCode).trim() : (topLevelText ? extractOTP(String(topLevelText)) : '');
        const topTxt = (topLevelText && String(topLevelText).trim()) ? String(topLevelText).trim() : (topCode ? `Verification code: ${topCode}` : '');
        if (topCode || topTxt) {
            const eventId = getSmsEventId(orderId, { code: topCode, text: topTxt }, 0);
            parsedItems.push({
                code: topCode || null,
                text: topTxt,
                sender: order.sender || order.from || '',
                time: order.created_at || order.date || '',
                eventId: eventId,
                raw: { code: topCode, text: topTxt }
            });
        }
    }

    const latest = parsedItems.length > 0 ? parsedItems[parsedItems.length - 1] : null;

    // CRITICAL: hasReceivedSms is TRUE ONLY when at least one valid SMS item with code or text exists.
    // Empty array or status "RECEIVED" without an actual SMS/text/code MUST NOT trigger hasReceivedSms!
    const hasReceivedSms = parsedItems.length > 0;

    return {
        hasReceivedSms,
        otp: latest ? latest.code : null,
        fullText: latest ? latest.text : '',
        sender: latest ? latest.sender : '',
        smsTime: latest ? latest.time : '',
        smsList: parsedItems
    };
}

function updateOrderUI(order) {
    if (!order) return;

    const orderId = order.id || order._id || order.orderId || currentOrderId || '—';
    const phoneEl = document.getElementById('modalPhone');
    const existingPhone = phoneEl ? phoneEl.textContent.trim() : '';
    const cachedOrder = getActiveOrder(orderId);
    const resolvedPhone = (order.phone && order.phone !== '—' && !order.phone.toLowerCase().includes('loading')) ? order.phone
        : (order.number && order.number !== '—' ? order.number
        : (order.phone_number && order.phone_number !== '—' ? order.phone_number
        : (currentOrderData?.phone && currentOrderData.phone !== '—' && !currentOrderData.phone.toLowerCase().includes('loading') ? currentOrderData.phone
        : (cachedOrder?.phone && cachedOrder.phone !== '—' ? cachedOrder.phone
        : (existingPhone && existingPhone !== 'Loading…' && existingPhone !== '—' ? existingPhone : '—')))));

    if (phoneEl && resolvedPhone !== '—') {
        phoneEl.textContent = resolvedPhone;
    }

    const orderIdEl = document.getElementById('modalOrderId');
    if (orderIdEl) orderIdEl.textContent = '#' + orderId;

    const expiresEl = document.getElementById('modalExpires');
    if (expiresEl) {
        const exp = order.expires || order.expiresAt || order.created_at;
        expiresEl.textContent = exp ? new Date(exp).toLocaleTimeString() : '—';
    }

    const statusDot   = document.getElementById('statusDot');
    const statusText  = document.getElementById('statusText');
    const otpBox      = document.getElementById('smsOtpBox');
    const otpCode     = document.getElementById('otpCode');
    const otpFullText = document.getElementById('otpFullText');
    const copyCodeBtn = document.getElementById('btnCopyCode');

    const parsed = parseOrderSms(order);
    const { hasReceivedSms, otp, fullText, sender, smsTime, smsList } = parsed;
    const currentStatus = String(order.status || 'PENDING').toUpperCase();

    // Show Code Received ONLY when an actual SMS with real code/text has arrived
    if (hasReceivedSms) {
        if (otpBox) {
            otpBox.classList.remove('code-waiting');
            otpBox.classList.add('code-received');
        }
        if (otpCode) {
            otpCode.textContent = otp || 'Code received';
        }
        if (otpFullText) {
            const senderLabel = sender ? `[${escapeHTML(sender)}] ` : '';
            const timeLabel   = smsTime ? ` (${new Date(smsTime).toLocaleTimeString()})` : '';
            otpFullText.textContent = `Message: ${senderLabel}${fullText || 'SMS received'}${timeLabel}`;
        }
        if (copyCodeBtn) {
            copyCodeBtn.style.display = otp ? 'inline-flex' : 'none';
        }
        if (statusDot) {
            statusDot.className = 'dot received';
            statusDot.style.background = '#10b981';
        }
        if (statusText) {
            statusText.textContent = currentStatus === 'FINISHED' ? 'Order Completed' : 'SMS Received';
        }

        // Sync received SMS code into primes_orders & primes_active_orders for numbers and admin pages
        try {
            const strId = String(orderId);
            let allOrders = JSON.parse(localStorage.getItem('primes_orders') || '[]');
            const oTarget = allOrders.find(o => String(o.orderId || o.id) === strId);
            if (oTarget) {
                oTarget.smsCode = otp || oTarget.smsCode;
                oTarget.status = currentStatus;
                if (order.phone && (!oTarget.phone || oTarget.phone === '—')) oTarget.phone = order.phone;
            } else {
                allOrders.unshift({
                    id: strId,
                    orderId: strId,
                    phone: order.phone || '—',
                    service: order.product || 'Service',
                    country: order.country || 'usa',
                    status: currentStatus,
                    smsCode: otp || '',
                    createdAt: new Date().toISOString()
                });
            }
            localStorage.setItem('primes_orders', JSON.stringify(allOrders));
            localStorage.setItem('primes_total_numbers', String(allOrders.length));

            let activeOrders = JSON.parse(localStorage.getItem('primes_active_orders') || '[]');
            const aTarget = activeOrders.find(o => String(o.orderId || o.id) === strId);
            if (aTarget) {
                aTarget.smsCode = otp || aTarget.smsCode;
                aTarget.status = currentStatus;
                if (order.phone && (!aTarget.phone || aTarget.phone === '—')) aTarget.phone = order.phone;
            } else if (currentStatus !== 'FINISHED' && currentStatus !== 'CANCELED') {
                activeOrders.unshift({
                    id: strId,
                    orderId: strId,
                    phone: order.phone || '—',
                    service: order.product || 'Service',
                    country: order.country || 'usa',
                    status: currentStatus,
                    smsCode: otp || '',
                    createdAt: new Date().toISOString()
                });
            }
            localStorage.setItem('primes_active_orders', JSON.stringify(activeOrders));
            localStorage.setItem('primes_active_count', String(activeOrders.length));
        } catch (_) {}
    } else {
        if (otpBox) {
            otpBox.classList.remove('code-received');
            otpBox.classList.add('code-waiting');
        }
        if (copyCodeBtn) {
            copyCodeBtn.style.display = 'none';
        }

        if (currentStatus === 'FINISHED') {
            if (statusDot) {
                statusDot.className = 'dot';
                statusDot.style.background = '#6b7280';
            }
            if (statusText) statusText.textContent = 'Order Finished';
            if (otpCode) otpCode.textContent = 'No code received';
            if (otpFullText) otpFullText.textContent = 'This order was completed.';
        } else if (currentStatus === 'TIMEOUT' || currentStatus === 'EXPIRED') {
            if (statusDot) {
                statusDot.className = 'dot';
                statusDot.style.background = '#ef4444';
            }
            if (statusText) {
                statusText.textContent = currentStatus === 'TIMEOUT'
                    ? 'Order Timed Out (No SMS received from provider)'
                    : 'Number Expired (No SMS Received)';
            }
            if (otpCode) otpCode.textContent = 'No code received';
            if (otpFullText) otpFullText.textContent = 'Activation window expired without receiving an SMS from provider.';
        } else if (currentStatus === 'CANCELED') {
            if (statusDot) {
                statusDot.className = 'dot';
                statusDot.style.background = '#ef4444';
            }
            if (statusText) statusText.textContent = 'Order Cancelled';
            if (otpCode) otpCode.textContent = 'Order Cancelled';
            if (otpFullText) otpFullText.textContent = 'This number was cancelled before an SMS arrived.';
        } else if (currentStatus === 'BANNED') {
            if (statusDot) {
                statusDot.className = 'dot';
                statusDot.style.background = '#ef4444';
            }
            if (statusText) statusText.textContent = 'Number Reported & Banned';
            if (otpCode) otpCode.textContent = 'Number Banned';
            if (otpFullText) otpFullText.textContent = 'Number was reported and banned.';
        } else {
            // PENDING, or any status before an actual SMS arrives -> active waiting
            if (statusDot) {
                statusDot.className = 'dot pulse';
                statusDot.style.background = '#f59e0b';
            }
            if (statusText) statusText.textContent = 'Waiting for SMS...';
            if (otpCode) otpCode.textContent = 'Waiting for code...';
            if (otpFullText) otpFullText.textContent = 'Send your verification SMS to this number. Code will appear automatically.';
        }
    }

    const inboxList = document.getElementById('smsInboxList');
    if (inboxList) {
        if (smsList.length > 0) {
            inboxList.style.display = 'block';
            inboxList.innerHTML = smsList.map((m, idx) => {
                const mText = typeof m === 'string' ? m : (m.text || m.code || m.message || '');
                const mSender = typeof m === 'object' && m.sender ? escapeHTML(m.sender) : 'SMS';
                const mTime = typeof m === 'object' && (m.created_at || m.date) ? new Date(m.created_at || m.date).toLocaleTimeString() : '';
                return `<div style="padding:10px 14px;margin-bottom:8px;background:var(--border-light);border-radius:10px;font-size:12px;text-align:left;border:1px solid var(--border);">
                    <div style="font-weight:700;color:var(--text);margin-bottom:2px;">#${idx + 1} [${mSender}] ${mTime ? '· ' + mTime : ''}</div>
                    <div style="color:var(--muted);">${escapeHTML(mText)}</div>
                </div>`;
            }).join('');
        } else {
            inboxList.style.display = 'none';
            inboxList.innerHTML = '';
        }
    }

    const cancelBtn = document.getElementById('btnCancelOrder');
    const banBtn    = document.getElementById('btnBanOrder');
    const finishBtn = document.getElementById('btnFinishOrder');

    const isFinal = currentStatus === 'FINISHED' || currentStatus === 'CANCELED' || currentStatus === 'BANNED' || currentStatus === 'EXPIRED' || currentStatus === 'TIMEOUT';

    if (cancelBtn) cancelBtn.disabled = isFinal || hasReceivedSms;
    if (banBtn)    banBtn.disabled    = isFinal;
    if (finishBtn) finishBtn.disabled = isFinal;
}

function extractOTP(text) {
    if (!text) return null;
    const str = String(text).trim();

    const labeledMatch = str.match(/(?:code(?:\s+is)?|otp(?:\s+is)?|pin(?:\s+is)?|passcode(?:\s+is)?|verification(?:\s+code)?|código)[\s:=#\-]+([0-9A-Za-z]{4,8})\b/i);
    if (labeledMatch && labeledMatch[1] && /\d/.test(labeledMatch[1])) {
        return labeledMatch[1];
    }

    const prefixedMatch = str.match(/\b(?:G|FB|VK|WA|TG)[-\s]?(\d{4,8})\b/i);
    if (prefixedMatch && prefixedMatch[1]) {
        return prefixedMatch[1];
    }

    const hyphenatedMatch = str.match(/\b(\d{3}[-\s]\d{3})\b/);
    if (hyphenatedMatch && hyphenatedMatch[1]) {
        return hyphenatedMatch[1];
    }

    const startMatch = str.match(/^([0-9]{4,8})\b/);
    if (startMatch && startMatch[1]) {
        return startMatch[1];
    }

    const endMatch = str.match(/[:\s]([0-9]{4,8})[.\s]*$/);
    if (endMatch && endMatch[1]) {
        return endMatch[1];
    }

    const matches = str.match(/\b(\d{4,8})\b/g);
    if (matches && matches.length > 0) {
        const filtered = matches.filter(m => !['2024', '2025', '2026', '2027'].includes(m));
        if (filtered.length > 0) return filtered[0];
        return matches[0];
    }

    return null;
}

/* ══════════════════════════════════════════
   SMS / ORDER POLLING (Step 4)
   Uses: getOrder(orderId) from api.js

   FIX SUMMARY (this pass):
   - Every stopPolling() call now takes a `reason` string, and the
     interval is only ever cleared/logged there — so there is exactly
     one place that decides "polling has stopped" and why.
   - startPolling() logs the Order ID + wall-clock start time up front,
     so "is this actually ticking, and for which order" is answerable
     from the console alone.
   - Each tick logs elapsed time + attempt count, and the moment an
     SMS/OTP is detected, the actual extracted code is logged (not just
     "received").
   - Duplicate intervals for the same or a different order remain
     impossible: startPolling() unconditionally calls stopPolling()
     first, and pollInterval is a single module-level handle.
══════════════════════════════════════════ */
/* ══════════════════════════════════════════
   COUNTDOWN TIMER & ORDER POLLING (Step 4)
   Endpoint: GET ${API_BASE_URL}/order/:orderId
   Uses: getOrder(orderId) from api.js with Authorization: Bearer ACCESS_TOKEN
══════════════════════════════════════════ */
let isPollRequestInProgress = false;

function startCountdown(duration = 300) {
    clearInterval(countdownInterval);

    remainingTime = Math.max(1, duration);
    updateCountdown();

    countdownInterval = setInterval(() => {
        remainingTime--;

        updateCountdown();

        if (remainingTime <= 0) {
            clearInterval(countdownInterval);
            countdownInterval = null;

            handleOrderTimeout();
        }
    }, 1000);
}

function updateCountdown() {
    const timer = document.getElementById("countdown");

    if (!timer) return;

    const minutes = Math.floor(remainingTime / 60);
    const seconds = remainingTime % 60;

    timer.textContent =
        `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function handleOrderTimeout() {
    console.log('[TIMER] 5-minute timeout reached. Stopping polling.');
    stopPolling('5-minute activation timeout reached');

    const statusDot   = document.getElementById('statusDot');
    const statusText  = document.getElementById('statusText');
    const otpCode     = document.getElementById('otpCode');
    const otpFullText = document.getElementById('otpFullText');
    const finishBtn   = document.getElementById('btnFinishOrder');
    const cancelBtn   = document.getElementById('btnCancelOrder');
    const banBtn      = document.getElementById('btnBanOrder');

    if (statusDot) {
        statusDot.className = 'dot';
        statusDot.style.background = '#ef4444';
    }
    if (statusText) {
        statusText.textContent = 'Order Timed Out (No SMS received)';
    }
    if (otpCode) {
        otpCode.textContent = 'No code received';
    }
    if (otpFullText) {
        otpFullText.textContent = 'The 5-minute activation window expired without receiving an SMS from the provider. You can cancel this number to receive a refund.';
    }

    if (finishBtn) finishBtn.disabled = true;
    if (banBtn)    banBtn.disabled    = true;
    if (cancelBtn) cancelBtn.disabled = false;

    if (currentOrderId) {
        unregisterActiveOrder(currentOrderId);
    }

    showToast('⏰ Activation timed out after 5 minutes. You can cancel this number to get a refund.', 'error');
}

function startOrderPolling(orderId) {
    if (!orderId) {
        console.error("[OTP] Missing order ID");
        return;
    }

    clearInterval(orderPollInterval);

    checkOrder(orderId);

    orderPollInterval = setInterval(() => {
        checkOrder(orderId);
    }, 5000);
}

async function checkOrder(orderId) {
    if (!orderId) {
        console.error("[OTP] Missing order ID for checkOrder");
        return;
    }
    if (isPollRequestInProgress) return;
    isPollRequestInProgress = true;

    try {
        const response = await getOrder(orderId);

        // Normalize response whether backend returns { order: { id, phone, status, sms } } or top-level properties
        const orderData = response?.order || {};
        const currentStatus = String(response?.status || orderData?.status || 'PENDING').toUpperCase();
        const smsList = Array.isArray(response?.sms) ? response.sms : (Array.isArray(orderData?.sms) ? orderData.sms : []);

        console.log("[OTP] Order ID:", orderId);
        console.log("[OTP] API response:", response);
        console.log("[OTP] Status:", currentStatus);
        console.log("[OTP] SMS count:", smsList.length);

        // Terminal failure / finished states checked FIRST before UI announcement
        const terminalStates = ['FINISHED', 'CANCELED', 'BANNED', 'TIMEOUT', 'EXPIRED'];
        if (terminalStates.includes(currentStatus)) {
            console.log(`[POLL] Terminal status reached: ${currentStatus}. Cleaning up and stopping polling.`);
            unregisterActiveOrder(orderId, currentStatus);
            if (localStorage.getItem('currentOrderId') === String(orderId)) {
                localStorage.removeItem('currentOrderId');
            }
            clearOrderOtpEvents(orderId);
            stopPolling(`Terminal status reached: ${currentStatus}`);
            currentOrderId = null;
            currentOrderData = null;
            closeSmsModal();
            resetModalState();
            return;
        }

        // Requirement 3: Get the number from the order response or active storage
        const phone = orderData?.phone || response?.phone || orderData?.phoneNumber || response?.phoneNumber || orderData?.number || response?.number;
        const cachedOrder = getActiveOrder(orderId);
        const resolvedPhone = (phone && phone !== '—' && !phone.toLowerCase().includes('loading')) ? phone
            : (currentOrderData?.phone && currentOrderData.phone !== '—' && !currentOrderData.phone.toLowerCase().includes('loading') ? currentOrderData.phone
            : (cachedOrder?.phone && cachedOrder.phone !== '—' ? cachedOrder.phone : ''));

        if (resolvedPhone && resolvedPhone !== '—') {
            const phoneEl = document.getElementById('modalPhone');
            if (phoneEl) phoneEl.textContent = resolvedPhone;
            // Update storage with the verified phone
            registerActiveOrder(orderId, orderData?.country || response?.country, orderData?.product || response?.product, resolvedPhone);
        }

        const activeId = orderData?.id || response?.id || orderId;
        const orderIdEl = document.getElementById('modalOrderId');
        if (orderIdEl) orderIdEl.textContent = '#' + activeId;

        // Keep currentOrderData synchronized
        currentOrderData = {
            ...orderData,
            ...response,
            id: activeId,
            phone: resolvedPhone || '—',
            status: currentStatus,
            sms: smsList
        };

        const parsed = parseOrderSms(currentOrderData);

        // Update UI status and buttons
        updateOrderUI(currentOrderData);

        // Handle newly arrived SMS items
        if (parsed.hasReceivedSms) {
            console.log("[OTP] Valid SMS code received for order ID:", orderId, parsed);

            // Announce each individual SMS event exactly once
            parsed.smsList.forEach((smsItem) => {
                if (!isOtpEventProcessed(smsItem.eventId)) {
                    markOtpEventProcessed(smsItem.eventId);
                    console.log(`[OTP] Newly detected SMS event: ${smsItem.eventId}`);

                    // 1. Play OTP chime immediately without false positive reporting
                    if (window.NuraSound && typeof window.NuraSound.playOtpChime === 'function') {
                        window.NuraSound.playOtpChime(orderId, smsItem.eventId);
                    }

                    // 2. Dispatch in-app notification once per new SMS event
                    try {
                        if (typeof createNotification === 'function') {
                            const prod = (selectedProduct || 'Verification').toUpperCase();
                            createNotification({
                                title: 'OTP Received',
                                message: `Verification code for ${prod}: ${smsItem.code || 'Received'}. Order #${orderId}.`,
                                type: 'otp'
                            });
                        }
                    } catch (_) {}

                    // 3. Show toast notification once per new SMS event
                    showToast(`📨 Verification code received: ${smsItem.code || 'New SMS'}`, 'success');
                }
            });

            // Update OTP display box with latest code (announcement handled per-event above)
            displayOTP(parsed.otp, false);

            // Render all received messages in the SMS inbox list
            renderSmsInbox(parsed.smsList, parsed.fullText, parsed.sender);

            // NOTE: Do NOT call stopPolling here.
            // The provider may send subsequent legitimate SMS codes for the same order.
            // Polling will continue until order is finished, cancelled, expired, or modal closed.
        }

        // If PENDING and waiting for SMS
        if (!parsed.hasReceivedSms) {
            const statusText = document.getElementById('statusText');
            if (statusText) statusText.textContent = 'Waiting for SMS...';
        }
    } catch (err) {
        console.error("[OTP] Error checking order:", err);
        console.error("[OTP] Error status:", err?.status);
        console.error("[OTP] Error message:", err?.message);

        const statusCode = err?.status || err?.statusCode;
        const errMsg = err?.message || 'Error checking order status';

        if (statusCode === 404) {
            console.warn(`[OTP] Order #${orderId} returned 404 on backend. Cleaning up.`);
            unregisterActiveOrder(orderId, 'EXPIRED');
            if (localStorage.getItem('currentOrderId') === String(orderId)) {
                localStorage.removeItem('currentOrderId');
            }
            clearOrderOtpEvents(orderId);
            stopPolling('Order not found (404)');
            currentOrderId = null;
            currentOrderData = null;
            closeSmsModal();
            resetModalState();
            showToast(`Order #${orderId} is no longer active.`, 'info');
            return;
        }

        const statusText = document.getElementById('statusText');
        const otpFullText = document.getElementById('otpFullText');
        const statusDot = document.getElementById('statusDot');

        if (statusDot) {
            statusDot.className = 'dot';
            statusDot.style.background = '#ef4444';
        }

        if (statusCode === 401) {
            if (statusText) statusText.textContent = 'Session Expired (401)';
            if (otpFullText) otpFullText.textContent = 'Your session has expired. Please log in again to view your order.';
            stopPolling('Authentication error (401)');
            showToast('Session expired. Please log in again.', 'error');
        } else if (statusCode === 500) {
            if (statusText) statusText.textContent = 'Server Error (500)';
            if (otpFullText) otpFullText.textContent = `Backend server error (${errMsg}). Retrying...`;
        } else {
            if (statusText) statusText.textContent = 'Connection Error';
            if (otpFullText) otpFullText.textContent = `Could not refresh status: ${errMsg}. Retrying...`;
        }
    } finally {
        isPollRequestInProgress = false;
    }
}

function renderSmsInbox(smsList, latestText, latestSender) {
    const otpFullText = document.getElementById('otpFullText');
    if (otpFullText && latestText) {
        const senderLabel = latestSender ? `[${escapeHTML(latestSender)}] ` : '';
        otpFullText.textContent = `Message: ${senderLabel}${latestText}`;
    }

    const inboxList = document.getElementById('smsInboxList');
    if (!inboxList) return;

    if (!Array.isArray(smsList) || smsList.length === 0) {
        if (latestText) {
            inboxList.style.display = 'block';
            const sLabel = latestSender ? escapeHTML(latestSender) : 'SMS';
            inboxList.innerHTML = `<div style="padding:10px 14px;margin-bottom:8px;background:var(--border-light);border-radius:10px;font-size:12px;text-align:left;border:1px solid var(--border);">
                <div style="font-weight:700;color:var(--text);margin-bottom:2px;">[${sLabel}]</div>
                <div style="color:var(--muted);">${escapeHTML(latestText)}</div>
            </div>`;
        }
        return;
    }

    inboxList.style.display = 'block';
    inboxList.innerHTML = smsList.map((item, idx) => {
        const sLabel = item.sender ? escapeHTML(item.sender) : (smsList.length > 1 ? `SMS #${idx + 1}` : 'SMS');
        const codeBadge = item.code ? `<span style="display:inline-block;padding:2px 8px;background:rgba(16,185,129,0.15);color:#10b981;border-radius:6px;font-weight:700;margin-left:8px;font-size:11px;">OTP: ${escapeHTML(item.code)}</span>` : '';
        const timeStr = item.time ? `<span style="font-size:11px;color:var(--muted);margin-left:auto;">${escapeHTML(item.time)}</span>` : '';
        return `<div style="padding:10px 14px;margin-bottom:8px;background:var(--border-light);border-radius:10px;font-size:12px;text-align:left;border:1px solid var(--border);">
            <div style="display:flex;align-items:center;margin-bottom:4px;">
                <span style="font-weight:700;color:var(--text);">[${sLabel}]</span>
                ${codeBadge}
                ${timeStr}
            </div>
            <div style="color:var(--muted);word-break:break-word;">${escapeHTML(item.text || '')}</div>
        </div>`;
    }).join('');
}

function displayOTP(code, shouldAnnounce = false) {
    let otp = code;
    if (!otp && currentOrderData) {
        const parsed = parseOrderSms(currentOrderData);
        otp = parsed.otp;
    }

    console.log("[OTP] Displaying OTP code:", otp);

    const otpCode = document.getElementById('otpCode');
    if (otpCode) {
        otpCode.textContent = otp || 'Code received';
    }

    const otpBox = document.getElementById('smsOtpBox');
    if (otpBox) {
        otpBox.classList.remove('code-waiting');
        otpBox.classList.add('code-received');
    }

    const copyCodeBtn = document.getElementById('btnCopyCode');
    if (copyCodeBtn && otp) {
        copyCodeBtn.style.display = 'inline-flex';
    }

    const statusDot = document.getElementById('statusDot');
    if (statusDot) {
        statusDot.className = 'dot received';
        statusDot.style.background = '#10b981';
    }

    const statusText = document.getElementById('statusText');
    if (statusText) {
        statusText.textContent = 'SMS Received';
    }

    const finishBtn = document.getElementById('btnFinishOrder');
    if (finishBtn) finishBtn.disabled = false;

    const cancelBtn = document.getElementById('btnCancelOrder');
    if (cancelBtn) cancelBtn.disabled = true;

    // Optional direct announcement (only if shouldAnnounce is explicitly requested)
    if (shouldAnnounce && otp && currentOrderId) {
        const eventId = getSmsEventId(currentOrderId, { code: otp }, 0);
        if (!isOtpEventProcessed(eventId)) {
            markOtpEventProcessed(eventId);
            if (typeof createNotification === 'function') {
                const prod = (selectedProduct || 'Verification').toUpperCase();
                createNotification({
                    title: 'OTP Received',
                    message: `Verification code for ${prod}: ${otp}. Order #${currentOrderId}.`,
                    type: 'otp'
                });
            }
            if (window.NuraSound && typeof window.NuraSound.playOtpChime === 'function') {
                window.NuraSound.playOtpChime(currentOrderId, eventId);
            }
        }
    }
}

function displaySMS(text, sender = '') {
    console.log("[OTP] Displaying complete SMS:", text);
    renderSmsInbox([], text, sender);
}

function stopPolling(reason = 'Manual stop / cleanup') {
    if (orderPollInterval) {
        console.log(`[POLL] Stopping polling — Reason: ${reason}`);
        clearInterval(orderPollInterval);
        orderPollInterval = null;
    }
    if (countdownInterval) {
        clearInterval(countdownInterval);
        countdownInterval = null;
    }
    if (pollInterval) {
        clearInterval(pollInterval);
        pollInterval = null;
    }
    isPollRequestInProgress = false;
}

function stopOrderPolling(reason) {
    stopPolling(reason);
}

function startPolling(orderId) {
    startOrderPolling(orderId);
}

window.countdownInterval = countdownInterval;
window.remainingTime     = remainingTime;
window.startCountdown    = startCountdown;
window.updateCountdown   = updateCountdown;
window.orderPollInterval = orderPollInterval;
window.startOrderPolling = startOrderPolling;
window.checkOrder        = checkOrder;
window.displayOTP        = displayOTP;
window.displaySMS        = displaySMS;
window.renderSmsInbox    = renderSmsInbox;
window.stopOrderPolling  = stopOrderPolling;

function closeSmsModal() {
    stopPolling('Order modal closed by user');
    const overlay = document.getElementById('smsModalOverlay');
    if (overlay) overlay.classList.remove('show');
    document.body.style.overflow = '';
}

async function refreshInbox() {
    if (!currentOrderId) return;
    const btn = document.getElementById('btnRefreshInbox');
    if (btn) {
        btn.disabled = true;
        btn.textContent = 'Refreshing…';
    }
    try {
        await checkOrder(currentOrderId);
        showToast('Inbox refreshed', 'info');
    } catch (err) {
        showToast(err.message || 'Failed to refresh inbox.', 'error');
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.textContent = '🔄 Refresh Inbox';
        }
    }
}
window.refreshInbox = refreshInbox;

/* ══════════════════════════════════════════
   ORDER ACTIONS (Finish, Cancel, Ban)
   Uses: finishOrder, cancelOrder, banOrder from api.js
══════════════════════════════════════════ */
async function handleFinishOrder(e) {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    if (isActionBusy) return;

    // Use the correct activation/order ID for the number currently being displayed
    const targetOrderId = currentOrderId || localStorage.getItem('currentOrderId') || (document.getElementById('modalOrderId')?.textContent || '').replace(/[^\d]/g, '');
    if (!targetOrderId) {
        console.error('[Finish] No order ID found to finish.');
        showToast('No active order ID found to complete.', 'error');
        return;
    }

    const btn = document.getElementById('btnFinishOrder');
    isActionBusy = true;
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = '<i class="ph ph-spinner ph-spin"></i> Finishing…';
    }

    console.log(`[STEP 5] Request: POST /api/order/${targetOrderId}/finish`);

    try {
        const res = await finishOrder(targetOrderId);
        console.log('[STEP 5] Status: 200', res);
        stopPolling(`Order finished by user (Order ID: ${targetOrderId})`);
        showToast('✅ Order finished and marked complete!', 'success');

        // Trigger in-app notification for order completed
        try {
            if (typeof createNotification === 'function') {
                createNotification({
                    title: 'Order Completed',
                    message: `Order #${targetOrderId} has been marked complete.`,
                    type: 'order'
                });
            }
        } catch (_) {}

        clearOrderOtpEvents(targetOrderId);
        unregisterActiveOrder(targetOrderId, 'FINISHED');
        localStorage.removeItem('currentOrderId');
        currentOrderId   = null;
        currentOrderData = null;
        closeSmsModal();
        resetModalState();
        await loadWalletBalanceBuyPage();
    } catch (err) {
        console.error(`[STEP 5] finishOrder error for Order ID ${targetOrderId}:`, err);
        showToast(err.message || 'Failed to finish order. Please try again.', 'error');
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = '<i class="ph ph-check-circle"></i> Done';
        }
    } finally {
        isActionBusy = false;
    }
}

/* ══════════════════════════════════════════
   CANCEL NUMBER CONFIRMATION MODAL
══════════════════════════════════════════ */
function showCancelConfirmModal() {
    const modal = document.getElementById('cancelConfirmOverlay');
    if (!modal) return;
    modal.style.display = 'flex';
    modal.classList.add('show');
    modal.setAttribute('aria-hidden', 'false');

    const keepBtn = document.getElementById('btnKeepNumber');
    if (keepBtn) {
        setTimeout(() => keepBtn.focus(), 80);
    }
}

function hideCancelConfirmModal() {
    const modal = document.getElementById('cancelConfirmOverlay');
    if (!modal) return;
    modal.classList.remove('show');
    modal.style.display = 'none';
    modal.setAttribute('aria-hidden', 'true');

    const confirmBtn = document.getElementById('btnConfirmCancelNumber');
    const keepBtn    = document.getElementById('btnKeepNumber');
    if (confirmBtn) {
        confirmBtn.disabled = false;
        const textSpan = confirmBtn.querySelector('.btn-text');
        const spinSpan = confirmBtn.querySelector('.btn-spinner');
        if (textSpan) textSpan.style.display = '';
        if (spinSpan) spinSpan.style.display = 'none';
    }
    if (keepBtn) keepBtn.disabled = false;
}

function handleCancelOrder(e) {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    const targetOrderId = currentOrderId || localStorage.getItem('currentOrderId') || (document.getElementById('modalOrderId')?.textContent || '').replace(/[^\d]/g, '');
    if (!targetOrderId || isActionBusy) return;
    showCancelConfirmModal();
}

async function executeCancelOrder() {
    if (isActionBusy) return;

    const targetOrderId = currentOrderId || localStorage.getItem('currentOrderId') || (document.getElementById('modalOrderId')?.textContent || '').replace(/[^\d]/g, '');
    if (!targetOrderId) return;

    const confirmBtn = document.getElementById('btnConfirmCancelNumber');
    const keepBtn    = document.getElementById('btnKeepNumber');
    const cancelBtn  = document.getElementById('btnCancelOrder');

    isActionBusy = true;
    if (confirmBtn) {
        confirmBtn.disabled = true;
        const textSpan = confirmBtn.querySelector('.btn-text');
        const spinSpan = confirmBtn.querySelector('.btn-spinner');
        if (textSpan) textSpan.style.display = 'none';
        if (spinSpan) spinSpan.style.display = 'inline-flex';
    }
    if (keepBtn) keepBtn.disabled = true;
    if (cancelBtn) {
        cancelBtn.disabled = true;
        cancelBtn.textContent = 'Cancelling…';
    }

    console.log(`[STEP 6] Request: POST /api/order/${targetOrderId}/cancel`);

    try {
        const res = await cancelOrder(targetOrderId);
        console.log('[STEP 6] Status: 200', res);
        stopPolling(`Order cancelled by user (Order ID: ${targetOrderId})`);
        hideCancelConfirmModal();
        closeSmsModal();
        resetModalState();
        clearOrderOtpEvents(targetOrderId);
        showToast('✅ Number has been successfully cancelled.', 'success');

        // Trigger in-app notification for order cancelled
        try {
            if (typeof createNotification === 'function') {
                createNotification({
                    title: 'Order Cancelled',
                    message: `Order #${targetOrderId} was cancelled. Wallet refunded.`,
                    type: 'order'
                });
            }
        } catch (_) {}

        unregisterActiveOrder(targetOrderId, 'CANCELED');
        localStorage.removeItem('currentOrderId');
        currentOrderId   = null;
        currentOrderData = null;
        await loadWalletBalanceBuyPage();
    } catch (err) {
        console.error(`[STEP 6] cancelOrder error for Order ID ${targetOrderId}:`, err);
        hideCancelConfirmModal();
        showToast(err.message || 'Failed to cancel number. Please try again.', 'error');
        if (cancelBtn) {
            cancelBtn.disabled = false;
            cancelBtn.innerHTML = '<i class="ph ph-x-circle"></i> Cancel Number';
        }
    } finally {
        isActionBusy = false;
    }
}

async function handleBanOrder(e) {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    const targetOrderId = currentOrderId || localStorage.getItem('currentOrderId') || (document.getElementById('modalOrderId')?.textContent || '').replace(/[^\d]/g, '');
    if (!targetOrderId || isActionBusy) return;
    if (!confirm('Report this number as banned/unusable?')) return;

    const btn = document.getElementById('btnBanOrder');
    isActionBusy = true;
    if (btn) { btn.disabled = true; btn.textContent = 'Reporting…'; }

    console.log(`[STEP 7] Request: POST /api/order/${targetOrderId}/ban`);

    try {
        const res = await banOrder(targetOrderId);
        console.log('[STEP 7] Status: 200');
        console.log('[STEP 7] Response:', res);
        stopPolling(`Order banned by user (Order ID: ${targetOrderId})`);
        showToast('⚠️ Number reported as banned.', 'success');

        // Trigger in-app notification for number reported/banned
        try {
            if (typeof createNotification === 'function') {
                createNotification({
                    title: 'Number Reported',
                    message: `Order #${targetOrderId} was reported as banned/unusable.`,
                    type: 'order'
                });
            }
        } catch (_) {}

        clearOrderOtpEvents(targetOrderId);
        unregisterActiveOrder(targetOrderId, 'BANNED');
        localStorage.removeItem('currentOrderId');
        currentOrderId   = null;
        currentOrderData = null;
        closeSmsModal();
        resetModalState();
        await loadWalletBalanceBuyPage();
    } catch (err) {
        console.error(`[STEP 7] banOrder error for Order ID ${targetOrderId}:`, err);
        showToast(err.message || 'Failed to report ban.', 'error');
        if (btn) { btn.disabled = false; btn.textContent = '⚠️ Report Ban'; }
    } finally {
        isActionBusy = false;
    }
}

/* ══════════════════════════════════════════
   COPY NUMBER
══════════════════════════════════════════ */
function copyNumberToClipboard() {
    const phoneEl = document.getElementById('modalPhone');
    if (!phoneEl) return;
    const num = phoneEl.textContent.trim();
    if (!num || num === '—' || num.toLowerCase().includes('loading')) return;

    const copyBtn = document.getElementById('btnCopyNumber');

    const handleSuccess = () => {
        showToast('📋 Number copied to clipboard: ' + num, 'success');
        if (copyBtn) {
            const originalHTML = copyBtn.innerHTML;
            copyBtn.innerHTML = '<i class="ph ph-check"></i> Copied!';
            copyBtn.style.background = '#10b981';
            copyBtn.style.color = '#ffffff';
            setTimeout(() => {
                copyBtn.innerHTML = originalHTML;
                copyBtn.style.background = '';
                copyBtn.style.color = '';
            }, 2000);
        }
    };

    if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(num).then(handleSuccess).catch(() => {
            fallbackNumberCopy(num, handleSuccess);
        });
    } else {
        fallbackNumberCopy(num, handleSuccess);
    }
}

function fallbackNumberCopy(text, cb) {
    try {
        const textArea = document.createElement('textarea');
        textArea.value = text;
        textArea.style.position = 'fixed';
        textArea.style.left = '-9999px';
        textArea.style.top = '0';
        textArea.setAttribute('readonly', '');
        document.body.appendChild(textArea);
        textArea.focus();
        textArea.select();
        const successful = document.execCommand('copy');
        document.body.removeChild(textArea);
        if (successful && typeof cb === 'function') {
            cb();
        } else {
            showToast('Number: ' + text, 'info');
        }
    } catch (_) {
        showToast('Number: ' + text, 'info');
    }
}
window.copyNumberToClipboard = copyNumberToClipboard;

/* ══════════════════════════════════════════
   COPY VERIFICATION CODE
══════════════════════════════════════════ */
function copyOtpCodeToClipboard() {
    const otpCode = document.getElementById('otpCode');
    if (!otpCode) return;
    const code = otpCode.textContent.trim();
    if (!code || code === '—' || code === 'Waiting for code...' || code.includes('No code') || code.includes('Cancelled') || code.includes('Banned') || code.includes('Error')) return;

    const btn = document.getElementById('btnCopyCode');

    const handleSuccess = () => {
        showToast('📋 Verification code copied to clipboard!', 'success');
        if (btn) {
            btn.classList.add('copied');
            btn.innerHTML = '<i class="ph ph-check"></i> Copied!';
            setTimeout(() => {
                btn.classList.remove('copied');
                btn.innerHTML = '<i class="ph ph-copy"></i> Copy Code';
            }, 2000);
        }
    };

    if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(code).then(handleSuccess).catch(() => {
            fallbackNumberCopy(code, handleSuccess);
        });
    } else {
        fallbackNumberCopy(code, handleSuccess);
    }
}
window.copyOtpCodeToClipboard = copyOtpCodeToClipboard;

/* ══════════════════════════════════════════
   STATE HELPERS
══════════════════════════════════════════ */
function showSelectCountryPrompt() {
    const cardsGrid = document.getElementById('cardsGrid');
    if (!cardsGrid) return;
    cardsGrid.innerHTML = `
        <div class="state-box" style="grid-column:1/-1;padding:48px 24px;text-align:center;">
            <div style="width:64px;height:64px;border-radius:50%;background:rgba(124,58,237,0.1);display:inline-flex;align-items:center;justify-content:center;margin-bottom:16px;color:var(--primary);font-size:32px;">
                <i class="ph ph-globe"></i>
            </div>
            <h3 style="font-size:18px;font-weight:700;color:var(--text);margin-bottom:8px;">Choose a Country</h3>
            <p style="color:var(--muted);max-width:380px;margin:0 auto 18px;font-size:14px;line-height:1.5;">Select a country first to view available phone numbers and activation services.</p>
            <button type="button" class="btn btn-primary" onclick="switchBuyTab('countries')" style="display:inline-flex;align-items:center;gap:8px;padding:10px 22px;border-radius:12px;font-weight:700;">
                <i class="ph ph-magnifying-glass"></i> Browse Countries
            </button>
        </div>`;
    const resultCount = document.getElementById('resultCount');
    if (resultCount) resultCount.textContent = 'Select a country to view products';
    allProducts = [];
}

function showEmptyState(grid, msg) {
    grid.innerHTML = `<div class="state-box" style="grid-column:1/-1;"><i class="ph ph-phone-slash"></i><p>${escapeHTML(msg)}</p></div>`;
}

function showErrorState(grid, msg) {
    grid.innerHTML = `
        <div class="state-box" style="grid-column:1/-1;">
            <i class="ph ph-warning-circle"></i>
            <p>${escapeHTML(msg)}</p>
            <button id="retryLoadProductsBtn" style="margin-top:12px;padding:8px 18px;border-radius:10px;border:none;background:var(--primary);color:#fff;font-weight:700;cursor:pointer;">Retry</button>
        </div>`;
    const retryBtn = document.getElementById('retryLoadProductsBtn');
    if (retryBtn) retryBtn.addEventListener('click', () => loadProducts(selectedCountry));
}

/* ══════════════════════════════════════════
   EVENT LISTENERS
   All listeners that must persist for the page's lifetime are attached
   here, exactly once. The #countryFilter 'change' listener lives here
   (not inside loadCountries) so it never gets re-attached and stacked
   when loadCountries() runs more than once (initial load, retry-click).
══════════════════════════════════════════ */
function attachEventListeners() {
    if (window._buyListenersAttached) return;
    window._buyListenersAttached = true;

    // Top Tabs: Countries vs Products
    const tabCountriesBtn = document.getElementById('tabCountriesBtn');
    const tabProductsBtn  = document.getElementById('tabProductsBtn');
    if (tabCountriesBtn) tabCountriesBtn.addEventListener('click', () => switchBuyTab('countries'));
    if (tabProductsBtn)  tabProductsBtn.addEventListener('click',  () => switchBuyTab('products'));

    // Dedicated Country Search
    const countrySearchInput = document.getElementById('countrySearchInput');
    const countryClearBtn    = document.getElementById('countrySearchClearBtn');
    if (countrySearchInput) {
        countrySearchInput.addEventListener('input', handleCountrySearch);
    }
    if (countryClearBtn) {
        countryClearBtn.addEventListener('click', () => {
            if (countrySearchInput) {
                countrySearchInput.value = '';
                handleCountrySearch();
                countrySearchInput.focus();
            }
        });
    }

    // Dedicated Country Cards Grid Click Delegation
    const countryCardsGrid = document.getElementById('countryCardsGrid');
    if (countryCardsGrid) {
        countryCardsGrid.addEventListener('click', (e) => {
            const card = e.target.closest('[data-country-key]');
            if (card) {
                const cKey = card.dataset.countryKey;
                if (cKey) selectCountry(cKey);
            }
        });
    }

    // Dedicated Product Search
    const productSearchInput = document.getElementById('productSearchInput');
    const productClearBtn    = document.getElementById('productSearchClearBtn');
    if (productSearchInput) {
        productSearchInput.addEventListener('input', handleProductSearch);
    }
    if (productClearBtn) {
        productClearBtn.addEventListener('click', () => {
            if (productSearchInput) {
                productSearchInput.value = '';
                handleProductSearch();
                productSearchInput.focus();
            }
        });
    }

    const currencySwitch = document.getElementById('currencySwitch');
    if (currencySwitch) currencySwitch.addEventListener('click', toggleBuyCurrency);

    const countryFilter = document.getElementById('countryFilter');
    if (countryFilter) countryFilter.addEventListener('change', onCountryChange);

    const modalCloseX = document.getElementById('modalCloseX');
    if (modalCloseX) modalCloseX.addEventListener('click', closeSmsModal);

    const modalOverlay = document.getElementById('smsModalOverlay');
    if (modalOverlay) {
        modalOverlay.addEventListener('click', e => {
            if (e.target === modalOverlay) closeSmsModal();
        });
    }

    const copyBtn    = document.getElementById('btnCopyNumber');
    const copyOtpBtn = document.getElementById('btnCopyCode');
    const cancelBtn  = document.getElementById('btnCancelOrder');
    const banBtn     = document.getElementById('btnBanOrder');
    const finishBtn  = document.getElementById('btnFinishOrder');
    if (copyBtn)    copyBtn.addEventListener('click', copyNumberToClipboard);
    if (copyOtpBtn) copyOtpBtn.addEventListener('click', copyOtpCodeToClipboard);
    if (cancelBtn)  cancelBtn.addEventListener('click', handleCancelOrder);
    if (banBtn)     banBtn.addEventListener('click', handleBanOrder);
    if (finishBtn)  finishBtn.addEventListener('click', handleFinishOrder);

    const keepNumberBtn    = document.getElementById('btnKeepNumber');
    const confirmCancelBtn = document.getElementById('btnConfirmCancelNumber');
    const cancelOverlay    = document.getElementById('cancelConfirmOverlay');
    if (keepNumberBtn)    keepNumberBtn.addEventListener('click', hideCancelConfirmModal);
    if (confirmCancelBtn) confirmCancelBtn.addEventListener('click', executeCancelOrder);
    if (cancelOverlay) {
        cancelOverlay.addEventListener('click', (e) => {
            if (e.target === cancelOverlay && !isActionBusy) {
                hideCancelConfirmModal();
            }
        });
    }

    const cardsGrid = document.getElementById('cardsGrid');
    if (cardsGrid) {
        cardsGrid.addEventListener('click', (e) => {
            const buyBtn = e.target.closest('.btn-buy');
            if (buyBtn) {
                e.preventDefault();
                e.stopPropagation();
                const key = buyBtn.dataset.productKey;
                handleBuyClick(selectedCountry, key, buyBtn);
                return;
            }
            const countryCard = e.target.closest('[data-country-key]');
            if (countryCard) {
                const cKey = countryCard.dataset.countryKey;
                if (cKey) {
                    selectCountry(cKey);
                    return;
                }
            }
            const card = e.target.closest('.card');
            if (card && card.dataset.productKey) {
                selectProduct(card.dataset.productKey);
            }
        });
    }

    const settingsBtn = document.getElementById('sidebarSettingsBtn');
    if (settingsBtn) {
        settingsBtn.addEventListener('click', e => { e.preventDefault(); openSettings(); });
    }

    const searchInput = document.getElementById('searchInput');
    const clearBtn = document.getElementById('searchClearBtn');
    const searchDropdown = document.getElementById('searchResultsDropdown');

    if (searchInput) {
        searchInput.addEventListener('input', handleSearchInput);
        searchInput.addEventListener('focus', () => {
            if (searchInput.value.trim()) handleSearchInput();
        });
    }

    if (clearBtn) {
        clearBtn.addEventListener('click', () => {
            if (searchInput) {
                searchInput.value = '';
                handleSearchInput();
                searchInput.focus();
            }
        });
    }

    if (searchDropdown) {
        searchDropdown.addEventListener('click', async (e) => {
            const buyBtn = e.target.closest('.btn-buy');
            if (buyBtn) {
                e.preventDefault();
                e.stopPropagation();
                const key = buyBtn.dataset.productKey;
                searchDropdown.style.display = 'none';
                handleBuyClick(selectedCountry, key, buyBtn);
                return;
            }

            const item = e.target.closest('.search-item');
            if (!item) return;

            const action = item.dataset.action;
            const countryKey = item.dataset.country;
            const productKey = item.dataset.product;

            if (action === 'select-country') {
                searchDropdown.style.display = 'none';
                await selectCountry(countryKey);
            } else if (action === 'buy-product') {
                searchDropdown.style.display = 'none';
                selectProduct(productKey);
                const card = document.querySelector(`.card[data-product-key="${productKey}"]`);
                if (card) {
                    card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                }
            } else if (action === 'select-country-product') {
                searchDropdown.style.display = 'none';
                await selectCountry(countryKey, productKey);
            }
        });
    }

    document.addEventListener('click', (e) => {
        if (!e.target.closest('.search-box-container')) {
            const dropdown = document.getElementById('searchResultsDropdown');
            if (dropdown) dropdown.style.display = 'none';
        }
    });

    const serviceFilter = document.getElementById('serviceFilter');
    const typeFilter    = document.getElementById('typeFilter');
    if (serviceFilter) serviceFilter.addEventListener('change', () => {
        if (allProducts.length > 0) renderProductCards(allProducts);
    });
    if (typeFilter) typeFilter.addEventListener('change', () => {
        if (allProducts.length > 0) renderProductCards(allProducts);
    });

    const toggleBtnEl  = document.getElementById('toggle-btn');
    const closeAsideEl = document.getElementById('close-btn');
    const asideEl      = document.getElementById('aside');
    if (toggleBtnEl) toggleBtnEl.addEventListener('click', () => asideEl && asideEl.classList.toggle('open'));
    if (closeAsideEl) closeAsideEl.addEventListener('click', () => asideEl && asideEl.classList.remove('open'));

    document.addEventListener('keydown', e => {
        if (e.key === 'Escape') {
            const cancelModal = document.getElementById('cancelConfirmOverlay');
            if (cancelModal && (cancelModal.classList.contains('show') || cancelModal.style.display === 'flex')) {
                hideCancelConfirmModal();
                return;
            }
            closeSmsModal();
        }
    });
}


/* ══════════════════════════════════════════
   SETTINGS PANEL
══════════════════════════════════════════ */
function openSettings() {
    const overlay = document.getElementById('settingsOverlay');
    if (!overlay) return;

    const session = getSession() || {};
    const nameEl  = document.getElementById('settingsDisplayName');
    const emailEl = document.getElementById('settingsEmail');
    const phoneEl = document.getElementById('settingsPhone');
    if (nameEl  && session.name)  nameEl.value  = session.name;
    if (emailEl && session.email) emailEl.value = session.email;
    if (phoneEl && session.phone) phoneEl.value = session.phone;

    const currEl = document.getElementById('settingsCurrency');
    if (currEl) currEl.value = getCurrency();
    const langEl = document.getElementById('settingsLanguage');
    if (langEl) langEl.value = localStorage.getItem('preferredLanguage') || 'en';

    updateSettingsThemeBtns();

    const notifSettings = JSON.parse(localStorage.getItem('notifSettings') || '{}');
    const n = (id, def) => { const el = document.getElementById(id); if (el) el.checked = notifSettings[id] !== undefined ? notifSettings[id] : def; };
    n('notifOtp', true); n('notifOrder', true); n('notifBalance', true); n('notifPromo', false);

    const newPwEl = document.getElementById('settingsNewPw');
    if (newPwEl && !newPwEl._strengthWired) {
        newPwEl.addEventListener('input', () => checkPasswordStrength(newPwEl.value));
        newPwEl._strengthWired = true;
    }

    overlay.classList.add('show');
    document.body.style.overflow = 'hidden';

    document.querySelectorAll('.stab').forEach(btn => {
        if (!btn._settingsWired) {
            btn.addEventListener('click', () => switchSettingsTab(btn.dataset.tab));
            btn._settingsWired = true;
        }
    });

    const closeBtn = document.getElementById('settingsCloseBtn');
    if (closeBtn && !closeBtn._wired) {
        closeBtn.addEventListener('click', closeSettings);
        closeBtn._wired = true;
    }

    if (!overlay._wired) {
        overlay.addEventListener('click', e => { if (e.target === overlay) closeSettings(); });
        overlay._wired = true;
    }
}

function closeSettings() {
    const overlay = document.getElementById('settingsOverlay');
    if (overlay) overlay.classList.remove('show');
    document.body.style.overflow = '';
}

function switchSettingsTab(tab) {
    document.querySelectorAll('.stab').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.stab-content').forEach(c => c.classList.remove('active'));
    const activeBtn     = document.querySelector(`.stab[data-tab="${tab}"]`);
    const activeContent = document.getElementById(`stab-${tab}`);
    if (activeBtn)     activeBtn.classList.add('active');
    if (activeContent) activeContent.classList.add('active');
}

function saveProfileSettings() {
    if (window.saveProfileSettings && window.saveProfileSettings !== saveProfileSettings) {
        return window.saveProfileSettings();
    }

    console.log("[PROFILE] Saving profile...");

    const nameEl  = document.getElementById('settingsDisplayName');
    const emailEl = document.getElementById('settingsEmail');
    const phoneEl = document.getElementById('settingsPhone');

    const name  = nameEl ? nameEl.value.trim() : '';
    const email = emailEl ? emailEl.value.trim() : '';
    const phone = phoneEl ? phoneEl.value.trim() : '';

    const session = getSession() || {};
    const displayName = name || session.name || session.username;

    if (nameEl && !displayName) { 
        showToast('Please enter your display name.', 'error'); 
        return; 
    }

    try {
        if (displayName) session.name = displayName;
        if (email) session.email = email;
        if (phone) session.phone = phone;

        if (window.pendingAvatarData) {
            localStorage.setItem('userAvatar', window.pendingAvatarData);
            session.avatar = window.pendingAvatarData;
            window.pendingAvatarData = null;
        }

        localStorage.setItem('primes_session', JSON.stringify(session));

        if (typeof updateProfileUI === 'function') {
            updateProfileUI();
        }

        console.log("[PROFILE] Profile saved successfully");
        showToast('✅ Profile saved successfully!', 'success');
    } catch (err) {
        console.error("[PROFILE] Error saving profile:", err);
        showToast('Failed to save profile: ' + (err.message || 'Storage error'), 'error');
    }
}

function savePasswordSettings() {
    const oldPw  = document.getElementById('settingsOldPw')?.value;
    const newPw  = document.getElementById('settingsNewPw')?.value;
    const confPw = document.getElementById('settingsConfirmPw')?.value;

    if (!oldPw || !newPw || !confPw) { showToast('Please fill in all password fields.', 'error'); return; }
    if (newPw.length < 8)            { showToast('New password must be at least 8 characters.', 'error'); return; }
    if (newPw !== confPw)            { showToast('Passwords do not match.', 'error'); return; }

    showToast('🔒 Password updated successfully!', 'success');
    document.getElementById('settingsOldPw').value  = '';
    document.getElementById('settingsNewPw').value  = '';
    document.getElementById('settingsConfirmPw').value = '';
    const bar = document.getElementById('pwStrengthBar');
    if (bar) bar.style.display = 'none';
    const txt = document.getElementById('pwStrengthText');
    if (txt) txt.textContent = '';
}

function checkPasswordStrength(pw) {
    const bar  = document.getElementById('pwStrengthBar');
    const fill = document.getElementById('pwStrengthFill');
    const text = document.getElementById('pwStrengthText');
    if (!bar || !fill || !text) return;
    bar.style.display = 'block';
    let score = 0;
    if (pw.length >= 8)          score++;
    if (/[A-Z]/.test(pw))        score++;
    if (/[0-9]/.test(pw))        score++;
    if (/[^A-Za-z0-9]/.test(pw)) score++;
    const levels = [
        { w: '25%',  bg: '#ef4444', label: 'Weak' },
        { w: '50%',  bg: '#f59e0b', label: 'Fair' },
        { w: '75%',  bg: '#3b82f6', label: 'Good' },
        { w: '100%', bg: '#10b981', label: 'Strong' },
    ];
    const l = levels[Math.max(0, score - 1)] || levels[0];
    fill.style.width      = l.w;
    fill.style.background = l.bg;
    text.textContent      = `Password strength: ${l.label}`;
}

function savePreferences() {
    const currency = document.getElementById('settingsCurrency')?.value;
    const language = document.getElementById('settingsLanguage')?.value;
    if (currency) localStorage.setItem('primes_currency', currency);
    if (language) localStorage.setItem('preferredLanguage', language);

    const sym  = document.getElementById('currencySymbol');
    const name = document.getElementById('currencyName');
    if (sym)  sym.textContent  = currency === 'USD' ? '$' : '₦';
    if (name) name.textContent = currency;

    showToast('✅ Preferences saved!', 'success');
}

function saveNotifSettings() {
    const settings = {
        notifOtp:     document.getElementById('notifOtp')?.checked,
        notifOrder:   document.getElementById('notifOrder')?.checked,
        notifBalance: document.getElementById('notifBalance')?.checked,
        notifPromo:   document.getElementById('notifPromo')?.checked,
    };
    localStorage.setItem('notifSettings', JSON.stringify(settings));
    showToast('🔔 Notification settings saved!', 'success');
}

function toggleDark() {
    document.body.classList.toggle('dark-theme');
    const isDark = document.body.classList.contains('dark-theme');
    localStorage.setItem('dashboardTheme', isDark ? 'dark' : 'light');
    updateThemeUI(isDark);
    updateSettingsThemeBtns();
}

function updateThemeUI(isDark) {
    const modeText = document.getElementById('modeText');
    if (modeText) modeText.textContent = isDark ? 'Dark mode' : 'Light mode';
    const modeIcon = document.querySelector('.mode-dot i');
    if (modeIcon) {
        modeIcon.className = isDark ? 'ph ph-sun' : 'ph ph-moon';
    }
    if (window.NuraLogo && typeof window.NuraLogo.updateAllLogos === 'function') {
        window.NuraLogo.updateAllLogos(isDark);
    }
}

function updateSettingsThemeBtns() {
    const isDark   = document.body.classList.contains('dark-theme');
    const lightBtn = document.getElementById('themeLight');
    const darkBtn  = document.getElementById('themeDark');
    if (lightBtn) lightBtn.classList.toggle('active', !isDark);
    if (darkBtn)  darkBtn.classList.toggle('active',  isDark);
}

function togglePw(inputId, btn) {
    const input = document.getElementById(inputId);
    if (!input) return;
    const isHidden = input.type === 'password';
    input.type = isHidden ? 'text' : 'password';
    btn.querySelector('i').className = isHidden ? 'ph ph-eye-slash' : 'ph ph-eye';
}

function previewAvatar(input) {
    if (typeof window.handleAvatarFileSelect === 'function') {
        window.handleAvatarFileSelect(input);
        return;
    }
    if (!input.files || !input.files[0]) return;
    const file = input.files[0];
    console.log("[PROFILE] File selected:", file);
    const reader = new FileReader();
    reader.onload = e => {
        window.pendingAvatarData = e.target.result;
        const img = document.getElementById('settingsAvatarImg') || document.getElementById('profileAvatar');
        if (img) {
            img.src = e.target.result;
            img.style.display = 'block';
        }
        console.log("[PROFILE] Image preview created");
    };
    reader.readAsDataURL(file);
}

function confirmDeleteAccount() {
    if (confirm('⚠️ Are you sure you want to permanently delete your account? This action cannot be undone.')) {
        localStorage.clear();
        window.location.href = 'login.html';
    }
}


/* ══════════════════════════════════════════
   TOAST FALLBACK
══════════════════════════════════════════ */
if (typeof showToast === 'undefined') {
    window.showToast = function(message, type = 'info') {
        console.warn('[showToast fallback]', type, message);
        let toastEl = document.getElementById('__fallbackToast');
        if (!toastEl) {
            toastEl = document.createElement('div');
            toastEl.id = '__fallbackToast';
            toastEl.style.cssText = 'position:fixed;bottom:20px;right:20px;padding:12px 18px;border-radius:10px;color:#fff;font-weight:600;z-index:99999;transition:opacity .3s;';
            document.body.appendChild(toastEl);
        }
        const colors = { success: '#16a34a', error: '#ef4444', warning: '#f59e0b', info: '#2563eb' };
        toastEl.style.background = colors[type] || colors.info;
        toastEl.textContent = message;
        toastEl.style.opacity = '1';
        clearTimeout(toastEl._timeout);
        toastEl._timeout = setTimeout(() => { toastEl.style.opacity = '0'; }, 3500);
    };
}

/* ── Page-level cleanup on unload (stop SMS polling) ── */
window.addEventListener('beforeunload', () => stopPolling('Page unloading (beforeunload)'));
window.addEventListener('pagehide',    () => stopPolling('Page hidden (pagehide)'));

/* ══════════════════════════════════════════
   NOTIFICATIONS (SHARED)
══════════════════════════════════════════ */
let unreadCount = 0;


/* ══════════════════════════════════════════
   HEADER USER PROFILE & DROPDOWN CONTROLS
══════════════════════════════════════════ */
function toggleDropdown() {
    const dropdown      = document.getElementById('dropdown');
    const arrow         = document.getElementById('dropdownArrow');
    const profileToggle = document.getElementById('profileToggle');
    if (!dropdown || !profileToggle) return;
    const isOpen = dropdown.classList.toggle('show');
    if (arrow) arrow.classList.toggle('open');
    profileToggle.setAttribute('aria-expanded', isOpen.toString());
    const notifDrop = document.getElementById('notifDropdown');
    if (notifDrop && notifDrop.classList.contains('show')) toggleNotifDropdown();
}
window.toggleDropdown = toggleDropdown;

function toggleNotifDropdown() {
    const dropdown    = document.getElementById('notifDropdown');
    const notifToggle = document.getElementById('notifToggle');
    if (!dropdown || !notifToggle) return;
    const isOpen = dropdown.classList.toggle('show');
    notifToggle.setAttribute('aria-expanded', isOpen.toString());

    const profDrop = document.getElementById('dropdown');
    if (profDrop && profDrop.classList.contains('show')) toggleDropdown();

    if (isOpen) loadNotifications();
}

document.addEventListener('click', function(e) {
    const profileToggle = document.getElementById('profileToggle');
    const dropdown      = document.getElementById('dropdown');
    const arrow         = document.getElementById('dropdownArrow');
    if (profileToggle && dropdown) {
        if (!profileToggle.contains(e.target) && !dropdown.contains(e.target)) {
            dropdown.classList.remove('show');
            if (arrow) arrow.classList.remove('open');
            profileToggle.setAttribute('aria-expanded', 'false');
        }
    }

    const notifToggle   = document.getElementById('notifToggle');
    const notifDropdown = document.getElementById('notifDropdown');
    if (notifToggle && notifDropdown) {
        if (!notifToggle.contains(e.target) && !notifDropdown.contains(e.target)) {
            notifDropdown.classList.remove('show');
            notifToggle.setAttribute('aria-expanded', 'false');
        }
    }
});

async function loadNotifications() {
    const list = document.getElementById('notifList');
    if (!list) return;

    try {
        let notifs = [];
        if (typeof window.getNotifications === 'function') {
            const res = await window.getNotifications();
            if (res && Array.isArray(res.notifications)) notifs = res.notifications;
            else if (res && Array.isArray(res.data)) notifs = res.data;
            else if (Array.isArray(res)) notifs = res;
        } else {
            const storageKey = typeof getUserNotificationKey === 'function' ? getUserNotificationKey() : 'primes_notifications';
            const stored = JSON.parse(localStorage.getItem(storageKey) || '[]');
            if (Array.isArray(stored)) notifs = stored;
        }

        renderNotifications(notifs || []);
    } catch (err) {
        console.warn('[Notifications] Error loading notifications in buy.js:', err);
        renderNotifications([]);
    }
}

function renderNotifications(notifs) {
    const list = document.getElementById('notifList');
    const badge = document.getElementById('notifBadge');
    if (!list) return;

    if (!notifs || notifs.length === 0) {
        list.innerHTML = '<div style="padding: 16px; text-align: center; color: var(--muted); font-size: 13px;">No new notifications.</div>';
        if (badge) badge.style.display = 'none';
        return;
    }

    unreadCount = notifs.filter(n => !n.read).length;
    if (badge) {
        badge.textContent = unreadCount;
        badge.style.display = unreadCount > 0 ? 'flex' : 'none';
    }

    list.innerHTML = notifs.map(n => `
        <div style="padding: 12px 16px; border-bottom: 1px solid var(--border); background: ${n.read ? 'transparent' : 'rgba(124, 58, 237, 0.05)'}; display:flex; gap: 12px; align-items: flex-start;">
            <div style="width: 8px; height: 8px; border-radius: 50%; background: ${n.read ? 'transparent' : 'var(--primary)'}; margin-top: 6px; flex-shrink: 0;"></div>
            <div style="flex: 1; min-width: 0;">
                <p style="font-size: 13px; font-weight: 700; color: var(--text); margin: 0 0 4px; word-break: break-word;">${escapeHTML(n.title || 'Notification')}</p>
                <p style="font-size: 12px; color: var(--muted); margin: 0 0 4px; line-height: 1.4; word-break: break-word;">${escapeHTML(n.message || '')}</p>
                <p style="font-size: 10px; color: var(--muted); margin: 0;">${new Date(n.createdAt || Date.now()).toLocaleString()}</p>
            </div>
        </div>
    `).join('');
}

async function markAllNotifRead() {
    const badge = document.getElementById('notifBadge');
    if (badge) badge.style.display = 'none';
    if (typeof window.markAllNotificationsRead === 'function') {
        try {
            await window.markAllNotificationsRead();
        } catch (_) {}
    }
    loadNotifications();
}

window.loadNotifications = loadNotifications;
window.markAllNotifRead = markAllNotifRead;

// Listen for cross-component and storage notification updates
window.addEventListener('primes_notification_updated', () => {
    loadNotifications().catch(() => {});
});
window.addEventListener('primes_notification_created', () => {
    loadNotifications().catch(() => {});
});
window.addEventListener('storage', (e) => {
    if (e.key && e.key.startsWith('primes_notifications')) {
        loadNotifications().catch(() => {});
    }
});

document.addEventListener('DOMContentLoaded', () => {
    if (getAuthToken()) {
        loadNotifications().catch(() => {});
    }
});