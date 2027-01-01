'use strict';

/* FilesFlix host panel: first-run setup, login, media directory picker,
 * live system status, activity log. Talks only to /api/host/*. */

(() => {
  const $ = (id) => document.getElementById(id);

  const gate = $('gate');
  const gateTitle = $('gateTitle');
  const gateBtn = $('gateBtn');
  const gateErr = $('gateErr');
  const setupTokenInput = $('setupToken');

  let statTimer = null;

  function note(el, text, isErr) {
    el.textContent = text || '';
    el.classList.toggle('err', !!isErr);
  }

  // ---------- boot ----------

  async function boot() {
    const res = await fetch('/api/host/session');
    if (!res.ok) throw new Error('session-failed');
    const s = await res.json();
    if (s.authed) {
      authenticated(true);
    } else if (s.needsSetup) {
      gateTitle.textContent = 'Create the host password';
      $('pw').autocomplete = 'new-password';
      $('pw').placeholder = 'Choose a password (min 8 characters)';
      if (setupTokenInput) setupTokenInput.hidden = !!s.setupAllowed;
      gateBtn.textContent = 'Create password';
      gate.hidden = false;
    } else {
      gateTitle.textContent = 'Host login';
      $('pw').placeholder = 'Password';
      if (setupTokenInput) setupTokenInput.hidden = true;
      gateBtn.textContent = 'Log in';
      gate.hidden = false;
    }
  }

  async function gateGo() {
    if (gateBtn.disabled) return;
    const password = $('pw').value;
    if (!password) { note(gateErr, 'Enter a password first.', true); return; }
    note(gateErr);
    gateBtn.disabled = true;
    try {
      // Decide setup vs login by re-reading state.
      const sr = await fetch('/api/host/session');
      if (!sr.ok) { note(gateErr, 'Cannot reach the FilesFlix server.', true); return; }
      const s = await sr.json();
      const url = s.needsSetup ? '/api/host/setup' : '/api/host/login';
      const payload = { password };
      if (s.needsSetup && setupTokenInput && setupTokenInput.value.trim()) {
        payload.setupToken = setupTokenInput.value.trim();
      }
      const r2 = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const body = await r2.json().catch(() => ({}));
      if (!r2.ok) {
        note(gateErr, body.error || 'Login failed', true);
        return;
      }
      authenticated(true);
    } catch (_) {
      note(gateErr, 'Cannot reach the FilesFlix server.', true);
    } finally {
      gateBtn.disabled = false;
    }
  }

  function authenticated(on) {
    gate.hidden = on;
    ['panelLibrary', 'panelSystem', 'panelLogs'].forEach((id) => ($(id).hidden = !on));
    $('logoutBtn').hidden = !on;
    clearInterval(statTimer);
    statTimer = null;
    if (on) {
      loadPanel();
      loadRoots();
      loadLogs();
      statTimer = setInterval(loadStats, 3000);
      loadStats();
    }
  }

  async function loadPanel() {
    const res = await fetch('/api/host/panel');
    if (res.status === 401) { authenticated(false); return; }
    if (!res.ok) return;
    const panel = await res.json();
    $('mediaDir').value = panel.mediaDir || '';
    $('stFfmpeg').textContent = ffLabel(panel.ffmpeg);
    $('stFfmpeg').className = 'v' + (panel.ffmpeg.ffmpeg ? '' : ' danger');
    $('ffmpegHint').textContent = ffHint(panel.ffmpeg);
  }

  function ffLabel(ff) {
    if (ff.ffmpeg && ff.ffprobe) return '✓ installed';
    if (ff.ffmpeg) return 'ffprobe missing';
    return '✗ not found';
  }

  function ffHint(ff) {
    if (ff.ffmpeg && ff.ffprobe) {
      return 'With FFmpeg on PATH, FilesFlix generates video thumbnails, seek-preview sprites, subtitle tracks and audio-track metadata. It also uses hardware acceleration when available.';
    }
    return 'FFmpeg/ffprobe were not found. Everything still works for direct streaming and browsing — you just lose HLS transcoding, video thumbnails, seek previews and subtitle extraction. Install FFmpeg (Windows: `winget install Gyan.FFmpeg`, Linux: `sudo apt install ffmpeg`) on PATH, or set FFMPEG_PATH/FFPROBE_PATH and restart the server.';
  }

  async function loadRoots() {
    try {
      const res = await fetch('/api/host/roots');
      if (res.status === 401) { authenticated(false); return; }
      if (!res.ok) return;
      const data = await res.json();
      const dl = $('rootSuggestions');
      dl.textContent = '';
      for (const r of data.roots || []) {
        const o = document.createElement('option');
        o.value = r;
        dl.appendChild(o);
      }
    } catch (_) { /* suggestions are nice-to-have */ }
  }

  async function saveDir() {
    note($('libMsg'));
    try {
      const res = await fetch('/api/host/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mediaDir: $('mediaDir').value })
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        note($('libMsg'), body.error || 'Could not save', true);
        return;
      }
      note($('libMsg'), 'Saved. Clients now browse ' + body.mediaDir);
      loadLogs();
    } catch (e) {
      note($('libMsg'), e.message, true);
    }
  }

  async function loadStats() {
    try {
      const res = await fetch('/api/host/system');
      if (res.status === 401) { authenticated(false); return; }
      if (!res.ok) return;
      const s = await res.json();
      $('stCpu').textContent = s.cpuPercent == null ? 'n/a' : s.cpuPercent.toFixed(1) + ' %';
      $('stMem').textContent = (s.memUsedPercent).toFixed(0) + ' % used (' + fmtBytes(s.memTotal - s.memFree) + ' / ' + fmtBytes(s.memTotal) + ')';
      $('stDisk').textContent = s.disk ? (s.disk.usedPercent).toFixed(1) + ' % used (' + fmtBytes(s.disk.used) + ' / ' + fmtBytes(s.disk.total) + ')' : 'n/a';
      const up = s.uptimeSec;
      const days = Math.floor(up / 86400);
      const hrs = Math.floor((up % 86400) / 3600);
      const mins = Math.floor((up % 3600) / 60);
      $('stUpt').textContent = (days ? days + 'd ' : '') + hrs + 'h ' + mins + 'm';
      $('stNode').textContent = s.node + ' · ' + s.platform;
      const port = window.location.port ? ':' + window.location.port : '';
      const lan = Array.isArray(s.lanIPs) && s.lanIPs.length
        ? s.lanIPs.map((ip) => ip + port).join(', ')
        : window.location.host;
      $('stLan').textContent = lan + ' (host: ' + s.hostname + ')';
    } catch (_) { /* transient */ }
  }

  async function loadLogs() {
    try {
      const res = await fetch('/api/host/logs?limit=120');
      if (res.status === 401) { authenticated(false); return; }
      if (!res.ok) return;
      const data = await res.json();
      const el = $('logList');
      el.textContent = '';
      for (const e of data.entries || []) {
        const line = document.createElement('div');
        const icon = { host_login: '🔓', host_login_failed: '⛔', set_media_dir: '📂', play_or_open: '▶', download: '⬇', subtitle_extract: '💬' }[e.event] || '·';
        line.innerHTML = icon + ' <b></b> — <span></span>';
        line.querySelector('b').textContent = e.event;
        const details = [
          new Date(e.ts).toLocaleString(),
          e.file,
          e.mediaDir,
          e.ip ? 'ip=' + e.ip : '',
          e.engine ? 'engine=' + e.engine : '',
          e.code != null ? 'code=' + e.code : '',
          e.err,
          e.message
        ].filter(Boolean).join(' · ');
        line.querySelector('span').textContent = details;
        el.appendChild(line);
      }
      if (!data.entries || !data.entries.length) {
        el.textContent = 'No activity yet.';
      }
    } catch (_) { /* transient */ }
  }

  function fmtBytes(n) {
    const u = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    return n.toFixed(n >= 10 || i === 0 ? 0 : 1) + ' ' + u[i];
  }

  async function scanLibrary() {
    const btn = $('scanBtn');
    const out = $('scanResult');
    if (!btn || !out || btn.disabled) return;
    btn.disabled = true;
    note(out, 'Scanning library…');
    try {
      const res = await fetch('/api/host/scan');
      if (res.status === 401) { authenticated(false); return; }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        note(out, data.error || 'Scan failed', true);
        return;
      }
      const c = data.counts || {};
      const parts = [
        `${data.totalFiles} files (${fmtBytes(data.totalBytes || 0)})`,
        c.video ? `${c.video} videos` : '',
        c.audio ? `${c.audio} audio` : '',
        c.image ? `${c.image} images` : '',
        c.doc ? `${c.doc} docs` : '',
        c.subtitle ? `${c.subtitle} subs` : '',
        data.truncated ? '(capped at scan limit)' : ''
      ].filter(Boolean);
      note(out, parts.join(' · '));
    } catch (_) {
      note(out, 'Could not reach the FilesFlix server.', true);
    } finally {
      btn.disabled = false;
    }
  }

  // ---------- events ----------

  gateBtn.addEventListener('click', gateGo);
  $('pw').addEventListener('keydown', (e) => { if (e.key === 'Enter') gateGo(); });
  $('saveDir').addEventListener('click', saveDir);
  if ($('scanBtn')) $('scanBtn').addEventListener('click', scanLibrary);
  $('logoutBtn').addEventListener('click', async () => {
    await fetch('/api/host/logout', { method: 'POST' });
    authenticated(false);
  });

  boot().catch(() => note(gateErr, 'Cannot reach the FilesFlix server.', true));
})();
