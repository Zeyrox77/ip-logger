const express = require('express');
const morgan = require('morgan');
const useragent = require('express-useragent');
const geoip = require('geoip-lite');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const app = express();
const PORT = 3000;
const TARGET_URL = process.env.TARGET_URL;
if (!TARGET_URL) {
  console.error('ERROR: TARGET_URL environment variable is not set.');
  process.exit(1);
}
const LOG_FILE = '/data/logs.json';

app.use(useragent.express());
app.set('trust proxy', true); // Required to get the real IP behind Cloudflare/proxies

// Initialize the log file and data directory if they don't exist
if (!fs.existsSync('/data')) fs.mkdirSync('/data', { recursive: true });
if (!fs.existsSync(LOG_FILE)) fs.writeFileSync(LOG_FILE, '[]');

function readLogs() {
  try { return JSON.parse(fs.readFileSync(LOG_FILE, 'utf8')); }
  catch { return []; }
}

function writeLogs(logs) {
  fs.writeFileSync(LOG_FILE, JSON.stringify(logs, null, 2));
}

// Resolve the real client IP, preferring Cloudflare's header over standard proxy headers
function getClientIP(req) {
  return (
    req.headers['cf-connecting-ip'] ||
    req.headers['x-real-ip'] ||
    req.headers['x-forwarded-for']?.split(',')[0].trim() ||
    req.socket.remoteAddress ||
    'unknown'
  );
}

// ─── Main Route: Log + Redirect ───────────────────────────────────────────────
app.get('/', (req, res) => {
  const ip = getClientIP(req);
  const geo = geoip.lookup(ip) || {};
  const ua = req.useragent;
  const headers = req.headers;

  const entry = {
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),

    // ── Network ──
    ip: ip,
    ip_version: ip.includes(':') ? 'IPv6' : 'IPv4',
    asn: geo.asn || null,

    // ── Geolocation ──
    geo: {
      country: geo.country || null,
      country_name: geo.country || null,
      region: geo.region || null,
      city: geo.city || null,
      timezone: geo.timezone || null,
      ll: geo.ll || null,       // [latitude, longitude]
      range: geo.range || null,
      metro: geo.metro || null,
    },

    // ── Browser / OS ──
    useragent: {
      raw: headers['user-agent'] || null,
      browser: ua.browser,
      browser_version: ua.version,
      os: ua.os,
      platform: ua.platform,
      is_mobile: ua.isMobile,
      is_tablet: ua.isTablet,
      is_desktop: ua.isDesktop,
      is_bot: ua.isBot,
      source: ua.source,
    },

    // ── HTTP Headers ──
    headers: {
      accept: headers['accept'] || null,
      accept_language: headers['accept-language'] || null,
      accept_encoding: headers['accept-encoding'] || null,
      connection: headers['connection'] || null,
      host: headers['host'] || null,
      referer: headers['referer'] || null,
      origin: headers['origin'] || null,
      dnt: headers['dnt'] || null,
      cache_control: headers['cache-control'] || null,
      pragma: headers['pragma'] || null,
      upgrade_insecure: headers['upgrade-insecure-requests'] || null,
      sec_fetch_site: headers['sec-fetch-site'] || null,
      sec_fetch_mode: headers['sec-fetch-mode'] || null,
      sec_fetch_dest: headers['sec-fetch-dest'] || null,
      sec_fetch_user: headers['sec-fetch-user'] || null,
      sec_ch_ua: headers['sec-ch-ua'] || null,
      sec_ch_ua_mobile: headers['sec-ch-ua-mobile'] || null,
      sec_ch_ua_platform: headers['sec-ch-ua-platform'] || null,
      // Cloudflare-specific headers
      cf_ipcountry: headers['cf-ipcountry'] || null,
      cf_ray: headers['cf-ray'] || null,
      cf_visitor: headers['cf-visitor'] || null,
      cf_connecting_ip: headers['cf-connecting-ip'] || null,
    },

    // ── Request Info ──
    request: {
      method: req.method,
      url: req.originalUrl,
      protocol: req.protocol,
      secure: req.secure,
      query: req.query,
    },

    // ── Localization ──
    language: headers['accept-language']?.split(',')[0] || null,
    tz_estimate: geo.timezone || null,

    redirected_to: TARGET_URL,
  };

  const logs = readLogs();
  logs.unshift(entry);              // Prepend so newest entries come first
  if (logs.length > 10000) logs.splice(10000); // Cap at 10,000 entries
  writeLogs(logs);

  console.log(`[${entry.timestamp}] ${ip} → ${entry.geo.city || '?'}, ${entry.geo.country || '?'} | ${entry.useragent.browser} ${entry.useragent.browser_version}`);

  res.redirect(302, TARGET_URL); // Temporary redirect to target URL
});

// ─── API Endpoints for the Dashboard ─────────────────────────────────────────

// Returns a paginated list of log entries
app.get('/api/logs', (req, res) => {
  const logs = readLogs();
  const limit = parseInt(req.query.limit) || 100;
  const offset = parseInt(req.query.offset) || 0;
  res.json({
    total: logs.length,
    logs: logs.slice(offset, offset + limit),
  });
});

// Returns aggregated statistics across all log entries
app.get('/api/stats', (req, res) => {
  const logs = readLogs();
  const countries = {};
  const browsers = {};
  const os_list = {};
  const ips = {};
  const per_day = {};

  logs.forEach(l => {
    const c = l.geo?.country || 'Unknown';
    countries[c] = (countries[c] || 0) + 1;

    const b = l.useragent?.browser || 'Unknown';
    browsers[b] = (browsers[b] || 0) + 1;

    const o = l.useragent?.os || 'Unknown';
    os_list[o] = (os_list[o] || 0) + 1;

    ips[l.ip] = (ips[l.ip] || 0) + 1;

    const day = l.timestamp?.split('T')[0] || 'unknown';
    per_day[day] = (per_day[day] || 0) + 1;
  });

  res.json({
    total_visits: logs.length,
    unique_ips: Object.keys(ips).length,
    top_countries: Object.entries(countries).sort((a, b) => b[1] - a[1]).slice(0, 10),
    top_browsers: Object.entries(browsers).sort((a, b) => b[1] - a[1]).slice(0, 10),
    top_os: Object.entries(os_list).sort((a, b) => b[1] - a[1]).slice(0, 10),
    visits_per_day: Object.entries(per_day).sort((a, b) => a[0].localeCompare(b[0])),
    top_ips: Object.entries(ips).sort((a, b) => b[1] - a[1]).slice(0, 10),
  });
});

// Clears all stored log entries
app.delete('/api/logs', (req, res) => {
  writeLogs([]);
  res.json({ success: true, message: 'All logs deleted' });
});

app.listen(PORT, () => {
  console.log(`🚀 IP Logger running on port ${PORT}`);
  console.log(`🎯 Redirect target: ${TARGET_URL}`);
});