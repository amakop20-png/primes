/**
 * ============================================================================
 * server-notify.js - Secure Notification Dispatcher Endpoint
 * ============================================================================
 * Microservice route to trigger server-side Webpushr notifications from
 * backend events or authenticated admin/server webhooks.
 *
 * Keeps webpushrKey and webpushrAuthToken strictly on the server.
 * ============================================================================
 */

const http = require('http');
const jwt = require('jsonwebtoken');
const { NuraNotifications, sendWebpushrNotification } = require('./webpushr-service');
const { JWT_SECRET } = require('./middleware/adminAuth');
const { isOriginAllowed, timingSafeEqualString } = require('./middleware/security');

const PORT = process.env.PORT || 3000;
const MAX_BODY_BYTES = 64 * 1024; // 64KB cap

function isAuthorizedNotifyRequest(req) {
    const authHeader = req.headers.authorization || '';
    if (!authHeader.startsWith('Bearer ')) return false;
    const token = authHeader.slice(7).trim();
    if (!token) return false;

    // 1. Check server-to-server webhook secret if configured
    const notifySecret = process.env.NOTIFY_API_SECRET || '';
    if (notifySecret && timingSafeEqualString(token, notifySecret)) {
        return true;
    }

    // 2. Otherwise require a valid Admin JWT
    if (!JWT_SECRET) return false;
    try {
        const decoded = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
        const role = String(decoded.role || '').toLowerCase();
        return role === 'admin' || role === 'superadmin' || decoded.is_admin === true || decoded.isAdmin === true;
    } catch (_) {
        return false;
    }
}

function readJsonBody(req) {
    return new Promise((resolve, reject) => {
        let body = '';
        let bytes = 0;
        req.on('data', chunk => {
            bytes += chunk.length;
            if (bytes > MAX_BODY_BYTES) {
                reject(Object.assign(new Error('Payload too large'), { statusCode: 413 }));
                req.destroy();
                return;
            }
            body += chunk;
        });
        req.on('end', () => {
            try {
                resolve(JSON.parse(body || '{}'));
            } catch (_) {
                reject(Object.assign(new Error('Invalid JSON payload'), { statusCode: 400 }));
            }
        });
        req.on('error', reject);
    });
}

const server = http.createServer(async (req, res) => {
    // Hardened CORS & security headers
    const origin = req.headers.origin;
    if (origin && isOriginAllowed(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Cache-Control', 'no-store');

    if (req.method === 'OPTIONS') {
        res.writeHead(204);
        return res.end();
    }

    if (req.url === '/api/health' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ status: 'ok', service: 'webpushr-backend' }));
    }

    // Active announcement query endpoint (public read)
    if ((req.url === '/api/announcements/active' || req.url === '/api/announcements') && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({
            success: true,
            announcement: global.__activeServerAnnouncement || null
        }));
    }

    // Announcement publication endpoint (Admin / Server-authenticated ONLY)
    if ((req.url === '/api/announcements' || req.url === '/api/admin/announcements') && req.method === 'POST') {
        if (!isAuthorizedNotifyRequest(req)) {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ success: false, error: 'Unauthorized: Admin or server token required.' }));
        }
        try {
            const data = await readJsonBody(req);
            global.__activeServerAnnouncement = {
                title: String(data.title || 'Important Announcement').slice(0, 150),
                subtitle: String(data.subtitle || 'Notice').slice(0, 150),
                category: String(data.category || 'tips').slice(0, 50),
                content: String(data.content || data.message || '').slice(0, 2000),
                message: String(data.message || data.content || '').slice(0, 2000),
                active: data.active !== false,
                id: String(data.id || ('ann_' + Date.now())).slice(0, 64),
                updatedAt: new Date().toISOString()
            };
            res.writeHead(200, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ success: true, announcement: global.__activeServerAnnouncement }));
        } catch (e) {
            res.writeHead(e.statusCode || 400, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ success: false, error: e.message || 'Invalid request' }));
        }
    }

    // Secure notification dispatch endpoint (Admin / Server-authenticated ONLY)
    if (req.url === '/api/notify' && req.method === 'POST') {
        if (!isAuthorizedNotifyRequest(req)) {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ success: false, error: 'Unauthorized: Admin or server token required.' }));
        }
        try {
            const data = await readJsonBody(req);
            const event = data.event; // 'numberPurchased', 'otpReceived', 'walletFunded', 'orderCompleted', 'orderCancelled'
            let result;

            switch (event) {
                case 'numberPurchased':
                    result = await NuraNotifications.numberPurchased(data.country, data.product, data.phone);
                    break;
                case 'otpReceived':
                    result = await NuraNotifications.otpReceived(data.code, data.service, data.phone);
                    break;
                case 'walletFunded':
                    result = await NuraNotifications.walletFunded(data.amount, data.currency);
                    break;
                case 'orderCompleted':
                    result = await NuraNotifications.orderCompleted(data.orderId, data.service);
                    break;
                case 'orderCancelled':
                    result = await NuraNotifications.orderCancelled(data.orderId);
                    break;
                default:
                    if (data.title && data.message) {
                        result = await sendWebpushrNotification({
                            title: data.title,
                            message: data.message,
                            target_url: data.target_url,
                            action_buttons: data.action_buttons
                        });
                    } else {
                        res.writeHead(400, { 'Content-Type': 'application/json' });
                        return res.end(JSON.stringify({ error: 'Invalid notification event or payload.' }));
                    }
            }

            res.writeHead(200, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ success: true, result }));
        } catch (err) {
            console.error('[Notification Server Error]', err.message);
            res.writeHead(err.statusCode || 500, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ success: false, error: err.statusCode ? err.message : 'Notification dispatch failed.' }));
        }
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found' }));
});

if (require.main === module) {
    server.listen(PORT, () => {
        console.log(`[Notification Service] Running on port ${PORT}`);
    });
}

module.exports = server;
