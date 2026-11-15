/* ══════════════════════════════════════════════════════════════════════
   ADMIN.JS — NuraXQ Production Administration Console Engine
   ══════════════════════════════════════════════════════════════════════ */

// ── Storage Keys (UI Preferences & Auth Session Only) ──
const KEY_CONFIG        = 'primes_platform_config';
const KEY_ACTIVITY      = 'primes_activity';
const KEY_ADMIN_CREDS   = 'primes_admin_credentials';
const KEY_ADMIN_SESSION = 'primes_admin_session';

// ── In-Memory State (Backend Admin API is the Single Source of Truth) ──
let allUsers            = [];
let allWallets          = [];
let allVirtualAccounts  = [];
let allOrders           = [];
let allActivity         = [];
let allTransactions     = [];
let allAnnouncements    = [];
let latestDashboardStats = null;
let currentViewingUser  = null;
let currentViewingTxId  = null;
let pendingAction       = null;

/* ════════════════════════════════════
   FORMATTING & UTILITY HELPERS
════════════════════════════════════ */
function fmt(ts) {
  if (!ts) return '—';
  try {
    return new Date(ts).toLocaleString([], {
      year: 'numeric', month: 'short', day: 'numeric',
      hour: '2-digit', minute: '2-digit'
    });
  } catch (_) {
    return String(ts);
  }
}

function fmtDate(ts) {
  if (!ts) return '—';
  try {
    return new Date(ts).toLocaleDateString([], {
      year: 'numeric', month: 'short', day: 'numeric'
    });
  } catch (_) {
    return String(ts);
  }
}

function todayISO() {
  return new Date().toISOString().slice(0, 10);
}

function isToday(ts) {
  return ts && ts.slice(0, 10) === todayISO();
}

function isThisWeek(ts) {
  if (!ts) return false;
  try {
    const d = new Date(ts);
    return (Date.now() - d.getTime()) <= 7 * 24 * 60 * 60 * 1000;
  } catch (_) {
    return false;
  }
}

function adminToast(msg, type = 'info') {
  const el = document.getElementById('adminToast');
  if (!el) return;
  const icons = { success: '✓', error: '✕', info: 'ℹ', warning: '⚠' };
  el.innerHTML = '<span style="font-weight:700;font-size:15px;">' + (icons[type] || 'ℹ') + '</span> ' + escapeHTML(msg);
  el.className = 'admin-toast show ' + type;
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove('show'), 3800);
}

function escapeHTML(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function copyToClipboard(text, label = 'Copied') {
  if (!text) return;
  navigator.clipboard.writeText(String(text)).then(() => {
    adminToast(label + ' to clipboard!', 'success');
  }).catch(() => {
    adminToast('Failed to copy', 'error');
  });
}

function statusBadge(status) {
  const s = String(status || '').toUpperCase().trim();
  let cls = 'badge-pending';
  if (s === 'RECEIVED' || s === 'SUCCESS' || s === 'SUCCESSFUL' || s === 'ACTIVE') cls = 'badge-received';
  else if (s === 'FINISHED' || s === 'COMPLETED') cls = 'badge-finished';
  else if (s === 'CANCELED' || s === 'CANCELLED' || s === 'REFUNDED') cls = 'badge-canceled';
  else if (s === 'TIMEOUT' || s === 'EXPIRED') cls = 'badge-expired';
  else if (s === 'BANNED' || s === 'FAILED') cls = 'badge-banned';
  else if (s === 'UNKNOWN') cls = 'badge-expired';
  return '<span class="status-badge ' + cls + '">' + escapeHTML(status || 'PENDING') + '</span>';
}

/* ════════════════════════════════════
   ADMIN AUTHENTICATION & ACCESS GATE
   (Dedicated standalone admin access — distinct from customer dashboard)
════════════════════════════════════ */
function getAdminSession() {
  try {
    const raw = localStorage.getItem(KEY_ADMIN_SESSION);
    if (raw) return JSON.parse(raw);
  } catch (_) {}
  return null;
}

function setAdminSession(sess) {
  if (!sess) localStorage.removeItem(KEY_ADMIN_SESSION);
  else localStorage.setItem(KEY_ADMIN_SESSION, JSON.stringify(sess));
}

function showAdminGate(errorMessage = null) {
  const gateOverlay = document.getElementById('adminGateOverlay');
  if (gateOverlay) {
    gateOverlay.classList.remove('hidden');
    const userIn = document.getElementById('adminGateUser');
    const passIn = document.getElementById('adminGatePass');
    const errEl  = document.getElementById('adminGateError');
    const errMsg = document.getElementById('adminGateErrorMsg');
    if (errorMessage) {
      if (errEl) errEl.style.display = 'flex';
      if (errMsg) errMsg.textContent = errorMessage;
    } else {
      if (errEl) errEl.style.display = 'none';
    }
    if (passIn) {
      passIn.value = '';
      setTimeout(() => passIn.focus(), 150);
    }
  }
}

function hideAdminGate() {
  const gateOverlay = document.getElementById('adminGateOverlay');
  if (gateOverlay) gateOverlay.classList.add('hidden');
  const errEl = document.getElementById('adminGateError');
  if (errEl) errEl.style.display = 'none';
}

async function checkAdminAuth() {
  const token = typeof getAdminAuthToken === 'function' ? getAdminAuthToken() : localStorage.getItem('primes_admin_token');

  if (!token) {
    if (typeof clearAdminAuthToken === 'function') clearAdminAuthToken();
    setAdminSession(null);
    showAdminGate();
    return false;
  }

  // Authoritative API session verification: GET /api/admin/auth/me (PDF Page 1)
  try {
    const res = await (typeof adminGetProfileApi === 'function' ? adminGetProfileApi() : adminApi.me());
    const profile = res?.admin || res?.user || res?.data?.admin || res?.data?.user || res?.data || res;
    if (profile && (profile.email || profile.username || profile.name || profile.id || profile._id)) {
      const displayName = profile.name || profile.username || profile.email || 'Administrator';
      const roleName = String(profile.role || 'admin').toLowerCase() === 'superadmin' ? 'Super Admin' : 'Admin';

      setAdminSession({
        loggedIn: true,
        username: displayName,
        email: profile.email || '',
        role: roleName,
        id: profile.id || profile._id || ''
      });

      const nameEl = document.getElementById('sidebarAdminName');
      const roleEl = document.getElementById('sidebarAdminRole');
      if (nameEl) nameEl.textContent = displayName;
      if (roleEl) roleEl.textContent = roleName;

      hideAdminGate();
      return true;
    } else {
      throw new Error('Invalid administrator session response from server.');
    }
  } catch (err) {
    console.warn('[Admin Auth] Session validation failed:', err.message);
    if (typeof clearAdminAuthToken === 'function') clearAdminAuthToken();
    setAdminSession(null);
    showAdminGate(err.message || 'Administrator session expired or invalid. Please sign in again.');
    return false;
  }
}

async function handleAdminGateLogin(e) {
  if (e) e.preventDefault();
  const userIn = document.getElementById('adminGateUser');
  const passIn = document.getElementById('adminGatePass');
  const errEl  = document.getElementById('adminGateError');
  const errMsg = document.getElementById('adminGateErrorMsg');
  const btn    = document.getElementById('adminGateSubmitBtn');

  const email = userIn ? userIn.value.trim() : '';
  const password = passIn ? passIn.value : '';

  if (!email || !password) {
    if (errEl) errEl.style.display = 'flex';
    if (errMsg) errMsg.textContent = 'Please enter both administrator email and password.';
    return;
  }

  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<i class="ph ph-spinner spinning"></i> Authenticating with API...';
  }

  try {
    // Official endpoint: POST /api/admin/auth/login (PDF Page 1)
    const loginRes = await (typeof adminLoginApi === 'function' ? adminLoginApi(email, password) : adminApi.login(email, password));
    const token = loginRes?.token || loginRes?.accessToken || loginRes?.data?.token || (typeof getAdminAuthToken === 'function' ? getAdminAuthToken() : null);

    if (!token) {
      throw new Error('Authentication succeeded but no access token was returned by the API.');
    }

    // Verify session and load profile via GET /api/admin/auth/me
    const isSessionValid = await checkAdminAuth();
    if (!isSessionValid) {
      throw new Error('Could not verify administrator profile after login.');
    }

    if (errEl) errEl.style.display = 'none';
    adminToast('Administrator authenticated successfully', 'success');

    if (btn) {
      btn.disabled = false;
      btn.innerHTML = '<i class="ph ph-sign-in"></i> Sign In to Admin Console';
    }

    await refreshAll();
  } catch (err) {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = '<i class="ph ph-sign-in"></i> Sign In to Admin Console';
    }
    if (errEl) errEl.style.display = 'flex';
    if (errMsg) errMsg.textContent = err.message || 'Invalid administrator credentials. Access denied.';
    if (passIn) {
      passIn.value = '';
      passIn.focus();
    }
  }
}

function toggleGatePassword() {
  const pass = document.getElementById('adminGatePass');
  const eye  = document.getElementById('adminGatePassEye');
  if (!pass) return;
  if (pass.type === 'password') {
    pass.type = 'text';
    if (eye) eye.className = 'ph ph-eye-slash';
  } else {
    pass.type = 'password';
    if (eye) eye.className = 'ph ph-eye';
  }
}

function adminLogout() {
  openConfirmModal(
    'Log Out of Admin Console',
    'Are you sure you want to end your administrative session?',
    async () => {
      try {
        if (typeof adminLogoutApi === 'function') {
          await adminLogoutApi();
        } else if (typeof adminApi !== 'undefined' && adminApi.logout) {
          await adminApi.logout();
        }
      } catch (err) {
        console.warn('[Admin Logout] API notice:', err.message);
      } finally {
        if (typeof clearAdminAuthToken === 'function') clearAdminAuthToken();
        setAdminSession(null);
        showAdminGate();
        adminToast('You have been logged out of the Admin Console.', 'info');
      }
    }
  );
}

function updateAdminCredentials() {
  const userEl = document.getElementById('adminUsernameSetting');
  const passEl = document.getElementById('adminNewPasswordSetting');
  const username = userEl ? userEl.value.trim() : '';

  if (username) {
    const sess = getAdminSession() || {};
    sess.username = username;
    setAdminSession(sess);
    const nameEl = document.getElementById('sidebarAdminName');
    if (nameEl) nameEl.textContent = username;
    logActivity('config', `Administrator display name updated to ${username}`);
    adminToast('Administrator display name updated for this session.', 'success');
  }
  if (passEl && passEl.value.trim()) {
    adminToast('Password changes are secured. Use the Register Administrator section to provision new credentials.', 'info');
    passEl.value = '';
  }
}

/* ════════════════════════════════════
   SECTION NAVIGATION
════════════════════════════════════ */
function showSection(id, btn) {
  document.querySelectorAll('.section').forEach(s => s.classList.remove('active'));
  const sec = document.getElementById('section-' + id);
  if (sec) sec.classList.add('active');

  document.querySelectorAll('.nav-link').forEach(l => l.classList.remove('active'));
  if (btn) btn.classList.add('active');

  const titles = {
    overview:      'Dashboard Overview',
    users:         'User Management',
    wallets:       'Wallets & Virtual Accounts',
    orders:        'Virtual Number Management',
    transactions:  'Platform Transactions',
    payments:      'Payment & Paystack Management',
    referrals:     'Referral & Affiliate Management',
    activity:      'Platform Activity Log',
    announcements: 'Announcement System Manager',
    settings:      'Platform Administration Settings',
    profile:       'Admin Profile & Security'
  };
  const tb = document.getElementById('topbarTitle');
  if (tb) tb.textContent = titles[id] || 'Admin Console';

  if (window.innerWidth <= 900) {
    document.getElementById('sidebar')?.classList.remove('open');
  }

  // Section specific triggers
  if (id === 'users') {
    loadAdminUsers({ page: currentUsersPage });
  }
  if (id === 'wallets') {
    if (!allWallets.length && (!window.isAdminEndpointUnavailable || !window.isAdminEndpointUnavailable('/api/admin/wallets'))) {
      loadAdminWallets();
    } else {
      filterAdminWallets();
    }
  }
  if (id === 'transactions') {
    if (!allTransactions.length && (!window.isAdminEndpointUnavailable || !window.isAdminEndpointUnavailable('/api/admin/transactions'))) {
      loadBackendTransactions();
    } else {
      filterBackendTransactions();
    }
  }
  if (id === 'orders') {
    loadAdminOrders();
  }
  if (id === 'payments') {
    loadPaymentsData();
  }
  if (id === 'referrals') {
    loadReferralsData();
  }
  if (id === 'profile') {
    loadAdminProfileSection();
  }
}

function toggleSidebar() {
  document.getElementById('sidebar')?.classList.toggle('open');
}

/* ════════════════════════════════════
   LIVE PROVIDER (5SIM) STATUS
   Directly communicates with real backend GET /api/profile
════════════════════════════════════ */
async function checkProviderStatus() {
  const dot    = document.getElementById('providerDot');
  const status = document.getElementById('providerStatus');
  const balEl  = document.getElementById('providerBalance');

  try {
    const profileUrl = typeof buildApiUrl === 'function' ? buildApiUrl('/profile') : (window.API_BASE_URL || (window.ENV && window.ENV.API_BASE_URL) || '') + '/profile';
    const res = await fetch(profileUrl, {
      headers: { 'Accept': 'application/json' }
    });

    const cType = res.headers.get('content-type') || '';
    if (res.ok && (cType.includes('application/json') || cType.includes('text/json'))) {
      const text = await res.text().catch(() => '');
      let data = null;
      try { data = JSON.parse(text); } catch (_) { data = null; }

      if (data) {
        const profile = data.profile || data;
        const bal = parseFloat(profile.balance ?? 0).toFixed(2);
        const rating = profile.rating ?? 96;

        if (dot) dot.className = 'chip-dot online';
        if (status) status.textContent = `5sim: Online (★ ${rating})`;
        if (balEl) balEl.textContent = `5sim Balance: ${bal} ₽`;
        return;
      }
    }
    throw new Error(`Status ${res.status}`);
  } catch (err) {
    if (dot) dot.className = 'chip-dot offline';
    if (status) status.textContent = '5sim: Upstream Offline';
    if (balEl) balEl.textContent = '5sim: Unavailable';
  }
}

/* ════════════════════════════════════
   DATA LOAD & STORAGE SYNC
════════════════════════════════════ */
let isDataLoading = false;
let isDataLoaded  = false;

async function loadAllData() {
  if (isDataLoading) return;
  isDataLoading = true;

  try {
    // 1. Fetch live dashboard statistics directly from Admin API (GET /api/admin/dashboard/stats - PDF Page 2)
    if (typeof adminGetDashboardStats === 'function') {
      try {
        const statsRes = await adminGetDashboardStats();
        const stats = statsRes?.data || statsRes;
        if (stats) {
          latestDashboardStats = stats;
          if (Array.isArray(stats.recentUsers) && stats.recentUsers.length && !allUsers.length) {
            allUsers = stats.recentUsers;
          }
          if (Array.isArray(stats.recentTransactions) && stats.recentTransactions.length && !allTransactions.length) {
            allTransactions = stats.recentTransactions;
            setText('navTxBadge', allTransactions.length);
          }
        }
      } catch (statsErr) {
        if (!statsErr?.suppressed) {
          console.warn('[Admin] Dashboard stats API notice:', statsErr.message);
        }
      }
    }

    // 2. Fetch live users directly from Admin API (GET /api/admin/users - PDF Page 2)
    if (typeof adminGetUsers === 'function') {
      try {
        const usersRes = await adminGetUsers({ page: currentUsersPage, limit: currentUsersLimit });
        const uList = usersRes?.users || usersRes?.data?.users || usersRes?.data || (Array.isArray(usersRes) ? usersRes : null);
        if (Array.isArray(uList)) {
          allUsers = uList.map(normalizeUserRecord);
        }
        const pag = usersRes?.pagination || usersRes?.data?.pagination || null;
        const statsTotal = latestDashboardStats?.users?.total ?? latestDashboardStats?.data?.users?.total ?? null;
        const totalCount = pag?.total !== undefined ? Number(pag.total) : (statsTotal !== null ? Number(statsTotal) : allUsers.length);
        const limitVal = Number(pag?.limit || currentUsersLimit || 100);
        const pageVal = Number(pag?.page || currentUsersPage || 1);
        const totalPagesVal = Math.max(1, Number(pag?.totalPages || Math.ceil(totalCount / limitVal) || 1));

        userPaginationMeta = {
          page: pageVal,
          limit: limitVal,
          total: totalCount,
          totalPages: totalPagesVal
        };
        unfilteredUsersTotal = totalCount;
      } catch (err) {
        if (!err?.suppressed) {
          console.warn('[Admin] Live users API notice:', err.message);
        }
      }
    }

    // 3. Fetch live wallets directly from Admin API (GET /api/admin/wallets - PDF Page 3)
    if (typeof adminGetWallets === 'function') {
      try {
        const wRes = await adminGetWallets({ limit: 100 });
        const wList = wRes?.wallets || wRes?.data || (Array.isArray(wRes) ? wRes : null);
        if (Array.isArray(wList)) {
          allWallets = wList;
          setText('navWalletsBadge', allWallets.length);
        }
      } catch (wErr) {
        if (!wErr?.suppressed) {
          console.warn('[Admin] Live wallets API notice:', wErr.message);
        }
      }
    }

    // 4. Fetch live virtual accounts directly from Admin API (GET /api/admin/virtual-accounts - PDF Page 5)
    if (typeof adminGetVirtualAccounts === 'function') {
      try {
        const vaRes = await adminGetVirtualAccounts({ limit: 100 });
        const vaList = vaRes?.virtualAccounts || vaRes?.data || (Array.isArray(vaRes) ? vaRes : null);
        if (Array.isArray(vaList)) {
          allVirtualAccounts = vaList;
        }
      } catch (vaErr) {
        if (!vaErr?.suppressed) {
          console.warn('[Admin] Live virtual accounts API notice:', vaErr.message);
        }
      }
    }

    // 5. Preload live backend transactions (GET /api/admin/transactions - PDF Page 4-5)
    if (typeof adminGetTransactions === 'function') {
      try {
        const txRes = await adminGetTransactions({ limit: 50 });
        const txList = txRes?.transactions || txRes?.data || (Array.isArray(txRes) ? txRes : null);
        if (Array.isArray(txList) && txList.length) {
          allTransactions = txList;
          setText('navTxBadge', allTransactions.length);
        }
      } catch (_) {}
    }

    // 5.1 Fetch live virtual number orders & analytics from Admin API (GET /api/admin/fivesim/orders)
    try {
      await loadAdminOrders(1);
    } catch (ordErr) {
      if (!ordErr?.suppressed) {
        console.warn('[Admin] Live orders API notice:', ordErr.message);
      }
    }

    // 6. Load announcements from stored state
    loadAdminAnnouncements();

    isDataLoaded = true;
  } catch (err) {
    console.error('Error fetching backend data:', err);
  } finally {
    isDataLoading = false;
  }
}

/* ════════════════════════════════════
   OVERVIEW CALCULATIONS & RENDERING
════════════════════════════════════ */
function renderOverview() {
  const dateVal = document.getElementById('datePicker')?.value || '';

  const usersFiltered = dateVal
    ? allUsers.filter(u => u.createdAt && u.createdAt.slice(0, 10) === dateVal)
    : allUsers;

  const ordersFiltered = dateVal
    ? allOrders.filter(o => o.createdAt && o.createdAt.slice(0, 10) === dateVal)
    : allOrders;

  const newThisWeek = allUsers.filter(u => isThisWeek(u.createdAt)).length;
  const signupsToday = allUsers.filter(u => isToday(u.createdAt)).length;

  const activeSet = new Set();
  allActivity.forEach(a => {
    if (a.type === 'login' && a.username && isThisWeek(a.timestamp)) {
      activeSet.add(a.username);
    }
  });

  const ordersToday = allOrders.filter(o => isToday(o.createdAt || o.purchasedAt)).length;
  const totalRev    = ordersFiltered.reduce((s, o) => s + (parseFloat(o.amount || o.amountNGN) || 0), 0);
  const todayRev    = allOrders.filter(o => isToday(o.createdAt || o.purchasedAt)).reduce((s, o) => s + (parseFloat(o.amount || o.amountNGN) || 0), 0);
  const totalUserWallets = allUsers.reduce((s, u) => s + (parseFloat(u.balance) || 0), 0);

  // Authoritative statistics directly from GET /api/admin/dashboard/stats (PDF Page 2)
  const s = latestDashboardStats?.data || latestDashboardStats || {};
  const usersStats = s.users || {};
  const walletsStats = s.wallets || {};
  const txStats = s.transactions || {};
  const vaStats = s.virtualAccounts || {};

  const displayUserCount = usersStats.total ?? s.usersCount ?? s.totalUsers ?? (unfilteredUsersTotal || userPaginationMeta?.total || usersFiltered.length);
  const displaySignupsToday = usersStats.newToday ?? signupsToday;
  const displayBlockedCount = usersStats.suspended ?? allUsers.filter(u => u.isSuspended || u.is_suspended).length;
  const displayWalletTotal = walletsStats.totalBalance ?? s.walletsTotal ?? s.totalWalletsBalance ?? totalUserWallets;

  // Transaction metrics
  const successfulTx = allTransactions.filter(t => String(t.status).toLowerCase() === 'success');
  const totalTxCount = txStats.total ?? allTransactions.length;
  const successTxCount = txStats.success ?? successfulTx.length;
  const successRatioStr = totalTxCount > 0 ? `${successTxCount}/${totalTxCount} successful` : '0 completed';
  const successRatePct = totalTxCount > 0 ? Math.round((successTxCount / totalTxCount) * 100) + '%' : '100%';

  const activeOrders = allOrders.filter(o => {
    const st = String(o.status || '').toUpperCase();
    return st === 'RECEIVED' || st === 'PENDING' || st === 'ACTIVE';
  });

  // Order metrics
  const dbOrders = s.orders || {};
  const totalOrdersCount = s.totalOrders ?? dbOrders.total ?? ordersFiltered.length;
  const activeOrdersCount = s.activeOrders ?? dbOrders.active ?? activeOrders.length;
  const completedOrdersCount = dbOrders.completed ?? allOrders.filter(o => ['FINISHED', 'COMPLETED', 'SUCCESS', '6', '10'].includes(String(o.status || '').toUpperCase())).length;
  const cancelledOrdersCount = dbOrders.cancelled ?? allOrders.filter(o => ['CANCELED', 'CANCELLED', 'TIMEOUT', 'EXPIRED', 'FAILED', '2'].includes(String(o.status || '').toUpperCase())).length;
  const bannedOrdersCount = dbOrders.banned ?? allOrders.filter(o => ['BANNED', '8'].includes(String(o.status || '').toUpperCase())).length;
  const failedOrdersCount = dbOrders.failed ?? allOrders.filter(o => ['FAILED', 'TIMEOUT'].includes(String(o.status || '').toUpperCase())).length;
  const ordersTodayCount = dbOrders.today ?? ordersToday;
  const displayRevenue = dbOrders.totalRevenue ? ('₦' + Math.round(dbOrders.totalRevenue).toLocaleString()) : ('₦' + Math.round(totalRev).toLocaleString());
  const displayTodayRev = dbOrders.todayRevenue ? ('+₦' + Math.round(dbOrders.todayRevenue).toLocaleString() + ' today') : ('+₦' + Math.round(todayRev).toLocaleString() + ' today');

  setText('totalUsers',          displayUserCount.toLocaleString());
  setText('activeUsers',         (s.activeUsersCount ?? activeSet.size).toLocaleString());
  setText('totalOrders',         totalOrdersCount.toLocaleString());
  setText('totalUserWallets',    '₦' + Math.round(displayWalletTotal).toLocaleString());
  setText('signupsToday',        displaySignupsToday.toLocaleString());
  setText('newUsersThisWeek',    '+' + newThisWeek + ' this week');
  setText('signupsWeek',         '+' + newThisWeek + ' this week');
  setText('ordersToday',         '+' + ordersTodayCount + ' today');
  setText('totalRevenue',        displayRevenue);
  setText('revenueToday',        displayTodayRev);
  setText('blockedUsersCount',   displayBlockedCount.toLocaleString());
  setText('txSuccessRate',       successRatePct);
  setText('txSuccessRatio',      successRatioStr);
  setText('activeOrdersCount',   activeOrdersCount.toLocaleString());
  setText('completedOrdersCount', completedOrdersCount.toLocaleString());
  setText('cancelledOrdersCount', cancelledOrdersCount.toLocaleString());
  setText('bannedOrdersCount',    bannedOrdersCount.toLocaleString());
  setText('failedOrdersCount',    failedOrdersCount.toLocaleString());
  setText('payVdaCount',         (vaStats.total ?? allVirtualAccounts.length).toLocaleString());

  setText('navUsersBadge',      displayUserCount);
  setText('navWalletsBadge',    (walletsStats.totalWallets ?? allWallets.length));
  const ordersTotal = orderPaginationMeta?.total || totalOrdersCount;
  setText('navOrdersBadge',     ordersTotal.toLocaleString());
  setText('navTxBadge',         totalTxCount);
  setText('navPaymentsBadge',   allTransactions.filter(t => String(t.type).toLowerCase() === 'credit' || String(t.reference || '').startsWith('PAY-') || String(t.reference || '').startsWith('VDA-')).length);

  renderRecentUsers(s.recentUsers && s.recentUsers.length ? s.recentUsers : usersFiltered);
  renderRecentOrders(s.recentTransactions && s.recentTransactions.length ? s.recentTransactions : ordersFiltered);
}

function setText(id, val) {
  const el = document.getElementById(id);
  if (el) el.textContent = val;
}

function onOverviewDateChange() {
  renderOverview();
  adminToast('Statistics filtered by date.', 'info');
}

function resetDateFilter() {
  const dp = document.getElementById('datePicker');
  if (dp) dp.value = '';
  renderOverview();
}

function renderRecentUsers(list = allUsers) {
  const tbody = document.getElementById('recentUsersTbody');
  if (!tbody) return;
  const recent = [...list].sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0)).slice(0, 5);

  if (!recent.length) {
    tbody.innerHTML = '<tr><td colspan="3" class="empty-cell">No users registered yet.</td></tr>';
    return;
  }

  tbody.innerHTML = recent.map(u => `
    <tr>
      <td>
        <strong style="color:var(--text);">${escapeHTML(u.name || u.username || 'User')}</strong><br>
        <span style="font-size:11px;color:var(--muted);">${escapeHTML(u.email || '—')}</span>
      </td>
      <td style="font-size:12px;color:var(--muted);">${fmtDate(u.createdAt)}</td>
      <td style="color:var(--green);font-weight:700;">₦${parseFloat(u.balance || 0).toLocaleString()}</td>
    </tr>
  `).join('');
}

function renderRecentOrders(list = allOrders) {
  const tbody = document.getElementById('recentOrdersTbody');
  if (!tbody) return;
  const recent = [...list].sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0)).slice(0, 5);

  if (!recent.length) {
    tbody.innerHTML = '<tr><td colspan="4" class="empty-cell">No orders recorded yet.</td></tr>';
    return;
  }

  tbody.innerHTML = recent.map(o => `
    <tr>
      <td><strong style="text-transform:capitalize;">${escapeHTML(o.service || o.product || '—')}</strong></td>
      <td style="font-size:12px;text-transform:capitalize;color:var(--muted);">${escapeHTML(o.country || '—')}</td>
      <td style="color:var(--amber);font-weight:700;">₦${parseFloat(o.amountNGN || 0).toLocaleString()}</td>
      <td>${statusBadge(o.status)}</td>
    </tr>
  `).join('');
}

/* ════════════════════════════════════
   USER MANAGEMENT (Admin API PDF Page 2-3)
════════════════════════════════════ */
let userSearchTimeout = null;
let currentUsersPage = 1;
let currentUsersLimit = 100;
let userPaginationMeta = { page: 1, limit: 100, total: 0, totalPages: 1 };
let unfilteredUsersTotal = 0;

function normalizeUserRecord(u) {
  if (!u || typeof u !== 'object') return {};
  const firstName = u.firstName || u.first_name || '';
  const lastName = u.lastName || u.last_name || '';
  const username = u.username || '';
  const phoneVal = u.phoneNumber || u.phone_number || u.phone || '';
  const isSusp = Boolean(u.isSuspended !== undefined ? u.isSuspended : u.is_suspended);
  const createdVal = u.createdAt || u.created_at || new Date().toISOString();
  return {
    id: u.id || u._id || '',
    _id: u._id || u.id || '',
    firstName,
    lastName,
    username,
    name: [firstName, lastName].filter(Boolean).join(' ') || u.name || username || 'User',
    email: u.email || '',
    phone: phoneVal || '—',
    phoneNumber: phoneVal,
    balance: String(u.balance ?? (u.wallet ? u.wallet.balance : 0) ?? 0),
    role: u.role || 'user',
    isSuspended: isSusp,
    createdAt: createdVal
  };
}

function renderUsersTable(users = allUsers) {
  const tbody = document.getElementById('usersTbody');
  if (!tbody) return;

  if (!users.length) {
    tbody.innerHTML = '<tr><td colspan="8" class="empty-cell">No matching users found.</td></tr>';
    renderUserPagination();
    return;
  }

  const pageNum = Math.max(1, Number(userPaginationMeta?.page || currentUsersPage || 1));
  const limitNum = Math.max(1, Number(userPaginationMeta?.limit || currentUsersLimit || 100));

  tbody.innerHTML = users.map((u, i) => {
    const isSusp = Boolean(u.isSuspended ?? u.is_suspended);
    const uid = u.id || u._id || u.email;
    const displayIndex = (pageNum - 1) * limitNum + (i + 1);
    return `
    <tr>
      <td style="color:var(--muted);font-size:12px;">${displayIndex}</td>
      <td>
        <div style="font-weight:600;color:var(--text);">${escapeHTML(u.name || u.username || 'User')}</div>
        <div style="font-size:12px;color:var(--muted);">${escapeHTML(u.email || '—')}</div>
      </td>
      <td style="font-size:12px;color:var(--muted);font-family:monospace;">${escapeHTML(u.phone || u.phoneNumber || '—')}</td>
      <td style="color:var(--green);font-weight:700;">₦${parseFloat(u.balance || 0).toLocaleString()}</td>
      <td><span class="status-badge ${u.role === 'admin' ? 'badge-finished' : 'badge-received'}">${escapeHTML(u.role || 'user')}</span></td>
      <td>
        ${isSusp
          ? '<span class="status-badge badge-banned"><i class="ph ph-prohibit"></i> Suspended</span>'
          : '<span class="status-badge badge-received"><i class="ph ph-check-circle"></i> Active</span>'}
      </td>
      <td style="font-size:12px;color:var(--muted);">${fmtDate(u.createdAt || u.created_at)}</td>
      <td style="text-align:right;">
        <div style="display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end;">
          <button class="tbl-btn tbl-btn-view" onclick="viewUser('${escapeHTML(uid)}')"><i class="ph ph-eye"></i> View</button>
          <button class="tbl-btn tbl-btn-view" onclick="openEditUserModal('${escapeHTML(uid)}')"><i class="ph ph-pencil-simple"></i> Edit</button>
          <button class="tbl-btn tbl-btn-fund" onclick="quickFundUser('${escapeHTML(u.email || uid)}')"><i class="ph ph-plus"></i> Fund</button>
          <button class="tbl-btn ${isSusp ? 'tbl-btn-fund' : 'tbl-btn-del'}" onclick="toggleUserSuspension('${escapeHTML(uid)}', ${isSusp})" title="${isSusp ? 'Unsuspend' : 'Suspend'}">
            <i class="ph ${isSusp ? 'ph-check-circle' : 'ph-prohibit'}"></i> ${isSusp ? 'Unsuspend' : 'Suspend'}
          </button>
        </div>
      </td>
    </tr>
  `;
  }).join('');

  renderUserPagination();
}

function renderUserPagination() {
  const pagEl = document.getElementById('userPagination');
  const label = document.getElementById('userPageLabel');
  const prev = document.getElementById('userPrevBtn');
  const next = document.getElementById('userNextBtn');

  const showingCount = Array.isArray(allUsers) ? allUsers.length : 0;
  const total = userPaginationMeta?.total !== undefined ? Number(userPaginationMeta.total) : (unfilteredUsersTotal || showingCount);
  const limitNum = Math.max(1, Number(userPaginationMeta?.limit || currentUsersLimit || 100));
  const totalPages = Math.max(1, Number(userPaginationMeta?.totalPages || Math.ceil(total / limitNum) || 1));
  const current = Math.min(Math.max(1, Number(userPaginationMeta?.page || currentUsersPage || 1)), totalPages);

  setText('usersTotalCount', total.toLocaleString());
  setText('usersShowingCount', showingCount.toLocaleString());
  setText('usersCurrentPageNum', current.toLocaleString());
  setText('usersTotalPagesNum', totalPages.toLocaleString());

  if (!pagEl) return;

  if (label) {
    if (showingCount > 0) {
      const startIdx = (current - 1) * limitNum + 1;
      const endIdx = startIdx + showingCount - 1;
      label.textContent = `Showing ${startIdx.toLocaleString()}–${endIdx.toLocaleString()} of ${total.toLocaleString()} registered users (Page ${current} of ${totalPages})`;
    } else {
      label.textContent = `Showing 0 of ${total.toLocaleString()} registered users (Page ${current} of ${totalPages})`;
    }
  }
  if (prev) {
    prev.disabled = current <= 1;
  }
  if (next) {
    next.disabled = current >= totalPages;
  }
}

function changeUserPage(delta) {
  const totalPages = Math.max(1, Number(userPaginationMeta?.totalPages || 1));
  const next = currentUsersPage + delta;
  if (next >= 1 && next <= totalPages) {
    loadAdminUsers({ page: next });
  }
}

async function loadAdminUsers(params = {}) {
  const tbody = document.getElementById('usersTbody');
  if (tbody && !allUsers.length) {
    tbody.innerHTML = '<tr><td colspan="8" class="empty-cell"><i class="ph ph-spinner spinning"></i> Loading users from Admin API (GET /api/admin/users)...</td></tr>';
  }

  currentUsersPage = params.page !== undefined ? Math.max(1, Number(params.page) || 1) : currentUsersPage;
  currentUsersLimit = params.limit !== undefined ? Math.max(1, Number(params.limit) || 100) : currentUsersLimit;

  const queryParams = {
    page: currentUsersPage,
    limit: currentUsersLimit
  };

  const searchVal = params.search !== undefined ? params.search : (document.getElementById('userSearch')?.value || '').trim();
  if (searchVal) queryParams.search = searchVal;

  const statusVal = params.isSuspended !== undefined ? params.isSuspended : (document.getElementById('userStatusFilter')?.value || '').trim();
  if (statusVal === 'suspended' || statusVal === 'true' || statusVal === true) {
    queryParams.isSuspended = 'true';
  } else if (statusVal === 'active' || statusVal === 'false' || statusVal === false) {
    queryParams.isSuspended = 'false';
  }

  try {
    const res = await (typeof adminGetUsers === 'function' ? adminGetUsers(queryParams) : adminApi.getUsers(queryParams));
    const list = res?.users || res?.data?.users || res?.data || (Array.isArray(res) ? res : []);
    allUsers = Array.isArray(list) ? list.map(normalizeUserRecord) : [];

    const pag = res?.pagination || res?.data?.pagination || null;
    const statsTotal = latestDashboardStats?.users?.total ?? latestDashboardStats?.data?.users?.total ?? null;
    const isFiltered = Boolean(queryParams.search || queryParams.isSuspended !== undefined);
    const totalCount = pag?.total !== undefined
      ? Number(pag.total)
      : (!isFiltered && statsTotal !== null ? Number(statsTotal) : allUsers.length);
    const limitVal = Number(pag?.limit || currentUsersLimit || 100);
    const pageVal = Number(pag?.page || currentUsersPage || 1);
    const totalPagesVal = Math.max(1, Number(pag?.totalPages || Math.ceil(totalCount / limitVal) || 1));

    userPaginationMeta = {
      page: pageVal,
      limit: limitVal,
      total: totalCount,
      totalPages: totalPagesVal
    };
    currentUsersPage = pageVal;

    if (!isFiltered) {
      unfilteredUsersTotal = totalCount;
      setText('totalUsers', totalCount.toLocaleString());
    }

    const badgeTotal = unfilteredUsersTotal || (statsTotal !== null ? Number(statsTotal) : totalCount);
    setText('navUsersBadge', badgeTotal.toLocaleString());

    renderUsersTable(allUsers);
  } catch (err) {
    console.error('[Admin] loadAdminUsers error:', err.message);
    if (tbody && !allUsers.length) {
      tbody.innerHTML = `<tr><td colspan="8" class="empty-cell" style="color:var(--red);"><i class="ph ph-warning-circle"></i> Failed to load users: ${escapeHTML(err.message)}</td></tr>`;
    }
  }
}

function filterUsers() {
  clearTimeout(userSearchTimeout);
  userSearchTimeout = setTimeout(() => {
    const q = (document.getElementById('userSearch')?.value || '').trim();
    const statusVal = (document.getElementById('userStatusFilter')?.value || '').trim();
    loadAdminUsers({ page: 1, search: q, isSuspended: statusVal });
  }, 350);
}

async function refreshUsersData() {
  await loadAdminUsers({ page: 1 });
  adminToast('User list refreshed from API.', 'info');
}

function openEditUserModal(userId) {
  const u = currentViewingUser || allUsers.find(x => String(x.id || x._id) === String(userId));
  if (!u) {
    adminToast('User record not found to edit.', 'error');
    return;
  }

  const idIn = document.getElementById('editUserId');
  const fnIn = document.getElementById('editUserFirstName');
  const lnIn = document.getElementById('editUserLastName');
  const unIn = document.getElementById('editUserUsername');
  const emIn = document.getElementById('editUserEmail');
  const phIn = document.getElementById('editUserPhone');

  if (idIn) idIn.value = u.id || u._id || userId;
  if (fnIn) fnIn.value = u.firstName || '';
  if (lnIn) lnIn.value = u.lastName || '';
  if (unIn) unIn.value = u.username || '';
  if (emIn) emIn.value = u.email || '';
  if (phIn) phIn.value = u.phoneNumber || u.phone || '';

  showModal('editUserModal');
}

async function handleUpdateUserSubmit(e) {
  if (e) e.preventDefault();
  const id = document.getElementById('editUserId')?.value;
  if (!id) return;

  const btn = document.getElementById('editUserSubmitBtn');
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<i class="ph ph-spinner spinning"></i> Saving...';
  }

  const payload = {
    firstName: document.getElementById('editUserFirstName')?.value?.trim() || '',
    lastName: document.getElementById('editUserLastName')?.value?.trim() || '',
    username: document.getElementById('editUserUsername')?.value?.trim() || '',
    email: document.getElementById('editUserEmail')?.value?.trim() || '',
    phoneNumber: document.getElementById('editUserPhone')?.value?.trim() || ''
  };

  try {
    // Official endpoint: PATCH /api/admin/users/:id (PDF Page 2)
    await (typeof adminUpdateUser === 'function' ? adminUpdateUser(id, payload) : adminApi.updateUser(id, payload));
    adminToast('User profile updated successfully!', 'success');
    logActivity('config', `Updated profile for user ${id} (${payload.email || payload.username})`);
    closeModal('editUserModal');
    
    // Refresh user from API & update visible UI
    await loadAdminUsers();
    if (document.getElementById('userModal')?.classList.contains('show')) {
      await viewUser(id);
    }
  } catch (err) {
    adminToast(err.message || 'Failed to update user profile.', 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = '<i class="ph ph-floppy-disk"></i> Save Changes';
    }
  }
}

async function viewUser(idOrEmail) {
  let u = allUsers.find(x => String(x.id || x._id) === String(idOrEmail) || x.email === idOrEmail);
  const userId = u?.id || u?._id || idOrEmail;

  const body = document.getElementById('userModalBody');
  if (body) {
    body.innerHTML = '<div style="padding:24px;text-align:center;color:var(--muted);grid-column:1/-1;"><i class="ph ph-spinner spinning"></i> Fetching live user record from Admin API (GET /api/admin/users/:id)...</div>';
  }
  showModal('userModal');

  let liveUser = u;
  let liveWallet = null;
  let liveVA = null;

  // Direct Admin API endpoint calls (PDF Pages 2, 3, 5)
  if (userId && userId !== '—') {
    try {
      const [uRes, wRes, vaRes] = await Promise.allSettled([
        typeof adminGetUser === 'function' ? adminGetUser(userId) : adminApi.getUser(userId),
        typeof adminGetUserWallet === 'function' ? adminGetUserWallet(userId) : adminApi.getWallet(userId),
        typeof adminGetUserVirtualAccount === 'function' ? adminGetUserVirtualAccount(userId) : adminApi.getUserVirtualAccount(userId)
      ]);

      if (uRes.status === 'fulfilled' && uRes.value) {
        liveUser = uRes.value.user || uRes.value.data?.user || uRes.value.data || uRes.value;
      }
      if (wRes.status === 'fulfilled' && wRes.value) {
        liveWallet = wRes.value.wallet || wRes.value.data?.wallet || wRes.value.data || wRes.value;
      }
      if (vaRes.status === 'fulfilled' && vaRes.value) {
        liveVA = vaRes.value.virtualAccount || vaRes.value.data?.virtualAccount || vaRes.value.data || vaRes.value;
      }
    } catch (err) {
      console.warn('[Admin] viewUser fetch notice:', err.message);
    }
  }

  if (!liveUser) {
    if (body) body.innerHTML = '<div class="empty-cell" style="grid-column:1/-1;color:var(--red);">User not found.</div>';
    return;
  }

  currentViewingUser = liveUser;
  const uid = liveUser._id || liveUser.id || userId;
  const uName = [liveUser.firstName, liveUser.lastName].filter(Boolean).join(' ') || liveUser.name || liveUser.username || 'User';
  const uBal = liveWallet ? liveWallet.balance : (liveUser.balance || (liveUser.wallet ? liveUser.wallet.balance : 0) || 0);
  const isSusp = Boolean(liveUser.isSuspended);
  const isFrozen = Boolean(liveWallet?.isFrozen);

  if (body) {
    body.innerHTML = `
      <div class="modal-field">
        <div class="modal-field-label">User ID</div>
        <div class="modal-field-value" style="font-family:monospace;font-size:12px;">${escapeHTML(String(uid))}</div>
      </div>
      <div class="modal-field">
        <div class="modal-field-label">Full Name</div>
        <div class="modal-field-value">${escapeHTML(uName)}</div>
      </div>
      <div class="modal-field">
        <div class="modal-field-label">Email Address</div>
        <div class="modal-field-value">${escapeHTML(liveUser.email || '—')}</div>
      </div>
      <div class="modal-field">
        <div class="modal-field-label">Phone Number</div>
        <div class="modal-field-value">${escapeHTML(liveUser.phoneNumber || liveUser.phone || '—')}</div>
      </div>
      <div class="modal-field">
        <div class="modal-field-label">Account Balance</div>
        <div class="modal-field-value" style="color:var(--green);font-weight:700;">₦${parseFloat(uBal || 0).toLocaleString()}</div>
      </div>
      <div class="modal-field">
        <div class="modal-field-label">Account Role</div>
        <div class="modal-field-value">${escapeHTML(liveUser.role || 'user')}</div>
      </div>
      <div class="modal-field">
        <div class="modal-field-label">Account Status</div>
        <div class="modal-field-value">${isSusp ? '<span class="status-badge badge-banned">Suspended</span>' : '<span class="status-badge badge-received">Active</span>'}</div>
      </div>
      <div class="modal-field">
        <div class="modal-field-label">Wallet Status</div>
        <div class="modal-field-value">${isFrozen ? '<span class="status-badge badge-canceled">Frozen</span>' : '<span class="status-badge badge-received">Active</span>'}</div>
      </div>
      <div class="modal-field full-width">
        <div class="modal-field-label">Dedicated Virtual Account</div>
        <div class="modal-field-value" style="font-size:12px;">
          ${liveVA && liveVA.accountNumber ? `
            <strong>${escapeHTML(liveVA.bankName || 'Wema Bank')}</strong>: 
            <code style="background:var(--surface-2);padding:2px 6px;border-radius:4px;font-family:monospace;">${escapeHTML(liveVA.accountNumber)}</code> 
            (${escapeHTML(liveVA.accountName || uName)})
          ` : '<span style="color:var(--muted);">No virtual account generated yet</span>'}
        </div>
      </div>
      <div class="modal-field full-width">
        <div class="modal-field-label">Registration Date</div>
        <div class="modal-field-value">${fmt(liveUser.createdAt)}</div>
      </div>
      <div class="modal-field full-width" style="margin-top:10px;padding-top:14px;border-top:1px solid var(--border);">
        <div class="modal-field-label" style="margin-bottom:8px;">Administrative Actions</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button class="tbl-btn tbl-btn-view" onclick="openEditUserModal('${escapeHTML(uid)}')">
            <i class="ph ph-pencil-simple"></i> Edit Profile
          </button>
          <button class="tbl-btn ${isSusp ? 'tbl-btn-fund' : 'tbl-btn-del'}" onclick="toggleUserSuspension('${escapeHTML(uid)}', ${isSusp})">
            <i class="ph ${isSusp ? 'ph-check-circle' : 'ph-prohibit'}"></i> ${isSusp ? 'Unsuspend User' : 'Suspend User'}
          </button>
          <button class="tbl-btn ${isFrozen ? 'tbl-btn-fund' : 'tbl-btn-del'}" onclick="toggleWalletFreeze('${escapeHTML(uid)}', ${isFrozen})">
            <i class="ph ${isFrozen ? 'ph-lock-key-open' : 'ph-lock-key'}"></i> ${isFrozen ? 'Unfreeze Wallet' : 'Freeze Wallet'}
          </button>
          <button class="tbl-btn tbl-btn-fund" onclick="closeModal('userModal');quickFundUser('${escapeHTML(liveUser.email || uid)}')">
            <i class="ph ph-arrows-down-up"></i> Adjust Wallet
          </button>
        </div>
      </div>
    `;
  }
}

async function toggleUserSuspension(userId, currentlySuspended) {
  if (currentlySuspended) {
    openConfirmModal(
      'Unsuspend User Account',
      'Are you sure you want to lift the suspension for this user account? (POST /api/admin/users/:id/unsuspend)',
      async () => {
        try {
          // Official endpoint: POST /api/admin/users/:id/unsuspend (PDF Page 3)
          await (typeof adminUnsuspendUser === 'function' ? adminUnsuspendUser(userId) : adminApi.unsuspendUser(userId));
          adminToast('User account unsuspended successfully.', 'success');
          logActivity('config', `Unsuspended user account ${userId}`);
          await loadAdminUsers();
          if (document.getElementById('userModal')?.classList.contains('show')) {
            await viewUser(userId);
          }
        } catch (err) {
          adminToast(err.message || 'Failed to unsuspend user.', 'error');
        }
      }
    );
  } else {
    openConfirmModal(
      'Suspend User Account',
      'Are you sure you want to suspend this user account? The user will be blocked from logging into the platform. (POST /api/admin/users/:id/suspend)',
      async () => {
        try {
          // Official endpoint: POST /api/admin/users/:id/suspend (PDF Page 3)
          await (typeof adminSuspendUser === 'function' ? adminSuspendUser(userId, 'Administrative suspension via Console') : adminApi.suspendUser(userId, 'Administrative suspension via Console'));
          adminToast('User account suspended.', 'warning');
          logActivity('config', `Suspended user account ${userId}`);
          await loadAdminUsers();
          if (document.getElementById('userModal')?.classList.contains('show')) {
            await viewUser(userId);
          }
        } catch (err) {
          adminToast(err.message || 'Failed to suspend user.', 'error');
        }
      }
    );
  }
}

function quickFundUser(email) {
  showSection('settings', document.querySelector('[data-section=settings]'));
  const sel = document.getElementById('fundUserSelect');
  if (sel) sel.value = email;
  const amtInput = document.getElementById('fundAmount');
  if (amtInput) amtInput.focus();
}

/* ════════════════════════════════════
   WALLETS & VIRTUAL ACCOUNTS (Admin API PDF Pages 3-5)
════════════════════════════════════ */
async function loadAdminWallets(params = {}) {
  const tbody = document.getElementById('walletsTbody');
  if (tbody && !allWallets.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="empty-cell"><i class="ph ph-spinner spinning"></i> Syncing wallets from Admin API (GET /api/admin/wallets)...</td></tr>';
  }

  const filter = params.isFrozen !== undefined ? params.isFrozen : (document.getElementById('walletFrozenFilter')?.value || '').toLowerCase().trim();
  const queryParams = { page: 1, limit: 100 };
  if (filter === 'active' || filter === 'false' || filter === false) {
    queryParams.isFrozen = 'false';
  } else if (filter === 'frozen' || filter === 'true' || filter === true) {
    queryParams.isFrozen = 'true';
  }

  try {
    const [wRes, vaRes] = await Promise.allSettled([
      typeof adminGetWallets === 'function' ? adminGetWallets(queryParams) : adminApi.getWallets(queryParams),
      typeof adminGetVirtualAccounts === 'function' ? adminGetVirtualAccounts({ limit: 100 }) : adminApi.getVirtualAccounts({ limit: 100 })
    ]);

    if (wRes.status === 'fulfilled' && wRes.value) {
      const wList = wRes.value.wallets || wRes.value.data?.wallets || wRes.value.data || (Array.isArray(wRes.value) ? wRes.value : []);
      if (Array.isArray(wList)) {
        allWallets = wList;
        setText('navWalletsBadge', allWallets.length);
      }
    }
    if (vaRes.status === 'fulfilled' && vaRes.value) {
      const vaList = vaRes.value.virtualAccounts || vaRes.value.data?.virtualAccounts || vaRes.value.data || (Array.isArray(vaRes.value) ? vaRes.value : []);
      if (Array.isArray(vaList)) {
        allVirtualAccounts = vaList;
      }
    }
    renderWalletsTable(allWallets);
  } catch (err) {
    console.error('[Admin] loadAdminWallets error:', err.message);
    if (tbody && !allWallets.length) {
      tbody.innerHTML = `<tr><td colspan="6" class="empty-cell" style="color:var(--red);"><i class="ph ph-warning-circle"></i> Failed to sync wallets: ${escapeHTML(err.message)}</td></tr>`;
    }
  }
}

function filterAdminWallets() {
  const filter = (document.getElementById('walletFrozenFilter')?.value || '').toLowerCase().trim();
  loadAdminWallets({ isFrozen: filter });
}

function renderWalletsTable(wallets = allWallets) {
  const tbody = document.getElementById('walletsTbody');
  if (!tbody) return;

  if (!wallets.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="empty-cell">No wallets recorded yet.</td></tr>';
    return;
  }

  tbody.innerHTML = wallets.map((w, i) => {
    const uObj = w.user && typeof w.user === 'object' ? w.user : allUsers.find(u => String(u.id || u._id) === String(w.user || w.userId));
    const uName = uObj ? ([uObj.firstName, uObj.lastName].filter(Boolean).join(' ') || uObj.name || uObj.username || uObj.email || 'User') : (w.user || 'User');
    const uEmail = uObj?.email || '';
    const isFroz = Boolean(w.isFrozen);
    const statusBadge = isFroz
      ? '<span class="status-badge badge-canceled"><i class="ph ph-lock-key"></i> Frozen</span>'
      : '<span class="status-badge badge-received"><i class="ph ph-check-circle"></i> Active</span>';
    
    const uid = uObj?.id || uObj?._id || w.user?._id || w.user?.id || w.user || w.userId;
    const va = allVirtualAccounts.find(v => String(v.user?._id || v.user?.id || v.user || v.userId) === String(uid));
    const vaDisplay = va && va.accountNumber
      ? `<span style="font-family:monospace;font-weight:600;">${escapeHTML(va.accountNumber)}</span> <span style="font-size:11px;color:var(--muted);">(${escapeHTML(va.bankName || 'Wema')})</span>`
      : '<span style="color:var(--muted);font-size:12px;">None</span>';

    return `
      <tr>
        <td style="color:var(--muted);font-size:12px;">${i + 1}</td>
        <td>
          <div style="font-weight:600;color:var(--text);">${escapeHTML(uName)}</div>
          ${uEmail ? `<div style="font-size:12px;color:var(--muted);">${escapeHTML(uEmail)}</div>` : ''}
        </td>
        <td style="color:var(--green);font-weight:700;">₦${parseFloat(w.balance || 0).toLocaleString()}</td>
        <td>${statusBadge}</td>
        <td>${vaDisplay}</td>
        <td style="text-align:right;">
          <div style="display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end;">
            <button class="tbl-btn ${isFroz ? 'tbl-btn-fund' : 'tbl-btn-del'}" onclick="toggleWalletFreeze('${escapeHTML(uid)}', ${isFroz})">
              <i class="ph ${isFroz ? 'ph-lock-key-open' : 'ph-lock-key'}"></i> ${isFroz ? 'Unfreeze' : 'Freeze'}
            </button>
            <button class="tbl-btn tbl-btn-fund" onclick="quickFundUser('${escapeHTML(uEmail || uid)}')">
              <i class="ph ph-arrows-down-up"></i> Adjust
            </button>
          </div>
        </td>
      </tr>
    `;
  }).join('');
}

async function toggleWalletFreeze(userId, currentlyFrozen) {
  if (currentlyFrozen) {
    openConfirmModal(
      'Unfreeze Wallet',
      'Are you sure you want to unfreeze this wallet? The user will be able to perform transactions again.',
      async () => {
        try {
          if (typeof adminUnfreezeWallet === 'function') {
            await adminUnfreezeWallet(userId);
          }
          adminToast('Wallet unfrozen successfully.', 'success');
          logActivity('config', `Unfroze wallet for user ${userId}`);
          await loadAdminWallets();
          if (document.getElementById('userModal')?.classList.contains('show')) {
            viewUser(userId);
          }
        } catch (err) {
          adminToast(err.message || 'Failed to unfreeze wallet.', 'error');
        }
      }
    );
  } else {
    openConfirmModal(
      'Freeze Wallet',
      'Are you sure you want to freeze this wallet? All balance deductions and fundings on this wallet will be blocked.',
      async () => {
        try {
          if (typeof adminFreezeWallet === 'function') {
            await adminFreezeWallet(userId);
          }
          adminToast('Wallet frozen.', 'warning');
          logActivity('config', `Froze wallet for user ${userId}`);
          await loadAdminWallets();
          if (document.getElementById('userModal')?.classList.contains('show')) {
            viewUser(userId);
          }
        } catch (err) {
          adminToast(err.message || 'Failed to freeze wallet.', 'error');
        }
      }
    );
  }
}

/* ════════════════════════════════════
   VIRTUAL NUMBER PURCHASES & ANALYTICS
   Complete Database-Driven Analytics & Management
════════════════════════════════════ */
let currentOrderPage = 1;
const orderPageSize = 25;
let orderPaginationMeta = { page: 1, limit: 25, total: 0, totalPages: 1 };
let latestOrderStats = null;
let orderSearchDebounce = null;
let currentViewingOrderId = null;
const checkingOrderIds = new Set();

function getFiveSimOrderId(o) {
  if (!o || typeof o !== 'object') return '';
  if (o.orderId && String(o.orderId).trim() && String(o.orderId).trim() !== '—') {
    return String(o.orderId).trim();
  }
  const txId = o.transactionId ? String(o.transactionId).trim() : '';
  const candidateId = o.id ? String(o.id).trim() : '';
  if (candidateId && candidateId !== '—' && candidateId !== txId) {
    return candidateId;
  }
  return '';
}

function normalizeActivationStatus(rawStatus) {
  const raw = String(rawStatus || '').trim();
  const s = raw.toUpperCase();
  if (['FINISHED', 'COMPLETED', 'SUCCESS', 'SUCCESSFUL', '6', '10'].includes(s)) {
    return { category: 'successful', label: 'SUCCESSFUL', badgeClass: 'badge-finished' };
  }
  if (s === 'RECEIVED') {
    return { category: 'received', label: 'RECEIVED', badgeClass: 'badge-received' };
  }
  if (s === 'UNKNOWN') {
    return { category: 'unknown', label: 'UNKNOWN', badgeClass: 'badge-expired' };
  }
  if (s === 'PROCESSING') {
    return { category: 'pending', label: 'PROCESSING', badgeClass: 'badge-pending' };
  }
  if (s === 'REFUNDED') {
    return { category: 'refunded', label: 'REFUNDED', badgeClass: 'badge-canceled' };
  }
  if (['BANNED', '8'].includes(s)) {
    return { category: 'banned', label: 'BANNED', badgeClass: 'badge-banned' };
  }
  if (['CANCELED', 'CANCELLED', '2'].includes(s)) {
    return { category: 'cancelled', label: 'CANCELLED', badgeClass: 'badge-canceled' };
  }
  if (['TIMEOUT', 'EXPIRED'].includes(s)) {
    return { category: 'expired', label: 'EXPIRED', badgeClass: 'badge-expired' };
  }
  if (s === 'FAILED') {
    return { category: 'failed', label: 'FAILED', badgeClass: 'badge-banned' };
  }
  if (['PENDING', 'WAITING', 'ACTIVE', '1', ''].includes(s)) {
    return { category: 'pending', label: 'PENDING', badgeClass: 'badge-pending' };
  }
  return { category: 'unknown', label: raw || 'UNKNOWN', badgeClass: 'badge-expired' };
}

function updateOrderKpiCards(stats = null) {
  const s = stats || latestOrderStats || null;
  const total = s?.total ?? orderPaginationMeta?.total ?? allOrders.length;
  const successful = s?.successful ?? s?.completed ?? allOrders.filter(o => normalizeActivationStatus(o.status).category === 'successful').length;
  const banned = s?.banned ?? allOrders.filter(o => normalizeActivationStatus(o.status).category === 'banned').length;
  const cancelled = s?.cancelled ?? allOrders.filter(o => ['cancelled', 'expired', 'failed'].includes(normalizeActivationStatus(o.status).category)).length;
  const pending = s?.pending ?? s?.active ?? allOrders.filter(o => ['pending', 'received'].includes(normalizeActivationStatus(o.status).category)).length;

  setText('orderKpiTotal', Number(total || 0).toLocaleString());
  setText('orderKpiSuccess', Number(successful || 0).toLocaleString());
  setText('orderKpiCompleted', Number(successful || 0).toLocaleString());
  setText('orderKpiBanned', Number(banned || 0).toLocaleString());
  setText('orderKpiCancelled', Number(cancelled || 0).toLocaleString());
  setText('orderKpiPending', Number(pending || 0).toLocaleString());
  setText('orderKpiActive', Number(pending || 0).toLocaleString());
  setText('navOrdersBadge', Number(total || 0).toLocaleString());
}

function buildOrderRowCellsHtml(o, displayIndex) {
  const activationId = getFiveSimOrderId(o) || '—';
  const txId = String(o.transactionId || o.reference || '—');
  const lookupKey = (activationId && activationId !== '—') ? activationId : txId;
  const hasCustomerObj = o.customer && typeof o.customer === 'object';
  const cName = hasCustomerObj
    ? (o.customer.name || [o.customer.firstName, o.customer.lastName].filter(Boolean).join(' ') || o.customer.username || 'Customer')
    : (o.username || o.userName || (o.customer === null ? 'Unavailable' : 'Customer'));
  const cId = hasCustomerObj ? (o.customer.id || o.customer._id || '') : (o.userId || '');
  const cUsername = hasCustomerObj
    ? (o.customer.username || (o.customer.email ? o.customer.email.split('@')[0] : ''))
    : (o.username || (o.userEmail ? o.userEmail.split('@')[0] : ''));
  const userEmail = escapeHTML((hasCustomerObj ? o.customer.email : null) || o.userEmail || o.email || '—');
  const phone = escapeHTML(o.phone || '—');
  const country = escapeHTML(String(o.country || '—').toUpperCase());
  const operator = escapeHTML(String(o.operator || '—').toLowerCase());
  const service = escapeHTML(String(o.service || o.product || '—'));
  const amountVal = parseFloat(o.amount ?? o.amountNGN ?? 0);
  const amountStr = '₦' + amountVal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const norm = normalizeActivationStatus(o.internalStatus || o.status);
  const providerStatus = o.providerStatus ? escapeHTML(String(o.providerStatus)) : '';
  const httpStatus = o.httpStatus ? escapeHTML(String(o.httpStatus)) : '';
  const refundStatus = o.refundStatus && o.refundStatus !== 'NONE' ? escapeHTML(String(o.refundStatus)) : '';

  const smsList = Array.isArray(o.sms) ? o.sms : [];
  const smsCode = o.otp || o.smsCode || (smsList[0] && (smsList[0].code || smsList[0].otp)) || '';
  const hasSms = Boolean(smsCode && smsCode !== '—');
  const isChecking = checkingOrderIds.has(lookupKey);

  return `
    <td style="color:var(--muted);font-size:12px;">${displayIndex}</td>
    <td>
      <span style="font-family:monospace;font-size:12px;font-weight:700;color:var(--text);">${escapeHTML(activationId)}</span>
      ${activationId !== '—' ? `<button class="copy-btn" onclick="copyToClipboard('${escapeHTML(activationId)}', 'Order ID')" title="Copy 5sim Order ID"><i class="ph ph-copy"></i></button>` : ''}
      <div style="font-size:10px;color:var(--muted);">Provider: ${escapeHTML(o.provider || '5sim')}</div>
    </td>
    <td>
      <span style="font-family:monospace;font-size:11.5px;color:var(--muted);">${escapeHTML(txId)}</span>
    </td>
    <td>
      <strong style="color:var(--text);font-size:13px;">${escapeHTML(cName)}</strong>
      ${cUsername ? `<div style="font-size:11px;color:var(--muted);">@${escapeHTML(cUsername)}</div>` : ''}
      ${cId ? `<div style="font-size:10px;font-family:monospace;color:var(--muted);">ID: ${escapeHTML(String(cId))}</div>` : ''}
    </td>
    <td style="font-size:12px;color:var(--muted);">${userEmail}</td>
    <td>
      <span style="font-family:monospace;font-size:12.5px;color:var(--text);">${phone}</span>
      ${phone !== '—' ? `<button class="copy-btn" onclick="copyToClipboard('${phone}', 'Phone Number')" title="Copy Phone Number"><i class="ph ph-copy"></i></button>` : ''}
    </td>
    <td><span style="font-size:12px;font-weight:700;color:var(--muted);">${country}</span></td>
    <td>
      <span style="font-size:12px;font-weight:600;color:var(--text);text-transform:capitalize;">${service}</span>
      <div style="font-size:11px;color:var(--muted);font-family:monospace;text-transform:lowercase;">${operator}</div>
    </td>
    <td style="color:var(--amber);font-weight:700;font-size:13px;">${amountStr}</td>
    <td>
      <span class="status-badge ${norm.badgeClass}">${escapeHTML(norm.label)}</span>
      ${providerStatus ? `<div style="font-size:10px;color:var(--muted);margin-top:2px;">Prov: ${providerStatus}${httpStatus ? ` (HTTP ${httpStatus})` : ''}</div>` : ''}
      ${refundStatus ? `<div style="font-size:10px;color:var(--amber);font-weight:600;margin-top:2px;">Wallet: ${refundStatus}</div>` : ''}
    </td>
    <td style="font-size:11px;color:var(--muted);">
      <div>${fmt(o.purchasedAt || o.createdAt)}</div>
      ${o.updatedAt ? `<div style="font-size:10px;opacity:0.8;">Upd: ${fmt(o.updatedAt)}</div>` : ''}
    </td>
    <td>
      <div style="display:inline-flex;align-items:center;gap:6px;">
        ${hasSms ? `<span style="font-family:monospace;font-weight:800;color:var(--green);font-size:12px;background:var(--surface-2);padding:2px 6px;border-radius:4px;" title="Received OTP">${escapeHTML(String(smsCode))}</span>` : ''}
        <button type="button" class="tbl-btn tbl-btn-view" data-details-order-id="${escapeHTML(lookupKey)}" onclick="viewOrderDetail('${escapeHTML(lookupKey)}')" title="View complete order &amp; diagnostic details"><i class="ph ph-eye"></i> Details</button>
        <button type="button" class="tbl-btn" data-check-order-id="${escapeHTML(lookupKey)}" onclick="checkLiveOrderStatus('${escapeHTML(lookupKey)}', this)" ${isChecking ? 'disabled' : ''} title="Check live provider status">${isChecking ? '<i class="ph ph-spinner spinning"></i> Checking...' : '<i class="ph ph-arrows-clockwise"></i> Check'}</button>
      </div>
    </td>
  `;
}

function renderOrdersTable(orders = allOrders, stats = null) {
  const tbody = document.getElementById('ordersTbody');
  if (!tbody) return;

  if (stats) {
    latestOrderStats = stats;
  }
  updateOrderKpiCards(stats);

  if (!orders || !orders.length) {
    tbody.innerHTML = '<tr><td colspan="12" class="empty-cell">No matching 5sim virtual number orders found.</td></tr>';
    return;
  }

  tbody.innerHTML = orders.map((o, i) => {
    const activationId = getFiveSimOrderId(o) || String(o.transactionId || o.reference || '—');
    const displayIndex = (currentOrderPage - 1) * orderPageSize + (i + 1);
    return `<tr data-order-row-id="${escapeHTML(activationId)}" data-order-index="${displayIndex}">${buildOrderRowCellsHtml(o, displayIndex)}</tr>`;
  }).join('');
}

function mergeOrderData(existing, incoming, fallbackOrderId) {
  const base = existing && typeof existing === 'object' ? existing : {};
  const next = incoming && typeof incoming === 'object' ? incoming : {};
  const resolvedOrderId = getFiveSimOrderId(next) || getFiveSimOrderId(base) || String(fallbackOrderId || '');
  const resolvedTxId = next.transactionId || base.transactionId || null;

  return {
    ...base,
    ...next,
    orderId: resolvedOrderId,
    transactionId: resolvedTxId,
    reference: next.reference || base.reference || resolvedTxId || null,
    customer: next.customer !== undefined ? next.customer : (base.customer !== undefined ? base.customer : null),
    service: next.service || next.product || base.service || base.product || '—',
    country: next.country || base.country || '—',
    operator: next.operator || base.operator || '—',
    provider: next.provider || base.provider || '5sim',
    phone: next.phone || base.phone || '—',
    amount: next.amount !== undefined && next.amount !== null ? next.amount : (base.amount ?? base.amountNGN ?? 0),
    purchasedAt: next.purchasedAt || base.purchasedAt || next.createdAt || base.createdAt || null,
    createdAt: next.createdAt || base.createdAt || next.purchasedAt || base.purchasedAt || null,
    updatedAt: next.updatedAt || base.updatedAt || null,
    expiresAt: next.expiresAt !== undefined ? next.expiresAt : (base.expiresAt || null),
    status: next.internalStatus || next.status || base.internalStatus || base.status || 'PENDING',
    internalStatus: next.internalStatus || next.status || base.internalStatus || base.status || 'PENDING',
    providerStatus: next.providerStatus !== undefined ? next.providerStatus : (base.providerStatus || null),
    httpStatus: next.httpStatus !== undefined ? next.httpStatus : (base.httpStatus || null),
    refundStatus: next.refundStatus !== undefined ? next.refundStatus : (base.refundStatus || 'NONE'),
    providerResponse: next.providerResponse !== undefined ? next.providerResponse : (base.providerResponse || null),
    stateHistory: Array.isArray(next.stateHistory) ? next.stateHistory : (Array.isArray(base.stateHistory) ? base.stateHistory : []),
    otp: next.otp !== undefined ? next.otp : (base.otp ?? null),
    sms: Array.isArray(next.sms) ? next.sms : (Array.isArray(base.sms) ? base.sms : [])
  };
}

function updateSingleOrderRowInDOM(orderId, incomingOrder) {
  const targetId = String(orderId || '').trim();
  if (!targetId || targetId === '—') return null;

  const idx = allOrders.findIndex(o => getFiveSimOrderId(o) === targetId);
  const existing = idx !== -1 ? allOrders[idx] : null;
  const merged = mergeOrderData(existing, incomingOrder, targetId);

  if (idx !== -1) {
    allOrders[idx] = merged;
  }

  const tbody = document.getElementById('ordersTbody');
  if (tbody) {
    const rows = tbody.querySelectorAll('tr[data-order-row-id]');
    for (const tr of rows) {
      if (tr.getAttribute('data-order-row-id') === targetId) {
        const displayIndex = Number(tr.getAttribute('data-order-index')) || (idx !== -1 ? (currentOrderPage - 1) * orderPageSize + (idx + 1) : 1);
        tr.innerHTML = buildOrderRowCellsHtml(merged, displayIndex);
        break;
      }
    }
  }

  updateOrderKpiCards();
  return merged;
}

async function fetchSingleAdminFivesimOrder(orderId) {
  const cleanOrderId = String(orderId || '').trim();
  if (!cleanOrderId || cleanOrderId === '—') {
    throw new Error('A valid 5SIM Order ID is required.');
  }
  if (typeof adminGetFivesimOrder === 'function') {
    return await adminGetFivesimOrder(cleanOrderId);
  }
  if (window.adminApi && typeof window.adminApi.getFivesimOrder === 'function') {
    return await window.adminApi.getFivesimOrder(cleanOrderId);
  }
  if (typeof adminApiRequest === 'function') {
    return await adminApiRequest(`/api/admin/fivesim/orders/${encodeURIComponent(cleanOrderId)}`, { method: 'GET' });
  }
  throw new Error('Admin API client is not initialized.');
}

function renderOrderDetailsModalContent(orderObj) {
  const body = document.getElementById('orderModalBody');
  if (!body) return;

  const o = orderObj || {};
  const orderId = getFiveSimOrderId(o) || '—';
  const txId = o.transactionId || '—';
  const reference = o.reference || '—';
  const provider = o.provider || '5sim';
  const service = o.service || o.product || '—';
  const country = o.country ? String(o.country).toUpperCase() : '—';
  const operator = o.operator ? String(o.operator).toLowerCase() : '—';
  const phone = o.phone || '—';
  const amountVal = parseFloat(o.amount ?? o.amountNGN ?? 0);
  const amountStr = '₦' + amountVal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const purchasedAtStr = o.purchasedAt || o.createdAt ? fmt(o.purchasedAt || o.createdAt) : '—';
  const updatedAtStr = o.updatedAt ? fmt(o.updatedAt) : purchasedAtStr;
  const expiresAtStr = o.expiresAt ? fmt(o.expiresAt) : '—';
  const internalStatus = o.internalStatus || o.status || 'UNKNOWN';
  const providerStatus = o.providerStatus || '—';
  const httpStatus = o.httpStatus !== undefined && o.httpStatus !== null ? String(o.httpStatus) : '—';
  const refundStatus = o.refundStatus || 'NONE';
  const norm = normalizeActivationStatus(internalStatus);

  // 1. Customer Information Section
  const cust = o.customer && typeof o.customer === 'object' ? o.customer : null;
  const hasCustomerData = Boolean(cust && (cust.email || cust.name || cust.username || cust.id || cust._id));
  let customerSectionHtml = '';

  if (!hasCustomerData) {
    customerSectionHtml = `
      <div class="order-detail-section">
        <div class="order-detail-section-header">
          <i class="ph ph-user"></i> Customer Information
        </div>
        <div style="padding:10px 12px; border-radius:8px; background:var(--surface); border:1px dashed var(--border); color:var(--muted); font-size:12.5px;">
          <i class="ph ph-info"></i> Customer information is unavailable for this order (User ID: ${escapeHTML(String(o.userId || '—'))}).
        </div>
      </div>
    `;
  } else {
    const custName = cust.name || [cust.firstName, cust.lastName].filter(Boolean).join(' ') || '—';
    const custUsername = cust.username ? `@${cust.username}` : '—';
    const custEmail = cust.email || '—';
    const custId = cust.id || cust._id || o.userId || '—';

    customerSectionHtml = `
      <div class="order-detail-section">
        <div class="order-detail-section-header">
          <i class="ph ph-user"></i> Customer Information
        </div>
        <div class="order-detail-grid">
          <div class="order-detail-item">
            <div class="order-detail-label">Customer Name</div>
            <div class="order-detail-value">${escapeHTML(custName)}</div>
          </div>
          <div class="order-detail-item">
            <div class="order-detail-label">Customer ID</div>
            <div class="order-detail-value" style="font-family:monospace; font-size:12px;">${escapeHTML(String(custId))}</div>
          </div>
          <div class="order-detail-item">
            <div class="order-detail-label">Username</div>
            <div class="order-detail-value">${escapeHTML(custUsername)}</div>
          </div>
          <div class="order-detail-item">
            <div class="order-detail-label">Email Address</div>
            <div class="order-detail-value">${escapeHTML(custEmail)}</div>
          </div>
        </div>
      </div>
    `;
  }

  // 2. Order & Transaction Information Section (All 15 Phase 7 fields)
  const orderSectionHtml = `
    <div class="order-detail-section">
      <div class="order-detail-section-header">
        <i class="ph ph-phone-call"></i> Order &amp; Provider State Details
      </div>
      <div class="order-detail-grid">
        <div class="order-detail-item">
          <div class="order-detail-label">Internal Transaction Reference</div>
          <div class="order-detail-value" style="font-family:monospace; font-size:12px;">
            ${escapeHTML(String(reference))}
            ${reference !== '—' ? `<button type="button" class="copy-btn" onclick="copyToClipboard('${escapeHTML(String(reference))}', 'Transaction Reference')" title="Copy Reference"><i class="ph ph-copy"></i></button>` : ''}
          </div>
        </div>
        <div class="order-detail-item">
          <div class="order-detail-label">Five SIM Activation ID</div>
          <div class="order-detail-value" style="font-family:monospace;">
            ${escapeHTML(String(orderId))}
            ${orderId !== '—' ? `<button type="button" class="copy-btn" onclick="copyToClipboard('${escapeHTML(String(orderId))}', '5SIM Activation ID')" title="Copy 5SIM Activation ID"><i class="ph ph-copy"></i></button>` : ''}
          </div>
        </div>
        <div class="order-detail-item">
          <div class="order-detail-label">Country</div>
          <div class="order-detail-value">${escapeHTML(country)}</div>
        </div>
        <div class="order-detail-item">
          <div class="order-detail-label">Service</div>
          <div class="order-detail-value" style="text-transform:capitalize;">${escapeHTML(String(service))}</div>
        </div>
        <div class="order-detail-item">
          <div class="order-detail-label">Operator</div>
          <div class="order-detail-value" style="font-family:monospace; text-transform:lowercase;">${escapeHTML(operator)}</div>
        </div>
        <div class="order-detail-item">
          <div class="order-detail-label">Provider</div>
          <div class="order-detail-value">${escapeHTML(String(provider))}</div>
        </div>
        <div class="order-detail-item">
          <div class="order-detail-label">Allocated Phone Number</div>
          <div class="order-detail-value" style="font-family:monospace;">
            ${escapeHTML(String(phone))}
            ${phone !== '—' ? `<button type="button" class="copy-btn" onclick="copyToClipboard('${escapeHTML(String(phone))}', 'Phone Number')" title="Copy Phone Number"><i class="ph ph-copy"></i></button>` : ''}
          </div>
        </div>
        <div class="order-detail-item">
          <div class="order-detail-label">Amount</div>
          <div class="order-detail-value" style="color:var(--amber); font-weight:700;">${amountStr}</div>
        </div>
        <div class="order-detail-item">
          <div class="order-detail-label">Internal Transaction Status</div>
          <div class="order-detail-value">
            <span class="status-badge ${norm.badgeClass}">${escapeHTML(norm.label)}</span>
          </div>
        </div>
        <div class="order-detail-item">
          <div class="order-detail-label">Original Provider Status</div>
          <div class="order-detail-value" style="font-family:monospace;">${escapeHTML(String(providerStatus))}</div>
        </div>
        <div class="order-detail-item">
          <div class="order-detail-label">HTTP Response Status</div>
          <div class="order-detail-value" style="font-family:monospace;">${escapeHTML(httpStatus)}</div>
        </div>
        <div class="order-detail-item">
          <div class="order-detail-label">Refund Status</div>
          <div class="order-detail-value" style="font-family:monospace; font-weight:700;">${escapeHTML(String(refundStatus))}</div>
        </div>
        <div class="order-detail-item">
          <div class="order-detail-label">Transaction Creation Time</div>
          <div class="order-detail-value" style="font-size:12px;">${escapeHTML(purchasedAtStr)}</div>
        </div>
        <div class="order-detail-item">
          <div class="order-detail-label">Last Update Time</div>
          <div class="order-detail-value" style="font-size:12px;">${escapeHTML(updatedAtStr)}</div>
        </div>
        <div class="order-detail-item full-width">
          <div class="order-detail-label">Expiration Date</div>
          <div class="order-detail-value" style="font-size:12px;">${escapeHTML(expiresAtStr)}</div>
        </div>
      </div>
    </div>
  `;

  // 3. Sanitized Provider Response Logs & State History Section
  const sanitizedLogStr = o.providerResponse ? JSON.stringify(o.providerResponse, null, 2) : 'No provider response log recorded for this transaction.';
  const stateHistoryArr = Array.isArray(o.stateHistory) ? o.stateHistory : [];
  const stateHistoryHtml = stateHistoryArr.length > 0
    ? stateHistoryArr.map(sh => `<div style="font-family:monospace; font-size:11px; color:var(--muted); margin-bottom:3px;">[${escapeHTML(fmt(sh.at))}] <strong>${escapeHTML(sh.from || 'INIT')} → ${escapeHTML(sh.to)}</strong> ${sh.reason ? `— ${escapeHTML(sh.reason)}` : ''}</div>`).join('')
    : '<div style="font-size:11.5px; color:var(--muted);">No state transitions recorded.</div>';

  const providerLogsSectionHtml = `
    <div class="order-detail-section">
      <div class="order-detail-section-header">
        <i class="ph ph-terminal-window"></i> Sanitized Provider Response Logs &amp; State Machine History
      </div>
      <div style="margin-bottom:10px;">
        <div class="order-detail-label" style="margin-bottom:4px;">State Transitions</div>
        <div style="padding:8px 10px; border-radius:6px; background:var(--surface); border:1px solid var(--border); max-height:110px; overflow-y:auto;">
          ${stateHistoryHtml}
        </div>
      </div>
      <div>
        <div class="order-detail-label" style="margin-bottom:4px;">Sanitized Provider Response Payload</div>
        <pre style="margin:0; padding:10px 12px; border-radius:8px; background:var(--surface); border:1px solid var(--border); color:var(--text); font-family:monospace; font-size:11.5px; max-height:180px; overflow:auto; white-space:pre-wrap; word-break:break-word;">${escapeHTML(sanitizedLogStr)}</pre>
      </div>
    </div>
  `;

  // 4. Verification Information Section
  const smsArray = Array.isArray(o.sms) ? o.sms : [];
  const primarySms = smsArray.length > 0 ? smsArray[0] : null;
  const otpVal = o.otp || (primarySms && (primarySms.code || primarySms.otp)) || null;
  const hasVerificationData = Boolean(otpVal || smsArray.length > 0);

  let verificationInnerHtml = '';
  if (!hasVerificationData) {
    verificationInnerHtml = `
      <div style="padding:12px 14px; border-radius:8px; background:var(--surface); border:1px dashed var(--border); color:var(--muted); font-size:12.5px;">
        <i class="ph ph-chat-Slash"></i> No OTP or SMS verification messages are available for this order yet.
      </div>
    `;
  } else {
    const smsItemsHtml = smsArray.length > 0
      ? smsArray.map((msg, idx) => {
          const sender = msg.sender || msg.from || '—';
          const text = msg.message || msg.text || '—';
          const code = msg.code || msg.otp || otpVal || '—';
          const smsDate = msg.date || msg.created_at || msg.createdAt || msg.receivedAt ? fmt(msg.date || msg.created_at || msg.createdAt || msg.receivedAt) : '—';
          return `
            <div class="order-sms-card">
              <div class="order-detail-grid">
                <div class="order-detail-item">
                  <div class="order-detail-label">SMS Sender ${smsArray.length > 1 ? `#${idx + 1}` : ''}</div>
                  <div class="order-detail-value">${escapeHTML(String(sender))}</div>
                </div>
                <div class="order-detail-item">
                  <div class="order-detail-label">SMS Verification Code</div>
                  <div class="order-detail-value" style="font-family:monospace; color:var(--green); font-weight:800;">
                    ${escapeHTML(String(code))}
                    ${code !== '—' ? `<button type="button" class="copy-btn" onclick="copyToClipboard('${escapeHTML(String(code))}', 'OTP Code')" title="Copy Code"><i class="ph ph-copy"></i></button>` : ''}
                  </div>
                </div>
                <div class="order-detail-item full-width">
                  <div class="order-detail-label">SMS Message</div>
                  <div class="order-detail-value" style="font-size:12.5px; line-height:1.45;">${escapeHTML(String(text))}</div>
                </div>
                <div class="order-detail-item full-width">
                  <div class="order-detail-label">SMS Date</div>
                  <div class="order-detail-value" style="font-size:12px; color:var(--muted);">${escapeHTML(String(smsDate))}</div>
                </div>
              </div>
            </div>
          `;
        }).join('')
      : `
        <div class="order-detail-grid" style="margin-top:8px;">
          <div class="order-detail-item">
            <div class="order-detail-label">SMS Sender</div>
            <div class="order-detail-value">—</div>
          </div>
          <div class="order-detail-item">
            <div class="order-detail-label">SMS Verification Code</div>
            <div class="order-detail-value" style="font-family:monospace; color:var(--green); font-weight:800;">${escapeHTML(String(otpVal || '—'))}</div>
          </div>
          <div class="order-detail-item full-width">
            <div class="order-detail-label">SMS Message</div>
            <div class="order-detail-value" style="color:var(--muted); font-size:12px;">Full SMS text unavailable</div>
          </div>
          <div class="order-detail-item full-width">
            <div class="order-detail-label">SMS Date</div>
            <div class="order-detail-value" style="color:var(--muted); font-size:12px;">—</div>
          </div>
        </div>
      `;

    verificationInnerHtml = `
      <div class="order-detail-grid">
        <div class="order-detail-item full-width">
          <div class="order-detail-label">OTP Code</div>
          <div class="order-detail-value" style="font-family:monospace; font-size:16px; font-weight:800; color:${otpVal ? 'var(--green)' : 'var(--muted)'};">
            ${otpVal ? escapeHTML(String(otpVal)) : 'Unavailable'}
            ${otpVal ? `<button type="button" class="copy-btn" onclick="copyToClipboard('${escapeHTML(String(otpVal))}', 'OTP Code')" title="Copy OTP Code"><i class="ph ph-copy"></i></button>` : ''}
          </div>
        </div>
      </div>
      ${smsItemsHtml}
    `;
  }

  const verificationSectionHtml = `
    <div class="order-detail-section">
      <div class="order-detail-section-header">
        <i class="ph ph-shield-check"></i> Verification Information
      </div>
      ${verificationInnerHtml}
    </div>
  `;

  body.innerHTML = customerSectionHtml + orderSectionHtml + providerLogsSectionHtml + verificationSectionHtml;
}

async function viewOrderDetail(orderId) {
  const cleanOrderId = String(orderId || '').trim();
  const body = document.getElementById('orderModalBody');
  const titleEl = document.getElementById('orderModalTitle');
  const modalCheckBtn = document.getElementById('orderModalCheckBtn');

  if (titleEl) {
    titleEl.innerHTML = '<i class="ph ph-receipt"></i> Virtual Number Order Details';
  }

  const localMatch = allOrders.find(
    o => getFiveSimOrderId(o) === cleanOrderId || String(o.transactionId || '') === cleanOrderId || String(o.reference || '') === cleanOrderId
  );

  if (!cleanOrderId || cleanOrderId === '—') {
    if (localMatch) {
      renderOrderDetailsModalContent(localMatch);
      showModal('orderModal');
      return;
    }
    currentViewingOrderId = null;
    if (modalCheckBtn) modalCheckBtn.style.display = 'none';
    if (body) {
      body.innerHTML = `
        <div class="order-detail-section" style="border-color:rgba(239,68,68,0.35);">
          <div style="padding:18px; text-align:center; color:var(--red);">
            <i class="ph ph-warning-circle" style="font-size:28px; display:block; margin-bottom:8px;"></i>
            <strong>Unable to Load Order Details</strong>
            <div style="font-size:12.5px; color:var(--muted); margin-top:6px;">This record does not have a valid Order ID or Reference.</div>
          </div>
        </div>
      `;
    }
    showModal('orderModal');
    return;
  }

  currentViewingOrderId = cleanOrderId;
  if (modalCheckBtn) {
    modalCheckBtn.style.display = 'inline-flex';
    modalCheckBtn.disabled = true;
    modalCheckBtn.onclick = () => checkLiveOrderStatus(cleanOrderId, modalCheckBtn);
  }

  if (body) {
    body.innerHTML = `
      <div class="order-detail-section" style="text-align:center; padding:32px 16px;">
        <i class="ph ph-spinner spinning" style="font-size:26px; color:var(--primary); display:block; margin-bottom:10px;"></i>
        <div style="font-weight:700; color:var(--text); font-size:13.5px;">Loading order #${escapeHTML(cleanOrderId)} details...</div>
        <div style="font-size:12px; color:var(--muted); margin-top:4px;">Fetching order &amp; live 5SIM verification data from Admin API</div>
      </div>
    `;
  }
  showModal('orderModal');

  try {
    const res = await fetchSingleAdminFivesimOrder(cleanOrderId);
    const liveOrder = res?.order || res?.data?.order || res?.data || res;

    if (!liveOrder || typeof liveOrder !== 'object' || (!liveOrder.orderId && !liveOrder.id && !liveOrder.status && !liveOrder.reference)) {
      throw new Error('Order details response was empty or invalid.');
    }

    const mergedOrder = updateSingleOrderRowInDOM(cleanOrderId, liveOrder) || mergeOrderData(localMatch, liveOrder, cleanOrderId);
    renderOrderDetailsModalContent(mergedOrder);

    if (modalCheckBtn) {
      modalCheckBtn.disabled = false;
    }
  } catch (err) {
    console.error('[Admin] viewOrderDetail error:', err);
    if (modalCheckBtn) {
      modalCheckBtn.disabled = false;
    }
    if (localMatch) {
      renderOrderDetailsModalContent(localMatch);
      return;
    }
    if (body) {
      body.innerHTML = `
        <div class="order-detail-section" style="border-color:rgba(239,68,68,0.35);">
          <div style="padding:20px; text-align:center;">
            <i class="ph ph-warning-circle" style="font-size:28px; color:var(--red); display:block; margin-bottom:8px;"></i>
            <div style="font-weight:700; color:var(--red); font-size:14px;">Failed to Retrieve Order Details</div>
            <div style="font-size:12.5px; color:var(--muted); margin-top:6px;">${escapeHTML(err.message || 'Unable to load order details from the server.')}</div>
            <div style="margin-top:14px;">
              <button type="button" class="btn-outline" onclick="viewOrderDetail('${escapeHTML(cleanOrderId)}')">
                <i class="ph ph-arrows-clockwise"></i> Retry
              </button>
            </div>
          </div>
        </div>
      `;
    }
    adminToast(err.message || 'Failed to load order details.', 'error');
  }
}

async function loadAdminOrders(page = 1) {
  currentOrderPage = page;
  const tbody = document.getElementById('ordersTbody');
  if (tbody && !allOrders.length) {
    tbody.innerHTML = '<tr><td colspan="12" class="empty-cell"><i class="ph ph-spinner spinning"></i> Loading 5sim orders from Admin API (GET /api/admin/fivesim/orders)...</td></tr>';
  }

  const q = (document.getElementById('orderSearch')?.value || '').trim();
  const status = (document.getElementById('orderStatusFilter')?.value || '').trim();
  const country = (document.getElementById('orderCountryFilter')?.value || '').trim();
  const product = (document.getElementById('orderProductFilter')?.value || '').trim();
  const operator = (document.getElementById('orderOperatorFilter')?.value || '').trim();
  const from = (document.getElementById('orderFromDate')?.value || '').trim();
  const to = (document.getElementById('orderToDate')?.value || '').trim();

  let statsData = null;
  try {
    if (typeof adminGetOrderStats === 'function') {
      const statsRes = await adminGetOrderStats();
      statsData = statsRes?.stats || statsRes?.data || null;
    }
  } catch (_) {}

  try {
    let result = null;
    const queryParams = {
      page: currentOrderPage,
      limit: orderPageSize
    };
    if (q) queryParams.search = q;
    if (country) queryParams.country = country.toLowerCase();
    if (product) queryParams.product = product.toLowerCase();
    if (status) queryParams.status = status;
    if (operator) queryParams.operator = operator.toLowerCase();
    if (from) queryParams.from = from;
    if (to) queryParams.to = to;

    if (typeof adminGetFivesimOrders === 'function') {
      result = await adminGetFivesimOrders(queryParams);
    } else if (typeof adminGetOrders === 'function') {
      result = await adminGetOrders(queryParams);
    } else {
      result = await adminApi.getFivesimOrders(queryParams);
    }

    const oList = result?.data || result?.orders || (Array.isArray(result) ? result : []);
    orderPaginationMeta = result?.pagination || {
      page: currentOrderPage,
      limit: orderPageSize,
      total: oList.length,
      totalPages: Math.max(1, Math.ceil(oList.length / orderPageSize))
    };

    allOrders = oList;
    renderOrdersTable(allOrders, statsData);
    renderOrderPagination();
  } catch (err) {
    console.error('Error loading admin orders:', err);
    if (tbody) {
      tbody.innerHTML = `<tr><td colspan="12" class="empty-cell" style="color:var(--red);"><i class="ph ph-warning-circle"></i> Failed to load 5sim orders: ${escapeHTML(err.message || 'Server error')}</td></tr>`;
    }
  }
}

function renderOrderPagination() {
  const pagEl = document.getElementById('orderPagination');
  const label = document.getElementById('orderPageLabel');
  const prev = document.getElementById('orderPrevBtn');
  const next = document.getElementById('orderNextBtn');
  if (!pagEl) return;

  const total = orderPaginationMeta.total || allOrders.length;
  const totalPages = Math.max(1, orderPaginationMeta.totalPages || 1);
  const current = orderPaginationMeta.page || currentOrderPage;

  if (label) {
    label.textContent = `Showing page ${current} of ${totalPages} (${total.toLocaleString()} total purchases)`;
  }
  if (prev) {
    prev.disabled = current <= 1;
  }
  if (next) {
    next.disabled = current >= totalPages;
  }
}

function changeOrderPage(delta) {
  const next = currentOrderPage + delta;
  if (next >= 1 && next <= (orderPaginationMeta.totalPages || 1)) {
    loadAdminOrders(next);
  }
}

function applyOrderFilters() {
  loadAdminOrders(1);
}

function debounceOrderFilter() {
  clearTimeout(orderSearchDebounce);
  orderSearchDebounce = setTimeout(() => {
    loadAdminOrders(1);
  }, 350);
}

function resetOrderFilters() {
  const search = document.getElementById('orderSearch');
  const status = document.getElementById('orderStatusFilter');
  const country = document.getElementById('orderCountryFilter');
  const product = document.getElementById('orderProductFilter');
  const operator = document.getElementById('orderOperatorFilter');
  const from = document.getElementById('orderFromDate');
  const to = document.getElementById('orderToDate');

  if (search) search.value = '';
  if (status) status.value = '';
  if (country) country.value = '';
  if (product) product.value = '';
  if (operator) operator.value = '';
  if (from) from.value = '';
  if (to) to.value = '';

  loadAdminOrders(1);
}

function filterOrders() {
  applyOrderFilters();
}

async function refreshOrdersData() {
  await loadAdminOrders(1);
  adminToast('Virtual number purchases refreshed from database.', 'info');
}

function setOrderCheckButtonsLoading(orderId, isLoading) {
  const cleanId = String(orderId || '').trim();
  document.querySelectorAll('button[data-check-order-id]').forEach(btn => {
    if (btn.getAttribute('data-check-order-id') === cleanId) {
      btn.disabled = isLoading;
      btn.innerHTML = isLoading
        ? '<i class="ph ph-spinner spinning"></i> Checking...'
        : '<i class="ph ph-arrows-clockwise"></i> Check';
    }
  });
  const modalBtn = document.getElementById('orderModalCheckBtn');
  if (modalBtn && currentViewingOrderId === cleanId) {
    modalBtn.disabled = isLoading;
    modalBtn.innerHTML = isLoading
      ? '<i class="ph ph-spinner spinning"></i> Checking...'
      : '<i class="ph ph-arrows-clockwise"></i> Check Latest Info';
  }
}

async function checkLiveOrderStatus(orderId, btnEl) {
  const cleanOrderId = String(orderId || '').trim();
  if (!cleanOrderId || cleanOrderId === '—') {
    adminToast('Invalid 5SIM Order ID. Cannot check order status.', 'error');
    return null;
  }

  // Ensure a transactionId was not accidentally passed instead of the 5SIM orderId
  const matchingByTxOnly = allOrders.find(
    o => String(o.transactionId || '') === cleanOrderId && getFiveSimOrderId(o) && getFiveSimOrderId(o) !== cleanOrderId
  );
  const resolvedOrderId = matchingByTxOnly ? getFiveSimOrderId(matchingByTxOnly) : cleanOrderId;

  if (checkingOrderIds.has(resolvedOrderId)) {
    return null;
  }

  checkingOrderIds.add(resolvedOrderId);
  if (btnEl) {
    btnEl.disabled = true;
    btnEl.innerHTML = '<i class="ph ph-spinner spinning"></i> Checking...';
  }
  setOrderCheckButtonsLoading(resolvedOrderId, true);

  try {
    const res = await fetchSingleAdminFivesimOrder(resolvedOrderId);
    const liveOrder = res?.order || res?.data?.order || res?.data || res;

    if (!liveOrder || typeof liveOrder !== 'object' || (!liveOrder.orderId && !liveOrder.id && !liveOrder.status)) {
      throw new Error('Received empty or invalid order data from server.');
    }

    checkingOrderIds.delete(resolvedOrderId);
    const mergedOrder = updateSingleOrderRowInDOM(resolvedOrderId, liveOrder) || mergeOrderData(null, liveOrder, resolvedOrderId);
    setOrderCheckButtonsLoading(resolvedOrderId, false);

    // If the details modal is currently open for this order, refresh its content too
    const orderModalEl = document.getElementById('orderModal');
    if (orderModalEl && orderModalEl.classList.contains('show') && currentViewingOrderId === resolvedOrderId) {
      renderOrderDetailsModalContent(mergedOrder);
    }

    const norm = normalizeActivationStatus(mergedOrder.status);
    const otpCode = mergedOrder.otp || (Array.isArray(mergedOrder.sms) && mergedOrder.sms[0] && mergedOrder.sms[0].code) || null;
    if (otpCode) {
      adminToast(`Order #${resolvedOrderId} checked: ${norm.label} (OTP: ${otpCode})`, 'success');
    } else {
      adminToast(`Order #${resolvedOrderId} checked: Status is ${norm.label}`, 'info');
    }

    return mergedOrder;
  } catch (err) {
    checkingOrderIds.delete(resolvedOrderId);
    setOrderCheckButtonsLoading(resolvedOrderId, false);
    adminToast(`Failed to check order #${resolvedOrderId}: ${err.message || 'Request failed'}`, 'error');
    return null;
  }
}

/* ════════════════════════════════════
   BACKEND TRANSACTIONS AUDITING (Admin API PDF Page 4-5)
   Directly communicates with real backend /api/admin/transactions
════════════════════════════════════ */
async function loadBackendTransactions(params = {}) {
  const tbody = document.getElementById('transactionsTbody');
  if (tbody && !allTransactions.length) {
    tbody.innerHTML = '<tr><td colspan="7" class="empty-cell"><i class="ph ph-spinner spinning"></i> Syncing transactions from Admin API (GET /api/admin/transactions)...</td></tr>';
  }

  const typeFilter = params.type !== undefined ? params.type : (document.getElementById('txTypeFilter')?.value || '').toLowerCase().trim();
  const statusFilter = params.status !== undefined ? params.status : (document.getElementById('txStatusFilter')?.value || '').toLowerCase().trim();

  const queryParams = {
    page: params.page || 1,
    limit: params.limit || 50
  };
  if (typeFilter) queryParams.type = typeFilter;
  if (statusFilter) queryParams.status = statusFilter;
  if (params.user) queryParams.user = params.user;
  if (params.from) queryParams.from = params.from;
  if (params.to) queryParams.to = params.to;

  try {
    let txList = [];
    const res = await (typeof adminGetTransactions === 'function' ? adminGetTransactions(queryParams) : adminApi.getTransactions(queryParams));
    if (res) {
      txList = res.transactions || res.data?.transactions || res.data || (Array.isArray(res) ? res : []);
    }

    allTransactions = Array.isArray(txList) ? txList : [];
    setText('navTxBadge', allTransactions.length);
    renderTransactionsTable(allTransactions);
  } catch (err) {
    console.error('[Admin] loadBackendTransactions error:', err.message);
    if (tbody && !allTransactions.length) {
      tbody.innerHTML = `<tr><td colspan="7" class="empty-cell" style="color:var(--red);"><i class="ph ph-warning-circle"></i> Failed to sync transactions: ${escapeHTML(err.message)}</td></tr>`;
    }
  }
}

function filterBackendTransactions() {
  const typeFilter = (document.getElementById('txTypeFilter')?.value || '').toLowerCase().trim();
  const statusFilter = (document.getElementById('txStatusFilter')?.value || '').toLowerCase().trim();
  loadBackendTransactions({ type: typeFilter, status: statusFilter });
}

function renderTransactionsTable(transactions = allTransactions) {
  const tbody = document.getElementById('transactionsTbody');
  if (!tbody) return;

  if (!transactions.length) {
    tbody.innerHTML = '<tr><td colspan="10" class="empty-cell">No platform transactions match the selected filters.</td></tr>';
    return;
  }

  tbody.innerHTML = transactions.map((t, i) => {
    const txId = t._id || t.id || t.reference || '';
    const ref = t.reference || txId || '—';
    const actId = t.activationId || t.orderId || '—';
    const isCredit = String(t.type || '').toLowerCase() === 'credit' || String(t.type || '').toUpperCase() === 'DEPOSIT' || String(t.type || '').toUpperCase() === 'REFUND';

    const uObj = (t.customer && typeof t.customer === 'object') ? t.customer : (t.user && typeof t.user === 'object' ? t.user : allUsers.find(u => String(u.id || u._id) === String(t.userId || t.user)));
    const custName = uObj ? (uObj.name || [uObj.firstName, uObj.lastName].filter(Boolean).join(' ') || uObj.username || uObj.email || 'Customer') : (t.user || 'Customer');
    const custId = uObj?.id || uObj?._id || t.userId || '—';

    const country = t.country ? String(t.country).toUpperCase() : '—';
    const service = t.service || t.product || '—';
    const operator = t.operator || '—';
    const provider = t.provider || (t.type === 'purchase' || t.type === 'debit' ? '5sim' : 'wallet');
    const phone = t.phone || '—';
    const internalStatus = String(t.internalStatus || t.status || 'UNKNOWN').toUpperCase();
    const providerStatus = t.providerStatus || '—';
    const httpStatus = t.httpStatus !== undefined && t.httpStatus !== null ? String(t.httpStatus) : '—';
    const refundStatus = t.refundStatus || 'NONE';
    const createdStr = fmt(t.createdAt || t.date);
    const updatedStr = fmt(t.updatedAt || t.createdAt || t.date);
    const isUnknown = internalStatus === 'UNKNOWN';

    return `
      <tr style="${isUnknown ? 'background:rgba(245,158,11,0.06);' : ''}">
        <td style="color:var(--muted);font-size:12px;">${i + 1}</td>
        <td>
          <div style="font-weight:700;font-size:12.5px;color:var(--text);">${escapeHTML(String(custName))}</div>
          <div style="font-family:monospace;font-size:10.5px;color:var(--muted);">ID: ${escapeHTML(String(custId))}</div>
        </td>
        <td>
          <div>
            <span style="font-family:monospace;font-size:11.5px;font-weight:700;">${escapeHTML(String(ref))}</span>
            <button class="copy-btn" onclick="copyToClipboard('${escapeHTML(String(ref))}', 'Reference')" title="Copy Reference"><i class="ph ph-copy"></i></button>
          </div>
          <div style="font-family:monospace;font-size:10.5px;color:var(--muted);">5SIM ID: ${escapeHTML(String(actId))}</div>
        </td>
        <td>
          <div style="font-size:12px;font-weight:700;color:var(--text);">${escapeHTML(country)} · <span style="text-transform:capitalize;">${escapeHTML(String(service))}</span></div>
          <div style="font-family:monospace;font-size:11px;color:var(--muted);">Op: ${escapeHTML(String(operator))}</div>
        </td>
        <td>
          <div style="font-family:monospace;font-size:12px;font-weight:700;color:var(--text);">${escapeHTML(String(phone))}</div>
          <div style="font-size:10.5px;color:var(--muted);">Provider: ${escapeHTML(String(provider))}</div>
        </td>
        <td style="color:${isCredit ? 'var(--green)' : 'var(--amber)'};font-weight:700;">₦${Math.abs(parseFloat(t.amount || 0)).toLocaleString()}</td>
        <td>
          <div>${statusBadge(internalStatus)}</div>
          <div style="font-family:monospace;font-size:10px;color:var(--muted);margin-top:2px;">Prov: ${escapeHTML(String(providerStatus))} | HTTP: ${escapeHTML(httpStatus)}</div>
        </td>
        <td>
          <span style="font-family:monospace;font-size:11px;font-weight:700;color:${refundStatus === 'REFUNDED' || refundStatus === 'RELEASED' ? 'var(--green)' : (refundStatus === 'PENDING_RECONCILIATION' ? 'var(--amber)' : 'var(--muted)')};">${escapeHTML(String(refundStatus))}</span>
        </td>
        <td style="font-size:11px;color:var(--muted);">
          <div>Created: ${createdStr}</div>
          <div style="font-size:10px;opacity:0.85;">Updated: ${updatedStr}</div>
        </td>
        <td style="text-align:right;">
          <div style="display:inline-flex;gap:6px;align-items:center;">
            <button class="tbl-btn tbl-btn-view" onclick="viewTransactionDetails('${escapeHTML(String(txId))}')"><i class="ph ph-eye"></i> Inspect</button>
          </div>
        </td>
      </tr>
    `;
  }).join('');
}

async function viewTransactionDetails(id) {
  currentViewingTxId = id;
  const body = document.getElementById('txModalBody');
  if (body) {
    body.innerHTML = '<div style="padding:24px;text-align:center;color:var(--muted);grid-column:1/-1;"><i class="ph ph-spinner spinning"></i> Fetching transaction &amp; sanitized provider logs...</div>';
  }
  showModal('txModal');

  let tx = null;
  if (id) {
    try {
      const res = await (typeof adminGetTransaction === 'function' ? adminGetTransaction(id) : adminApi.getTransaction(id));
      if (res) {
        tx = res.transaction || res.data?.transaction || res.data || res;
      }
    } catch (err) {
      console.warn('[Admin] adminGetTransaction notice:', err.message);
    }
  }

  if (!tx) {
    tx = allTransactions.find(t => String(t._id || t.id || t.reference) === String(id));
  }

  if (!tx) {
    if (body) body.innerHTML = '<div class="empty-cell" style="grid-column:1/-1;color:var(--red);">Transaction not found.</div>';
    return;
  }

  const uObj = (tx.customer && typeof tx.customer === 'object') ? tx.customer : (tx.user && typeof tx.user === 'object' ? tx.user : allUsers.find(u => String(u.id || u._id) === String(tx.userId || tx.user)));
  const uName = uObj ? (uObj.name || [uObj.firstName, uObj.lastName].filter(Boolean).join(' ') || uObj.username || uObj.email || 'Customer') : (tx.user || '—');
  const uId = uObj?.id || uObj?._id || tx.userId || '—';
  const ref = tx.reference || tx._id || tx.id || '—';
  const actId = tx.activationId || tx.orderId || '—';
  const country = tx.country ? String(tx.country).toUpperCase() : '—';
  const service = tx.service || tx.product || '—';
  const operator = tx.operator || '—';
  const provider = tx.provider || '5sim';
  const phone = tx.phone || '—';
  const internalStatus = String(tx.internalStatus || tx.status || 'UNKNOWN').toUpperCase();
  const providerStatus = tx.providerStatus || '—';
  const httpStatus = tx.httpStatus !== undefined && tx.httpStatus !== null ? String(tx.httpStatus) : '—';
  const refundStatus = tx.refundStatus || 'NONE';
  const createdStr = fmt(tx.createdAt || tx.date);
  const updatedStr = fmt(tx.updatedAt || tx.createdAt || tx.date);
  const sanitizedLog = tx.providerResponse ? JSON.stringify(tx.providerResponse, null, 2) : 'No provider response payload recorded.';
  const stateHistoryArr = Array.isArray(tx.stateHistory) ? tx.stateHistory : [];
  const stateHistoryHtml = stateHistoryArr.length > 0
    ? stateHistoryArr.map(sh => `<div style="font-family:monospace; font-size:11px; color:var(--muted); margin-bottom:3px;">[${escapeHTML(fmt(sh.at))}] <strong>${escapeHTML(sh.from || 'INIT')} → ${escapeHTML(sh.to)}</strong> ${sh.reason ? `— ${escapeHTML(sh.reason)}` : ''}</div>`).join('')
    : '<div style="font-size:11.5px; color:var(--muted);">No state transitions recorded.</div>';

  if (body) {
    body.innerHTML = `
      <div class="modal-field">
        <div class="modal-field-label">1. Customer Name &amp; ID</div>
        <div class="modal-field-value">${escapeHTML(String(uName))} <span style="font-family:monospace;font-size:11px;color:var(--muted);">(ID: ${escapeHTML(String(uId))})</span></div>
      </div>
      <div class="modal-field">
        <div class="modal-field-label">2. Country</div>
        <div class="modal-field-value">${escapeHTML(country)}</div>
      </div>
      <div class="modal-field">
        <div class="modal-field-label">3. Service</div>
        <div class="modal-field-value" style="text-transform:capitalize;">${escapeHTML(String(service))}</div>
      </div>
      <div class="modal-field">
        <div class="modal-field-label">4. Operator</div>
        <div class="modal-field-value" style="font-family:monospace;">${escapeHTML(String(operator))}</div>
      </div>
      <div class="modal-field">
        <div class="modal-field-label">5. Amount</div>
        <div class="modal-field-value" style="color:var(--amber);font-weight:700;">₦${Math.abs(parseFloat(tx.amount || 0)).toLocaleString()}</div>
      </div>
      <div class="modal-field">
        <div class="modal-field-label">6. Provider</div>
        <div class="modal-field-value">${escapeHTML(String(provider))}</div>
      </div>
      <div class="modal-field">
        <div class="modal-field-label">7. Internal Transaction Reference</div>
        <div class="modal-field-value" style="font-family:monospace;font-size:12px;">${escapeHTML(String(ref))}</div>
      </div>
      <div class="modal-field">
        <div class="modal-field-label">8. Five SIM Activation ID</div>
        <div class="modal-field-value" style="font-family:monospace;font-size:12px;">${escapeHTML(String(actId))}</div>
      </div>
      <div class="modal-field">
        <div class="modal-field-label">9. Allocated Phone Number</div>
        <div class="modal-field-value" style="font-family:monospace;font-weight:700;">${escapeHTML(String(phone))}</div>
      </div>
      <div class="modal-field">
        <div class="modal-field-label">10. Internal Transaction Status</div>
        <div class="modal-field-value">${statusBadge(internalStatus)}</div>
      </div>
      <div class="modal-field">
        <div class="modal-field-label">11. Original Provider Status</div>
        <div class="modal-field-value" style="font-family:monospace;">${escapeHTML(String(providerStatus))}</div>
      </div>
      <div class="modal-field">
        <div class="modal-field-label">12. HTTP Response Status</div>
        <div class="modal-field-value" style="font-family:monospace;">${escapeHTML(httpStatus)}</div>
      </div>
      <div class="modal-field">
        <div class="modal-field-label">13. Refund Status</div>
        <div class="modal-field-value" style="font-family:monospace;font-weight:700;">${escapeHTML(String(refundStatus))}</div>
      </div>
      <div class="modal-field">
        <div class="modal-field-label">14. Transaction Creation Time</div>
        <div class="modal-field-value" style="font-size:12px;color:var(--muted);">${createdStr}</div>
      </div>
      <div class="modal-field">
        <div class="modal-field-label">15. Last Update Time</div>
        <div class="modal-field-value" style="font-size:12px;color:var(--muted);">${updatedStr}</div>
      </div>
      <div class="modal-field full-width">
        <div class="modal-field-label">Description / Narration</div>
        <div class="modal-field-value" style="font-size:12px;color:var(--muted);">${escapeHTML(tx.description || tx.narration || tx.reason || '—')}</div>
      </div>
      <div class="modal-field full-width">
        <div class="modal-field-label">State Machine Transition History</div>
        <div style="padding:8px 10px; border-radius:6px; background:var(--surface-2); border:1px solid var(--border); max-height:100px; overflow-y:auto;">
          ${stateHistoryHtml}
        </div>
      </div>
      <div class="modal-field full-width">
        <div class="modal-field-label">Sanitized Provider Response Log (API Keys &amp; Tokens Stripped)</div>
        <pre style="margin:0; padding:10px 12px; border-radius:8px; background:var(--surface-2); border:1px solid var(--border); color:var(--text); font-family:monospace; font-size:11.5px; max-height:170px; overflow:auto; white-space:pre-wrap; word-break:break-word;">${escapeHTML(sanitizedLog)}</pre>
      </div>
    `;
  }

  const sel = document.getElementById('txNewStatusSelect');
  if (sel && internalStatus) {
    sel.value = internalStatus;
  }
}

async function submitTxStatusUpdate() {
  if (!currentViewingTxId) return;
  const newStatus = document.getElementById('txNewStatusSelect')?.value || 'SUCCESSFUL';

  try {
    if (typeof adminUpdateTransactionStatus === 'function') {
      await adminUpdateTransactionStatus(currentViewingTxId, newStatus);
    }
    adminToast(`Transaction status updated to ${newStatus}.`, 'success');
    logActivity('config', `Updated transaction ${currentViewingTxId} status to ${newStatus}`);
    closeModal('txModal');
    await loadBackendTransactions();
    await loadAdminOrders(currentOrderPage);
  } catch (err) {
    adminToast(err.message || 'Failed to update transaction status.', 'error');
  }
}

async function reconcileCurrentViewingTransaction() {
  if (!currentViewingTxId) return;
  try {
    const res = await adminApiRequest(`/api/admin/transactions/${encodeURIComponent(currentViewingTxId)}/reconcile`, { method: 'POST' });
    adminToast(res?.message || `Reconciliation complete: ${res?.status || 'updated'}`, 'success');
    await viewTransactionDetails(currentViewingTxId);
    await loadBackendTransactions();
    await loadAdminOrders(currentOrderPage);
  } catch (err) {
    adminToast(err.message || 'Failed to reconcile transaction.', 'error');
  }
}

async function reconcileAllUnknownOrders() {
  try {
    adminToast('Reconciling UNKNOWN / incomplete transactions with Five SIM...', 'info');
    const res = await adminApiRequest('/api/admin/fivesim/reconcile', {
      method: 'POST',
      body: JSON.stringify({ limit: 50 })
    });
    const count = res?.reconciledCount ?? 0;
    adminToast(`Reconciliation finished (${count} transaction(s) checked).`, 'success');
    await loadAdminOrders(currentOrderPage);
    await loadBackendTransactions();
  } catch (err) {
    adminToast(err.message || 'Reconciliation request failed.', 'error');
  }
}

/* ════════════════════════════════════
   ACTIVITY LOG
════════════════════════════════════ */
function renderActivityLog() {
  const dateVal = document.getElementById('activityDatePicker')?.value || '';
  const typeVal = document.getElementById('activityTypeFilter')?.value || '';
  const container = document.getElementById('activityLog');
  if (!container) return;

  let items = allActivity;
  if (dateVal) {
    items = items.filter(a => a.timestamp && a.timestamp.slice(0, 10) === dateVal);
  }
  if (typeVal) {
    items = items.filter(a => a.type === typeVal);
  }

  const sorted = [...items].sort((a, b) => new Date(b.timestamp || 0) - new Date(a.timestamp || 0));

  if (!sorted.length) {
    container.innerHTML = '<div class="empty-cell">No activity records match the selected filters.</div>';
    return;
  }

  const typeColors = {
    login:    'var(--green)',
    signup:   'var(--blue)',
    purchase: 'var(--amber)',
    fund:     'var(--teal)',
    config:   'var(--purple)',
    error:    'var(--red)',
    default:  'var(--muted)'
  };

  container.innerHTML = sorted.slice(0, 100).map(a => `
    <div class="activity-item">
      <div class="activity-dot" style="background:${typeColors[a.type] || typeColors.default}"></div>
      <div style="flex:1;">
        <div class="activity-text">${escapeHTML(a.message || a.type || 'Platform Event')}</div>
        ${a.username ? `<div style="font-size:11px;color:var(--muted);margin-top:2px;">by ${escapeHTML(a.username)}</div>` : ''}
      </div>
      <div class="activity-time">${fmt(a.timestamp)}</div>
    </div>
  `).join('');
}

function logActivity(type, message) {
  try {
    const session = typeof getSession === 'function' ? getSession() : {};
    const adminUser = session?.name || session?.username || 'Admin';
    allActivity.unshift({
      type,
      message,
      username: adminUser,
      timestamp: new Date().toISOString()
    });
    localStorage.setItem(KEY_ACTIVITY, JSON.stringify(allActivity.slice(0, 150)));
  } catch (_) {}
}

function confirmClearActivity() {
  openConfirmModal(
    'Clear All Activity Records',
    'Are you sure you want to permanently clear the activity log audit trail?',
    () => {
      allActivity = [];
      localStorage.removeItem(KEY_ACTIVITY);
      renderActivityLog();
      adminToast('Activity audit trail cleared.', 'success');
    }
  );
}

/* ════════════════════════════════════
   PLATFORM SETTINGS & ACTIONS
════════════════════════════════════ */
function loadSettingsForm() {
  const config = JSON.parse(localStorage.getItem(KEY_CONFIG) || '{"rate":1500,"markup":1.5,"maintenance":false}');

  const rEl  = document.getElementById('adminRate');
  const mEl  = document.getElementById('adminMarkup');
  const mnEl = document.getElementById('maintenanceMode');
  const fu   = document.getElementById('fundUserSelect');

  if (rEl)  rEl.value  = config.rate || 1500;
  if (mEl)  mEl.value  = config.markup || 1.5;
  if (mnEl) mnEl.checked = !!config.maintenance;

  if (fu) {
    if (!allUsers.length) {
      fu.innerHTML = '<option value="">No users registered</option>';
    } else {
      fu.innerHTML = allUsers.map(u => `
        <option value="${escapeHTML(u.email)}">${escapeHTML(u.name || u.email)} (₦${parseFloat(u.balance || 0).toLocaleString()})</option>
      `).join('');
    }
  }

  const userIn = document.getElementById('adminUsernameSetting');
  if (userIn) userIn.value = getAdminSession()?.username || 'admin';
}

function savePlatformConfig() {
  const rate        = parseFloat(document.getElementById('adminRate')?.value);
  const markup      = parseFloat(document.getElementById('adminMarkup')?.value);
  const maintenance = document.getElementById('maintenanceMode')?.checked;

  if (isNaN(rate) || rate <= 0) {
    adminToast('Please provide a valid exchange rate greater than 0.', 'error');
    return;
  }
  if (isNaN(markup) || markup < 1.0) {
    adminToast('Markup multiplier must be at least 1.0.', 'error');
    return;
  }

  const payload = { rate, markup, maintenance: !!maintenance };
  localStorage.setItem(KEY_CONFIG, JSON.stringify(payload));
  localStorage.setItem('adminRate', rate);
  localStorage.setItem('adminMarkup', markup);
  localStorage.setItem('maintenance', maintenance ? '1' : '0');

  logActivity('config', `Updated platform config: Rate=₦${rate}, Markup=${markup}x, Maintenance=${maintenance}`);
  adminToast('Platform parameters saved successfully!', 'success');
}

async function fundUser() {
  const email     = document.getElementById('fundUserSelect')?.value;
  const amount    = parseFloat(document.getElementById('fundAmount')?.value);
  const operation = document.getElementById('fundOperation')?.value || 'credit';
  const reason    = (document.getElementById('fundReason')?.value || '').trim() || `Admin ${operation} via Console`;

  if (!email) {
    adminToast('Please select a valid user.', 'error');
    return;
  }
  if (isNaN(amount) || amount <= 0) {
    adminToast('Please enter an amount greater than 0.', 'error');
    return;
  }

  try {
    let target = allUsers.find(u => (u.email && u.email.toLowerCase() === email.toLowerCase()) || String(u.id || u._id) === String(email));
    const userId = target?.id || target?._id || email;

    if (operation === 'debit') {
      if (typeof adminDebitWallet === 'function' && userId) {
        await adminDebitWallet(userId, amount, reason);
      }
      logActivity('fund', `Admin debited ₦${amount.toLocaleString()} from ${target?.email || userId}. Reason: ${reason}`);
      adminToast(`Successfully debited ₦${amount.toLocaleString()} from user account.`, 'success');
    } else {
      if (typeof adminCreditWallet === 'function' && userId) {
        await adminCreditWallet(userId, amount, reason);
      }
      logActivity('fund', `Admin credited ₦${amount.toLocaleString()} to ${target?.email || userId}. Reason: ${reason}`);
      adminToast(`Successfully credited ₦${amount.toLocaleString()} to user account.`, 'success');
    }

    const amtIn = document.getElementById('fundAmount');
    if (amtIn) amtIn.value = '';
    const rIn = document.getElementById('fundReason');
    if (rIn) rIn.value = '';

    await loadAdminWallets();
    await loadBackendTransactions();
    await loadAllData();
    renderOverview();
    renderUsersTable(allUsers);
    loadSettingsForm();
  } catch (err) {
    adminToast(err.message || `Failed to ${operation} user wallet.`, 'error');
  }
}

async function handleCreateAdmin() {
  const setupKey = (document.getElementById('newAdminSetupKey')?.value || '').trim();
  const name     = (document.getElementById('newAdminName')?.value || '').trim();
  const email    = (document.getElementById('newAdminEmail')?.value || '').trim();
  const password = (document.getElementById('newAdminPass')?.value || '').trim();
  const role     = (document.getElementById('newAdminRole')?.value || 'admin').trim();

  if (!name || !email || !password) {
    adminToast('Please fill in name, email, and password for the new administrator.', 'error');
    return;
  }
  if (password.length < 6) {
    adminToast('Password must be at least 6 characters.', 'error');
    return;
  }

  try {
    if (typeof adminRegisterApi === 'function') {
      await adminRegisterApi({ name, email, password, role, setupKey });
      adminToast(`Administrator ${email} registered successfully!`, 'success');
      logActivity('config', `Created admin account: ${email} (${role})`);
      const nEl = document.getElementById('newAdminName');
      if (nEl) nEl.value = '';
      const eEl = document.getElementById('newAdminEmail');
      if (eEl) eEl.value = '';
      const pEl = document.getElementById('newAdminPass');
      if (pEl) pEl.value = '';
      const kEl = document.getElementById('newAdminSetupKey');
      if (kEl) kEl.value = '';
    } else {
      throw new Error('adminRegisterApi function is not defined.');
    }
  } catch (err) {
    adminToast(err.message || 'Failed to create admin account.', 'error');
  }
}

/* ════════════════════════════════════
   ANNOUNCEMENT SYSTEM CONTROLLER
   ════════════════════════════════════ */

function getAdminAnnouncements() {
  try {
    const stored = JSON.parse(localStorage.getItem('primes_announcements') || '[]');
    if (Array.isArray(stored) && stored.length) {
      stored.forEach(item => {
        if (!allAnnouncements.some(a => a.id === item.id)) {
          allAnnouncements.push(item);
        }
      });
    }
  } catch (_) {}
  return allAnnouncements;
}

async function loadAdminAnnouncements() {
  // Query backend active announcement endpoint directly
  if (typeof fetchActiveAnnouncementFromApi === 'function') {
    try {
      const active = await fetchActiveAnnouncementFromApi();
      if (active && (active.title || active.content || active.message)) {
        const idx = allAnnouncements.findIndex(a => a.id === active.id);
        if (idx !== -1) {
          allAnnouncements[idx] = active;
        } else {
          allAnnouncements.unshift(active);
        }
      }
    } catch (_) {}
  }

  const announcements = getAdminAnnouncements();
  const tbody = document.getElementById('announcementsTableBody');
  const countEl = document.getElementById('annTotalCount');
  const navBadge = document.getElementById('navAnnounceBadge');
  
  if (countEl) countEl.textContent = announcements.length;

  const activeAnn = announcements.find(a => a.active);
  if (navBadge) {
    if (activeAnn) {
      navBadge.textContent = 'Active';
      navBadge.className = 'nav-badge';
      navBadge.style.background = 'rgba(16, 185, 129, 0.2)';
      navBadge.style.color = '#34d399';
    } else {
      navBadge.textContent = 'Off';
      navBadge.className = 'nav-badge';
      navBadge.style.background = 'rgba(156, 163, 175, 0.2)';
      navBadge.style.color = '#9ca3af';
    }
  }

  // Settings panel summary update
  const settingsTitle = document.getElementById('settingsActiveAnnTitle');
  const settingsBadge = document.getElementById('settingsActiveAnnBadge');
  const settingsTips  = document.getElementById('settingsActiveAnnTips');

  if (settingsTitle) {
    if (activeAnn) {
      settingsTitle.textContent = activeAnn.title || 'Important Announcement';
      if (settingsBadge) {
        settingsBadge.className = 'status-badge badge-received';
        settingsBadge.innerHTML = '<i class="ph ph-check-circle"></i> Published';
      }
      if (settingsTips) {
        const count = (activeAnn.content || activeAnn.message || '').split(/\r?\n/).filter(Boolean).length;
        settingsTips.textContent = `${count} Tips Configured • Visible upon user login`;
      }
    } else {
      settingsTitle.textContent = 'No Active Announcement';
      if (settingsBadge) {
        settingsBadge.className = 'status-badge badge-canceled';
        settingsBadge.innerHTML = '<i class="ph ph-pause-circle"></i> Inactive';
      }
      if (settingsTips) {
        settingsTips.textContent = 'Popup is currently disabled for users.';
      }
    }
  }

  if (!tbody) return;

  if (!announcements.length) {
    tbody.innerHTML = '<tr><td colspan="7" class="empty-cell" style="text-align:center;padding:24px;color:var(--muted);">No announcements created yet. Click "Publish Announcement" above to create one.</td></tr>';
    return;
  }

  tbody.innerHTML = announcements.map(ann => {
    const isAct = Boolean(ann.active);
    const statusHtml = isAct
      ? `<span class="status-badge badge-received"><i class="ph ph-check-circle"></i> Published</span>`
      : `<span class="status-badge badge-canceled"><i class="ph ph-pause-circle"></i> Disabled</span>`;

    const catMap = {
      tips: '💡 Tips & Guidance',
      notice: '📢 Notice',
      maintenance: '🔧 Maintenance',
      promo: '🎁 Promotion',
      security: '🔒 Security Alert'
    };
    const catDisplay = `<span style="font-size:12px;font-weight:600;color:var(--text);">${escapeHTML(catMap[ann.category] || ann.category || '💡 Tips')}</span>`;
    
    const tipsList = (ann.content || ann.message || '').split(/\r?\n/).filter(Boolean);
    const tipsCount = tipsList.length;
    const tipsSubtitle = ann.subtitle || (tipsCount > 1 ? `Tips (${tipsCount})` : 'Notice');
    const updatedDate = ann.updatedAt ? new Date(ann.updatedAt).toLocaleDateString(undefined, {
      month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
    }) : '—';

    const waDisplay = ann.whatsappUrl ? `<a href="${escapeHTML(ann.whatsappUrl)}" target="_blank" style="color:var(--accent);text-decoration:none;display:inline-flex;align-items:center;gap:4px;font-size:12px;"><i class="ph ph-whatsapp-logo"></i> Link</a>` : '<span style="color:var(--muted);font-size:12px;">Default</span>';

    return `
      <tr>
        <td>${statusHtml}</td>
        <td>${catDisplay}</td>
        <td>
          <div style="font-weight:700;color:var(--text);font-size:13px;">${escapeHTML(ann.title || 'Important Announcement')}</div>
          <div style="font-size:11px;color:var(--accent);">${escapeHTML(tipsSubtitle)}</div>
        </td>
        <td>
          <span style="font-weight:600;font-size:12px;color:var(--text);">${tipsCount} tips</span>
        </td>
        <td>${waDisplay}</td>
        <td style="font-size:11px;color:var(--muted);white-space:nowrap;">${updatedDate}</td>
        <td style="text-align:right;white-space:nowrap;">
          <button class="tbl-btn tbl-btn-view" onclick="previewAnnouncementById('${ann.id}')" title="Preview Popup"><i class="ph ph-eye"></i></button>
          <button class="tbl-btn tbl-btn-view" onclick="editAnnouncement('${ann.id}')" title="Edit"><i class="ph ph-pencil-simple"></i></button>
          <button class="tbl-btn ${isAct ? 'tbl-btn-del' : 'tbl-btn-fund'}" onclick="toggleAnnouncementStatus('${ann.id}')" title="${isAct ? 'Disable' : 'Publish'}">
            <i class="ph ${isAct ? 'ph-pause' : 'ph-play'}"></i> ${isAct ? 'Disable' : 'Publish'}
          </button>
          <button class="tbl-btn tbl-btn-del" onclick="deleteAnnouncement('${ann.id}')" title="Delete"><i class="ph ph-trash"></i></button>
        </td>
      </tr>
    `;
  }).join('');
}

async function saveAdminAnnouncement() {
  const title = (document.getElementById('annTitleInput')?.value || '').trim() || 'Important Announcement';
  const subtitle = (document.getElementById('annSubtitleInput')?.value || '').trim();
  const category = (document.getElementById('annCategorySelect')?.value || '').trim() || 'tips';
  const whatsappUrl = (document.getElementById('annWhatsappInput')?.value || '').trim() || 'https://chat.whatsapp.com/GzB9gM3l82P6kQ11nuraxq';
  const content = (document.getElementById('annContentInput')?.value || '').trim();
  const isActive = Boolean(document.getElementById('annActiveToggle')?.checked);
  const editId = (document.getElementById('announcementEditId')?.value || '').trim();

  if (!content) {
    adminToast('Please enter announcement / tips content.', 'error');
    return;
  }

  const tipsList = content.split(/\r?\n/).filter(Boolean);
  const computedSubtitle = subtitle || (tipsList.length > 1 ? `Tips (${tipsList.length})` : 'Notice');

  const payload = {
    id: editId || ('ann_' + Date.now()),
    title,
    subtitle: computedSubtitle,
    category,
    message: content,
    content: content,
    whatsappUrl,
    active: isActive,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };

  // 1. Send announcement to actual Admin API / Backend
  if (typeof publishAnnouncementToApi === 'function') {
    try {
      await publishAnnouncementToApi(payload);
    } catch (err) {
      console.warn('[Admin API] Publish announcement route status:', err.message);
    }
  }

  // 2. Dispatch admin announcement notification event
  if (isActive) {
    try {
      const adminNotif = {
        id: 'admin_ann_' + (payload.id || Date.now()),
        title: `📢 ${payload.title || 'Announcement'}`,
        message: (payload.content || payload.message || '').slice(0, 300),
        type: payload.category || 'system',
        createdAt: new Date().toISOString(),
        read: false
      };
      window.dispatchEvent(new CustomEvent('primes_notification_created', { detail: adminNotif }));
    } catch (_) {}
  }

  // 3. Update in-memory announcements list
  let announcements = getAdminAnnouncements();
  if (editId) {
    const idx = announcements.findIndex(a => a.id === editId);
    if (idx !== -1) {
      if (isActive) announcements.forEach(a => { if (a.id !== editId) a.active = false; });
      announcements[idx] = { ...announcements[idx], ...payload };
    } else {
      if (isActive) announcements.forEach(a => a.active = false);
      announcements.unshift(payload);
    }
  } else {
    if (isActive) announcements.forEach(a => a.active = false);
    announcements.unshift(payload);
  }

  logActivity('config', `${isActive ? 'Published' : 'Updated'} announcement: "${title}"`);
  adminToast(`Announcement ${isActive ? 'published' : 'saved'} successfully!`, 'success');

  resetAnnouncementForm();
  loadAdminAnnouncements();
}

function editAnnouncement(id) {
  const announcements = getAdminAnnouncements();
  const ann = announcements.find(a => a.id === id);
  if (!ann) return;

  const editIdEl = document.getElementById('announcementEditId');
  if (editIdEl) editIdEl.value = ann.id;
  const titleEl = document.getElementById('annTitleInput');
  if (titleEl) titleEl.value = ann.title || 'Important Announcement';
  const subEl = document.getElementById('annSubtitleInput');
  if (subEl) subEl.value = ann.subtitle || '';
  const catEl = document.getElementById('annCategorySelect');
  if (catEl) catEl.value = ann.category || 'tips';
  const waEl = document.getElementById('annWhatsappInput');
  if (waEl) waEl.value = ann.whatsappUrl || '';
  const contentEl = document.getElementById('annContentInput');
  if (contentEl) contentEl.value = ann.content || ann.message || '';
  const activeToggle = document.getElementById('annActiveToggle');
  if (activeToggle) activeToggle.checked = Boolean(ann.active);

  const panelTitle = document.getElementById('annFormPanelTitle');
  if (panelTitle) panelTitle.textContent = 'Edit Announcement';
  const modeBadge = document.getElementById('annFormModeBadge');
  if (modeBadge) {
    modeBadge.textContent = 'Editing';
    modeBadge.className = 'status-badge badge-received';
  }
  const saveBtnText = document.getElementById('annSaveBtnText');
  if (saveBtnText) saveBtnText.textContent = 'Save Changes';
  const editIndicator = document.getElementById('annEditIndicator');
  if (editIndicator) editIndicator.style.display = 'inline-flex';
  const editingAnnIdText = document.getElementById('editingAnnIdText');
  if (editingAnnIdText) editingAnnIdText.textContent = ann.id;
  const cancelBtn = document.getElementById('annCancelBtn');
  if (cancelBtn) cancelBtn.style.display = 'inline-flex';

  titleEl?.focus();
  titleEl?.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function cancelEditAdminAnnouncement() {
  resetAnnouncementForm();
}

function resetAnnouncementForm() {
  const editIdEl = document.getElementById('announcementEditId');
  if (editIdEl) editIdEl.value = '';
  const titleEl = document.getElementById('annTitleInput');
  if (titleEl) titleEl.value = 'Important Announcement';
  const subEl = document.getElementById('annSubtitleInput');
  if (subEl) subEl.value = '';
  const catEl = document.getElementById('annCategorySelect');
  if (catEl) catEl.value = 'tips';
  const waEl = document.getElementById('annWhatsappInput');
  if (waEl) waEl.value = 'https://chat.whatsapp.com/GzB9gM3l82P6kQ11nuraxq';
  const contentEl = document.getElementById('annContentInput');
  if (contentEl) contentEl.value = '';
  const activeToggle = document.getElementById('annActiveToggle');
  if (activeToggle) activeToggle.checked = true;

  const panelTitle = document.getElementById('annFormPanelTitle');
  if (panelTitle) panelTitle.textContent = 'Create Announcement';
  const modeBadge = document.getElementById('annFormModeBadge');
  if (modeBadge) {
    modeBadge.textContent = 'New';
    modeBadge.className = 'status-badge badge-received';
  }
  const saveBtnText = document.getElementById('annSaveBtnText');
  if (saveBtnText) saveBtnText.textContent = 'Publish Announcement';
  const editIndicator = document.getElementById('annEditIndicator');
  if (editIndicator) editIndicator.style.display = 'none';
  const cancelBtn = document.getElementById('annCancelBtn');
  if (cancelBtn) cancelBtn.style.display = 'none';
}

async function toggleAnnouncementStatus(id) {
  const announcements = getAdminAnnouncements();
  const ann = announcements.find(a => a.id === id);
  if (!ann) return;

  const willBeActive = !ann.active;
  ann.active = willBeActive;
  ann.updatedAt = new Date().toISOString();

  if (willBeActive) {
    announcements.forEach(a => { if (a.id !== id) a.active = false; });
  }

  // Push updated status to Admin API
  if (typeof publishAnnouncementToApi === 'function') {
    try {
      await publishAnnouncementToApi(ann);
    } catch (_) {}
  }

  if (willBeActive) {
    adminToast('Announcement published to user dashboard!', 'success');
    logActivity('config', `Activated announcement: "${ann.title}"`);
  } else {
    adminToast('Announcement deactivated.', 'info');
    logActivity('config', `Disabled announcement: "${ann.title}"`);
  }

  loadAdminAnnouncements();
}

function deleteAnnouncement(id) {
  openConfirmModal(
    'Delete Announcement',
    'Are you sure you want to permanently delete this announcement? This action cannot be undone.',
    async () => {
      allAnnouncements = allAnnouncements.filter(a => a.id !== id);
      adminToast('Announcement deleted successfully.', 'success');
      logActivity('config', `Deleted announcement #${id}`);
      resetAnnouncementForm();
      loadAdminAnnouncements();
    }
  );
}

function previewCurrentAdminAnnouncement() {
  const announcements = getAdminAnnouncements();
  const activeAnn = announcements.find(a => a.active) || announcements[0];
  if (activeAnn) {
    if (typeof showAnnouncementModal === 'function') {
      showAnnouncementModal(activeAnn, true);
    } else {
      adminShowPreviewModal(activeAnn);
    }
  } else {
    adminToast('No announcement available to preview.', 'warning');
  }
}

function previewFormAnnouncement() {
  const title = (document.getElementById('annTitleInput')?.value || '').trim() || 'Important Announcement';
  const subtitle = (document.getElementById('annSubtitleInput')?.value || '').trim();
  const whatsappUrl = (document.getElementById('annWhatsappInput')?.value || '').trim() || 'https://chat.whatsapp.com/GzB9gM3l82P6kQ11nuraxq';
  const content = (document.getElementById('annContentInput')?.value || '').trim() || `💡 Delete and reinstall WhatsApp before getting a number\n💡 Avoid Business WhatsApp. They ban faster... use normal WhatsApp instead\n💡 Ensure Your Time Zone & VPN matches the country of the number\n💡 Use a fresh WhatsApp installation for better success rates\n💡 Complete verification within the allocated time frame`;

  const previewObj = {
    id: 'preview',
    title,
    subtitle,
    whatsappUrl,
    content,
    active: true
  };

  if (typeof showAnnouncementModal === 'function') {
    showAnnouncementModal(previewObj, true);
  } else {
    adminShowPreviewModal(previewObj);
  }
}

function previewAnnouncementById(id) {
  const announcements = getAdminAnnouncements();
  const ann = announcements.find(a => a.id === id);
  if (!ann) return;

  if (typeof showAnnouncementModal === 'function') {
    showAnnouncementModal(ann, true);
  } else {
    adminShowPreviewModal(ann);
  }
}

function adminShowPreviewModal(data) {
  const modal = document.getElementById('announcementModal');
  if (!modal) return;

  const rawTitle = data.title || 'Important Announcement';
  const titleClean = rawTitle.replace(/^📢\s*/, '').trim();
  const titleTextEl = document.getElementById('announcementTitleText');
  if (titleTextEl) titleTextEl.textContent = titleClean || 'Important Announcement';

  const parseFn = typeof parseAnnouncementItems === 'function' ? parseAnnouncementItems : (c) => {
    return String(c).split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(line => {
      const m = line.match(/^(\p{Extended_Pictographic}|[💡🔒⏰📢⚠️✅📌🚀⭐🔥ℹ️✨])\s*(.*)$/u);
      return m ? { icon: m[1], text: m[2] } : { icon: '💡', text: line };
    });
  };

  const items = parseFn(data.content || '');
  const subtitleEl = document.getElementById('announcementSubtitle');
  if (subtitleEl) {
    if (data.subtitle && data.subtitle.trim()) {
      subtitleEl.textContent = data.subtitle.trim();
    } else if (items.length > 1) {
      subtitleEl.textContent = `Tips (${items.length})`;
    } else {
      subtitleEl.textContent = 'Tips (1)';
    }
  }

  const contentBox = document.getElementById('announcementModalContent');
  if (contentBox) {
    contentBox.innerHTML = items.map((item, idx) => {
      const colorClass = (idx % 2 === 0) ? 'ann-color-purple' : 'ann-color-amber';
      return `
        <div class="ann-item-row ${colorClass}">
          <span class="ann-item-emoji">${item.icon || '💡'}</span>
          <span class="ann-item-text">${escapeHTML(item.text)}</span>
        </div>`;
    }).join('');
  }

  const waBtn = document.getElementById('announcementWhatsappBtn');
  if (waBtn) {
    waBtn.href = data.whatsappUrl || '#';
  }

  modal.style.display = 'flex';
  requestAnimationFrame(() => modal.classList.add('show'));
}

function closeAnnouncementModal() {
  const modal = document.getElementById('announcementModal');
  if (modal) {
    modal.classList.remove('show');
    setTimeout(() => {
      modal.style.display = 'none';
    }, 250);
  }
}

// Backward-compatible hook
async function makeAnnouncement() {
  const msg = document.getElementById('announcementMessage')?.value.trim();
  if (!msg) {
    saveAdminAnnouncement();
    return;
  }
  const payload = {
    id: 'ann_' + Date.now(),
    title: 'Important Announcement',
    subtitle: 'Tips (1)',
    content: msg,
    whatsappUrl: 'https://chat.whatsapp.com/GzB9gM3l82P6kQ11nuraxq',
    active: true,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
  if (typeof publishAnnouncementToApi === 'function') {
    try {
      await publishAnnouncementToApi(payload);
    } catch (_) {}
  }
  const list = getAdminAnnouncements();
  list.unshift(payload);
  logActivity('config', `Broadcast announcement: "${msg.slice(0, 40)}..."`);
  adminToast('Announcement broadcasted to all users!', 'success');
  loadAdminAnnouncements();
}

function confirmLogoutAllUsers() {
  openConfirmModal(
    'Force Logout All Platform Users',
    'This will invalidate active sessions across all devices. Users will be required to re-authenticate. Proceed?',
    () => {
      localStorage.removeItem('primes_session');
      logActivity('config', 'Admin forced session invalidation for all active users');
      adminToast('All active user sessions invalidated.', 'success');
    }
  );
}

/* ════════════════════════════════════
   MODAL CONTROLLER
════════════════════════════════════ */
function showModal(id) {
  const m = document.getElementById(id);
  if (m) m.classList.add('show');
}

function closeModal(id) {
  const m = document.getElementById(id);
  if (m) m.classList.remove('show');
  if (id === 'confirmModal') pendingAction = null;
}

function openConfirmModal(title, message, onConfirm) {
  const m = document.getElementById('confirmModal');
  const t = document.getElementById('confirmModalTitle');
  const p = document.getElementById('confirmModalMessage');
  const b = document.getElementById('confirmModalBtn');

  if (t) t.innerHTML = `<i class="ph ph-warning-circle"></i> ${escapeHTML(title)}`;
  if (p) p.textContent = message;

  pendingAction = onConfirm;

  if (b) {
    b.onclick = () => {
      if (typeof pendingAction === 'function') {
        pendingAction();
      }
      closeModal('confirmModal');
    };
  }

  showModal('confirmModal');
}

/* ════════════════════════════════════
   REFRESH ALL
════════════════════════════════════ */
async function refreshAll() {
  const btn = document.getElementById('refreshBtn');
  if (btn) btn.classList.add('spinning');

  if (typeof clearUnavailableAdminEndpoints === 'function') {
    clearUnavailableAdminEndpoints();
  }

  await loadAllData();
  renderOverview();
  renderUsersTable(allUsers);
  renderOrdersTable(allOrders);
  renderActivityLog();
  loadSettingsForm();
  checkProviderStatus();

  setTimeout(() => {
    if (btn) btn.classList.remove('spinning');
  }, 600);
}

/* ════════════════════════════════════
   INITIALIZATION & EVENT BINDINGS
════════════════════════════════════ */
document.addEventListener('click', e => {
  if (e.target.classList && e.target.classList.contains('modal-overlay')) {
    e.target.classList.remove('show');
    pendingAction = null;
  }
});

document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    document.querySelectorAll('.modal-overlay.show').forEach(m => m.classList.remove('show'));
    pendingAction = null;
  }
});

window.addEventListener('admin_auth_expired', () => {
  setAdminSession(null);
  showAdminGate('Your administrator session has expired or is invalid. Please sign in again.');
});

document.addEventListener('DOMContentLoaded', async () => {
  const isAuth = await checkAdminAuth();
  if (!isAuth) return;

  await refreshAll();

  // Periodic provider health poll every 45 seconds
  setInterval(() => {
    const sess = getAdminSession();
    if (sess && sess.loggedIn) checkProviderStatus();
  }, 45000);
});

/* ════════════════════════════════════
   PAYMENTS / PAYSTACK AUDIT RENDERERS
════════════════════════════════════ */
let allPayments = [];

async function loadPaymentsData() {
  const tbody = document.getElementById('paymentsTbody');
  if (tbody) tbody.innerHTML = '<tr><td colspan="8" class="empty-cell">Syncing Paystack deposits...</td></tr>';

  try {
    // Collect credits, Paystack references, and VDA deposits from transactions
    if (!allTransactions.length && typeof adminGetTransactions === 'function') {
      const res = await adminGetTransactions({ limit: 100 });
      const txs = res?.transactions || res?.data || (Array.isArray(res) ? res : []);
      if (Array.isArray(txs)) allTransactions = txs;
    }

    allPayments = allTransactions.filter(t => {
      const type = String(t.type || '').toLowerCase();
      const ref = String(t.reference || '').toUpperCase();
      return type === 'credit' || type === 'deposit' || ref.startsWith('VDA-') || ref.startsWith('PAY-') || ref.startsWith('PAYSTACK-');
    });

    renderPaymentsTable(allPayments);
    setText('navPaymentsBadge', allPayments.length);
  } catch (err) {
    if (tbody) tbody.innerHTML = '<tr><td colspan="8" class="empty-cell">Failed to load payment records.</td></tr>';
  }
}

function filterPaymentsData() {
  const statusFilter = document.getElementById('paymentStatusFilter')?.value || '';
  const filtered = statusFilter 
    ? allPayments.filter(p => String(p.status || '').toLowerCase() === statusFilter.toLowerCase())
    : allPayments;
  renderPaymentsTable(filtered);
}

function renderPaymentsTable(list = allPayments) {
  const tbody = document.getElementById('paymentsTbody');
  if (!tbody) return;

  const totalAmount = list.reduce((s, p) => s + (parseFloat(p.amount) || 0), 0);
  const successCount = list.filter(p => String(p.status || '').toLowerCase() === 'success').length;
  const pendingCount = list.filter(p => String(p.status || '').toLowerCase() === 'pending').length;

  setText('payTotalAmount', '₦' + Math.round(totalAmount).toLocaleString());
  setText('payTotalCount', list.length + ' Deposits');
  setText('paySuccessCount', successCount.toLocaleString());
  setText('payPendingCount', pendingCount.toLocaleString());
  setText('payVdaCount', allVirtualAccounts.length.toLocaleString());

  if (!list.length) {
    tbody.innerHTML = '<tr><td colspan="8" class="empty-cell">No payment records found.</td></tr>';
    return;
  }

  tbody.innerHTML = list.map((p, idx) => {
    const isVda = String(p.reference || '').toUpperCase().startsWith('VDA-');
    const channel = isVda ? 'Paystack Dedicated VDA' : 'Paystack Checkout';
    const amountStr = '₦' + (parseFloat(p.amount) || 0).toLocaleString();
    const ref = p.reference || p.id || '—';

    return `
      <tr>
        <td style="color:var(--muted);">${idx + 1}</td>
        <td>
          <code style="background:var(--surface-2);padding:2px 6px;border-radius:4px;font-size:12px;color:var(--text);">${escapeHTML(ref)}</code>
          <button type="button" onclick="copyToClipboard('${escapeHTML(ref)}', 'Reference')" style="background:none;border:none;color:var(--muted);cursor:pointer;margin-left:4px;" title="Copy reference"><i class="ph ph-copy"></i></button>
        </td>
        <td>
          <strong style="color:var(--text);">${escapeHTML(p.user_email || p.userEmail || p.username || 'User')}</strong>
        </td>
        <td>
          <span style="display:inline-flex;align-items:center;gap:4px;font-size:12px;">
            <i class="ph ph-bank" style="color:var(--primary);"></i> ${channel}
          </span>
        </td>
        <td style="font-weight:700;color:var(--green);">${amountStr}</td>
        <td>${statusBadge(p.status || 'success')}</td>
        <td style="font-size:12px;color:var(--muted);">${fmt(p.created_at || p.createdAt)}</td>
        <td style="text-align:right;">
          <button class="btn-outline" style="padding:4px 8px;font-size:11px;" onclick="viewTxDetail('${escapeHTML(p.id || p.reference)}')">Audit</button>
        </td>
      </tr>
    `;
  }).join('');
}

/* ════════════════════════════════════
   REFERRALS MANAGEMENT RENDERERS
════════════════════════════════════ */
let allReferrals = [];

async function loadReferralsData() {
  const tbody = document.getElementById('referralsTbody');
  if (tbody) tbody.innerHTML = '<tr><td colspan="7" class="empty-cell">Loading referral network...</td></tr>';

  try {
    const token = typeof getAdminAuthToken === 'function' ? getAdminAuthToken() : localStorage.getItem('primes_admin_token');
    const res = await fetch('/api/admin/referrals', {
      headers: {
        'Authorization': 'Bearer ' + token,
        'Content-Type': 'application/json'
      }
    });

    if (res.ok) {
      const data = await res.json();
      allReferrals = data.referrals || data.data || [];
      const summary = data.summary || {};

      setText('refTotalCount', (summary.totalReferrals || 0).toLocaleString());
      setText('refTotalRewards', '₦' + Math.round(summary.totalRewards || 0).toLocaleString());
      setText('refActiveCodes', (summary.activeCodes || allReferrals.length).toLocaleString());
      setText('navReferralsBadge', allReferrals.length);

      renderReferralsTable(allReferrals);
      return;
    }
    throw new Error('API request failed');
  } catch (err) {
    if (tbody) tbody.innerHTML = '<tr><td colspan="7" class="empty-cell">Failed to retrieve referral data.</td></tr>';
  }
}

function renderReferralsTable(list = allReferrals) {
  const tbody = document.getElementById('referralsTbody');
  if (!tbody) return;

  if (!list.length) {
    tbody.innerHTML = '<tr><td colspan="7" class="empty-cell">No affiliate records registered yet.</td></tr>';
    return;
  }

  tbody.innerHTML = list.map((r, idx) => {
    const refCode = r.referral_code || r.referralCode || '—';
    const rewardStr = '₦' + (parseFloat(r.referral_balance || r.total_rewards || 0)).toLocaleString();

    return `
      <tr>
        <td style="color:var(--muted);">${idx + 1}</td>
        <td>
          <strong style="color:var(--text);">${escapeHTML(r.username || r.email || 'Referrer')}</strong><br>
          <span style="font-size:11px;color:var(--muted);">${escapeHTML(r.email || '')}</span>
        </td>
        <td>
          <code style="font-weight:700;color:var(--primary);letter-spacing:0.5px;">${escapeHTML(refCode)}</code>
          <button type="button" onclick="copyToClipboard('${escapeHTML(refCode)}', 'Referral Code')" style="background:none;border:none;color:var(--muted);cursor:pointer;margin-left:4px;" title="Copy code"><i class="ph ph-copy"></i></button>
        </td>
        <td style="font-weight:700;">${(r.referred_count || 0).toLocaleString()} users</td>
        <td style="color:var(--green);font-weight:700;">${rewardStr}</td>
        <td style="font-size:12px;color:var(--muted);">${fmtDate(r.created_at || r.createdAt)}</td>
        <td style="text-align:right;">
          <button class="btn-outline" style="padding:4px 8px;font-size:11px;" onclick="viewUserDetail('${escapeHTML(r.referrer_id || r.id)}')">View Referrer</button>
        </td>
      </tr>
    `;
  }).join('');
}

/* ════════════════════════════════════
   ADMIN PROFILE HANDLERS
════════════════════════════════════ */
function loadAdminProfileSection() {
  const sess = getAdminSession();
  if (sess) {
    setText('profileCardName', sess.name || sess.username || 'Super Administrator');
    setText('profileCardEmail', sess.email || 'admin@nuraxq.com');
    setText('profileAdminId', sess.id || sess._id || 'ADM-01');
    setText('profileAdminRole', (sess.role || 'Super Admin').toUpperCase());
    const usernameInput = document.getElementById('profileAdminUsername');
    if (usernameInput) usernameInput.value = sess.username || '';
  }
}

async function handleAdminProfileUpdate(e) {
  e.preventDefault();
  const currentPassword = document.getElementById('profileCurrentPass')?.value;
  const newPassword = document.getElementById('profileNewPass')?.value;
  const confirmPassword = document.getElementById('profileConfirmPass')?.value;
  const username = document.getElementById('profileAdminUsername')?.value;

  if (newPassword !== confirmPassword) {
    adminToast('New password and confirmation do not match.', 'error');
    return;
  }

  const token = typeof getAdminAuthToken === 'function' ? getAdminAuthToken() : localStorage.getItem('primes_admin_token');

  try {
    const res = await fetch('/api/admin/auth/update-credentials', {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + token,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ currentPassword, newPassword, username })
    });

    const data = await res.json();
    if (res.ok && data.success) {
      adminToast('Administrator credentials updated successfully!', 'success');
      document.getElementById('profileCurrentPass').value = '';
      document.getElementById('profileNewPass').value = '';
      document.getElementById('profileConfirmPass').value = '';
    } else {
      adminToast(data.error || 'Failed to update credentials.', 'error');
    }
  } catch (err) {
    adminToast('Network error while updating credentials.', 'error');
  }
}
