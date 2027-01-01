'use strict';

const crypto = require('crypto');
const config = require('./config');

const COOKIE = 'ff_host';
const SESSION_TTL = 7 * 24 * 60 * 60 * 1000; // 7 days
const MAX_SESSIONS = 200;
const MAX_ATTEMPT_IPS = 2000;

const sessions = new Map(); // token -> { exp }
const setupToken = crypto.randomBytes(16).toString('hex');

// ---- password hashing (async scrypt) ----

function scryptAsync(password, salt) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 32, (err, derived) => {
      if (err) reject(err);
      else resolve(derived);
    });
  });
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = (await scryptAsync(String(password), salt)).toString('hex');
  return salt + '$' + hash;
}

async function verifyPassword(password, stored) {
  if (typeof password !== 'string' || !stored || stored.indexOf('$') === -1) return false;
  const [salt, hash] = stored.split('$');
  if (!salt || !hash) return false;
  const test = await scryptAsync(password, salt);
  const a = Buffer.from(hash, 'hex');
  return a.length === test.length && crypto.timingSafeEqual(a, test);
}

// ---- tiny cookie parsing (no extra dependency) ----

function parseCookies(req) {
  const out = {};
  const header = req.headers.cookie;
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i === -1) continue;
    const key = part.slice(0, i).trim();
    const rawVal = part.slice(i + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(rawVal);
    } catch (_) {
      out[key] = rawVal;
    }
  }
  return out;
}

// ---- login rate limiting (per source IP, sliding window) ----

const attempts = new Map(); // ip -> timestamps[]
const WINDOW = 10 * 60 * 1000;
const MAX_ATTEMPTS = 10;

function pruneAttempts(now) {
  for (const [ip, list] of attempts) {
    const fresh = list.filter((t) => now - t < WINDOW);
    if (fresh.length === 0) attempts.delete(ip);
    else attempts.set(ip, fresh);
  }
  while (attempts.size > MAX_ATTEMPT_IPS) {
    attempts.delete(attempts.keys().next().value);
  }
}

function pruneSessions(now) {
  for (const [token, s] of sessions) {
    if (now > s.exp) sessions.delete(token);
  }
  while (sessions.size > MAX_SESSIONS) {
    sessions.delete(sessions.keys().next().value);
  }
}

function rateLimited(ip) {
  const now = Date.now();
  const list = (attempts.get(ip) || []).filter((t) => now - t < WINDOW);
  if (list.length === 0) attempts.delete(ip);
  else attempts.set(ip, list);
  return list.length >= MAX_ATTEMPTS;
}

function recordAttempt(ip) {
  const now = Date.now();
  if (attempts.size > 100) pruneAttempts(now);
  const list = (attempts.get(ip) || []).filter((t) => now - t < WINDOW);
  list.push(now);
  attempts.set(ip, list);
}

function clearAttempts(ip) {
  attempts.delete(ip);
}

function rateLimitStatus(ip) {
  const now = Date.now();
  const list = (attempts.get(ip) || []).filter((t) => now - t < WINDOW);
  return { remaining: Math.max(0, MAX_ATTEMPTS - list.length) };
}

function isLoopback(req) {
  const addr = (req.socket && req.socket.remoteAddress) || req.ip || '';
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function verifySetupToken(candidate) {
  if (typeof candidate !== 'string' || !candidate) return false;
  const a = Buffer.from(candidate);
  const b = Buffer.from(setupToken);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ---- session helpers ----

function createSession(res) {
  const now = Date.now();
  if (sessions.size >= MAX_SESSIONS) pruneSessions(now);
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, { exp: now + SESSION_TTL });
  res.setHeader('Set-Cookie',
    COOKIE + '=' + token + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' + Math.floor(SESSION_TTL / 1000));
}

function destroySession(req, res) {
  const cookies = parseCookies(req);
  if (cookies[COOKIE]) sessions.delete(cookies[COOKIE]);
  res.setHeader('Set-Cookie', COOKIE + '=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0');
}

function isAuthed(req) {
  const cookies = parseCookies(req);
  const token = cookies[COOKIE];
  if (!token) return false;
  const s = sessions.get(token);
  if (!s) return false;
  if (Date.now() > s.exp) { sessions.delete(token); return false; }
  return true;
}

function needsSetup() {
  return !config.get().passwordHash;
}

// Middleware factory for the host-only API routes.
function requireHost(req, res, next) {
  if (isAuthed(req)) return next();
  res.status(401).json({ error: 'Host login required' });
}

module.exports = {
  COOKIE,
  setupToken,
  isLoopback,
  verifySetupToken,
  hashPassword,
  verifyPassword,
  parseCookies,
  rateLimited,
  recordAttempt,
  clearAttempts,
  rateLimitStatus,
  createSession,
  destroySession,
  isAuthed,
  needsSetup,
  requireHost
};
