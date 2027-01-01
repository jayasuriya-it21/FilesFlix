'use strict';

const express = require('express');
const fsp = require('fs').promises;
const path = require('path');

const config = require('../config');
const auth = require('../auth');
const logger = require('../logger');
const system = require('../system');
const ffmpeg = require('../media/ffmpeg');

const router = express.Router();

// ---- session state (public: the host page must be able to ask) --------------

router.get('/host/session', (req, res) => {
  res.json({
    authed: auth.isAuthed(req),
    needsSetup: auth.needsSetup(),
    setupAllowed: auth.isLoopback(req),
    limit: auth.rateLimitStatus(req.ip || '?')
  });
});

// ---- first-run setup (public while no password exists yet) -------------------

router.post('/host/setup', async (req, res, next) => {
  try {
    const ip = req.ip || '?';
    if (auth.rateLimited(ip)) {
      return res.status(429).json({ error: 'Too many attempts. Try again in a few minutes.' });
    }
    if (!auth.needsSetup()) return res.status(400).json({ error: 'Setup already completed' });
    const { password, setupToken } = req.body || {};
    if (!auth.isLoopback(req) && !auth.verifySetupToken(setupToken)) {
      auth.recordAttempt(ip);
      return res.status(403).json({ error: 'First-run setup must be done from localhost or with the console setup token.' });
    }
    if (typeof password !== 'string' || password.length < 8) {
      return res.status(400).json({ error: 'Password must be at least 8 characters' });
    }
    config.set({ passwordHash: await auth.hashPassword(password) });
    auth.clearAttempts(ip);
    logger.log('host_setup', { ip });
    auth.createSession(res);
    res.json({ ok: true });
  } catch (e) { next(e); }
});

// ---- login / logout ----------------------------------------------------------

router.post('/host/login', async (req, res, next) => {
  try {
    const ip = req.ip || '?';
    if (auth.rateLimited(ip)) {
      return res.status(429).json({ error: 'Too many attempts. Try again in a few minutes.' });
    }
    const { password } = req.body || {};
    if (!auth.needsSetup() && typeof password === 'string' && await auth.verifyPassword(password, config.get().passwordHash)) {
      auth.clearAttempts(ip);
      auth.createSession(res);
      logger.log('host_login', { ip });
      return res.json({ ok: true });
    }
    auth.recordAttempt(ip);
    logger.log('host_login_failed', { ip });
    return res.status(401).json({ error: 'Wrong password' });
  } catch (e) { next(e); }
});

router.post('/host/logout', (req, res, next) => {
  try {
    auth.destroySession(req, res);
    logger.log('host_logout', {});
    res.json({ ok: true });
  } catch (e) { next(e); }
});

// ---- everything below requires a host session --------------------------------

router.use('/host', (req, res, next) => {
  if (req.path === '/login' || req.path === '/setup' || req.path === '/session') return next();
  return auth.requireHost(req, res, next);
});

// Host panel data
router.get('/host/panel', async (req, res, next) => {
  try {
    const cfg = config.get();
    const ff = ffmpeg.available();
    res.json({
      mediaDir: cfg.mediaDir,
      port: cfg.port,
      ffmpeg: ff,
      listURL: '/api/browse'
    });
  } catch (e) { next(e); }
});

router.patch('/host/settings', async (req, res, next) => {
  try {
    const { mediaDir } = req.body || {};
    if (typeof mediaDir !== 'string' || !mediaDir.trim()) {
      return res.status(400).json({ error: 'mediaDir is required' });
    }
    const p = path.resolve(mediaDir.trim());
    let st;
    try {
      st = await fsp.stat(p);
    } catch (_) {
      return res.status(400).json({ error: 'Path does not exist' });
    }
    if (!st.isDirectory()) {
      return res.status(400).json({ error: 'Not a directory' });
    }
    const realTarget = await fsp.realpath(p);
    const realData = await fsp.realpath(config.dataDir).catch(() => path.resolve(config.dataDir));
    const norm = (s) => (process.platform === 'win32' ? s.toLowerCase() : s);
    const t = norm(realTarget);
    const d = norm(realData);
    const dPrefix = d.endsWith(path.sep) ? d : d + path.sep;
    if (t === d || t.startsWith(dPrefix)) {
      return res.status(400).json({ error: 'Cannot expose the FilesFlix data directory' });
    }
    config.set({ mediaDir: realTarget });
    logger.log('set_media_dir', { mediaDir: realTarget });
    res.json({ ok: true, mediaDir: config.get().mediaDir });
  } catch (e) { next(e); }
});

router.get('/host/system', async (req, res, next) => {
  try {
    const stats = await system.stats();
    const ff = ffmpeg.available();
    res.json({ ...stats, ffmpeg: ff });
  } catch (e) { next(e); }
});

// Suggested roots for the path picker (Home, Downloads, drives, etc.).
router.get('/host/roots', async (req, res, next) => {
  try {
    res.json({ roots: await system.suggestedRoots() });
  } catch (e) { next(e); }
});

const types = require('../media/types');

const SKIP_SCAN_DIRS = new Set(['$RECYCLE.BIN', 'SYSTEM VOLUME INFORMATION']);
const MAX_SCAN_ENTRIES = 50000;
const MAX_SCAN_DEPTH = 10;

// Bounded recursive library summary (file counts by category + total bytes).
router.get('/host/scan', async (req, res, next) => {
  try {
    const mediaDir = config.get().mediaDir;
    if (!mediaDir) return res.status(400).json({ error: 'No media directory configured' });
    const rootReal = await fsp.realpath(mediaDir);
    const counts = { video: 0, audio: 0, image: 0, doc: 0, subtitle: 0, other: 0 };
    let totalFiles = 0;
    let totalBytes = 0;
    let scanned = 0;
    let truncated = false;

    const walk = async (abs, depth) => {
      if (scanned >= MAX_SCAN_ENTRIES || depth > MAX_SCAN_DEPTH) {
        truncated = true;
        return;
      }
      let dirents;
      try {
        dirents = await fsp.readdir(abs, { withFileTypes: true });
      } catch (_) {
        return;
      }
      for (const d of dirents) {
        if (scanned >= MAX_SCAN_ENTRIES) { truncated = true; return; }
        if (d.name.startsWith('.')) continue;
        if (d.isDirectory()) {
          if (SKIP_SCAN_DIRS.has(d.name.toUpperCase())) continue;
          scanned++;
          await walk(path.join(abs, d.name), depth + 1);
        } else if (d.isFile()) {
          const upper = d.name.toUpperCase();
          if (upper === 'DESKTOP.INI' || upper === 'THUMBS.DB') continue;
          scanned++;
          try {
            const st = await fsp.stat(path.join(abs, d.name));
            const cat = types.categorize(d.name);
            counts[cat] = (counts[cat] || 0) + 1;
            totalFiles++;
            totalBytes += st.size;
          } catch (_) { /* vanished mid-scan */ }
        }
      }
    };

    await walk(rootReal, 0);
    res.json({ totalFiles, totalBytes, counts, truncated });
  } catch (e) { next(e); }
});

// Recent activity log
router.get('/host/logs', (req, res) => {
  const limit = Math.min(500, Math.max(1, parseInt(req.query.limit, 10) || 100));
  res.json({ entries: logger.history(limit) });
});

module.exports = router;
