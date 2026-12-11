/**
 * YoutubeBox Zero-DB & Ultra-Fast Multi-User Server (Express REST + Native WebSocket Hub)
 * - Multi-User Isolated Google Account Sessions (`X-YB-Session`) & Auto-Paired Personal Rooms
 * - Guest Jam 6-digit Room Invites + Same-Router LAN Discovery
 * - Single-port Production Web Static Serving (`dist/`) + Dynamic LAN IP / `.local` Discovery
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const express = require('express');
const cors = require('cors');
const {
  VIDEO_ID_REGEX,
  searchTracks,
  getTrackMetadata,
  importPlaylist,
  resolveStreamInfo,
  pipeUpstreamAudio,
  getEngineStats,
} = require('./youtubeEngine');
const { getLibrary, saveLibrary, sanitizeRoomCode } = require('./libraryStore');
const {
  extractRequestIp,
  attachWebSocketHub,
  getActiveRoomsSummary,
} = require('./wsHub');
const {
  sanitizeSessionId,
  getAuthStatus,
  startGoogleDeviceSignIn,
  signOutGoogleAccount,
  getRadioUpNext,
  getRecommendationsFeed,
  getGoogleAccountPlaylists,
  getGooglePlaylistTracks,
} = require('./youtubeAccountService');

const DEFAULT_PORT = Number(process.env.PORT) || 3001;
const WEB_DIST_DIR = path.resolve(__dirname, '..', 'dist');
const iosHlsStore = new Map();
const IOS_HLS_TTL_MS = 6 * 3600 * 1000;

function extractSessionId(req) {
  const headerVal = req.headers['x-yb-session'];
  if (typeof headerVal === 'string' && headerVal.trim()) {
    return sanitizeSessionId(headerVal);
  }
  if (typeof req.query?.sessionId === 'string' && req.query.sessionId.trim()) {
    return sanitizeSessionId(req.query.sessionId);
  }
  return sanitizeSessionId('');
}

function getDynamicLanEndpoints(port = DEFAULT_PORT) {
  const urls = [];
  const hostname = os.hostname();
  if (hostname) {
    urls.push(`http://${hostname.toLowerCase()}.local:${port}`);
  }
  const nets = os.networkInterfaces();
  for (const list of Object.values(nets)) {
    for (const iface of list || []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        urls.push(`http://${iface.address}:${port}`);
      }
    }
  }
  return urls;
}

function createApp() {
  const app = express();

  app.use(
    cors({
      origin: '*',
      methods: ['GET', 'POST', 'PUT', 'HEAD', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Range', 'X-YB-Session'],
      exposedHeaders: ['Content-Range', 'Content-Length', 'Accept-Ranges', 'Content-Type'],
    })
  );
  app.use(express.json({ limit: '1mb' }));

  // 1. Health & Engine Telemetry (includes dynamic LAN & mDNS `.local` URLs)
  app.get('/api/health', (req, res) => {
    const clientIp = extractRequestIp(req);
    res.json({
      status: 'ok',
      version: '3.0.0',
      multiUser: true,
      remoteMirror: true,
      architecture: 'zero-db-ultrafast',
      engine: 'innertube+youtubei.js+ytdlp-fallback',
      wsPath: '/ws',
      lanUrls: getDynamicLanEndpoints(DEFAULT_PORT),
      activeRooms: getActiveRoomsSummary(clientIp).length,
      ...getEngineStats(),
    });
  });

  // 2. Active LAN Pairing Rooms (Scoped to same LAN / Router WAN IP for privacy)
  app.get('/api/rooms', (req, res) => {
    const clientIp = extractRequestIp(req);
    res.json({ rooms: getActiveRoomsSummary(clientIp) });
  });

  app.get('/api/yt-visitor', async (_req, res) => {
    try {
      const swRes = await fetch('https://www.youtube.com/sw.js_data');
      const swText = await swRes.text();
      const match = swText.match(/"(Cg[a-zA-Z0-9_%-]+)"/);
      res.json({ visitorData: match?.[1] || null });
    } catch {
      res.json({ visitorData: null });
    }
  });

  app.post('/api/client-diag', (req, res) => {
    res.json({ ok: true });
  });

  // 3. Ultra-Fast Search (~120ms InnerTube)
  app.get('/api/search', async (req, res) => {
    const query = String(req.query.q || '').trim();
    const limit = Math.min(30, Math.max(1, parseInt(String(req.query.limit || '18'), 10) || 18));

    if (!query) {
      return res.json({ tracks: [], source: 'empty', elapsedMs: 0, cached: true });
    }

    const started = Date.now();
    try {
      const result = await searchTracks(query, limit);
      res.json({
        tracks: result.tracks,
        source: result.source,
        cached: result.cached,
        elapsedMs: Date.now() - started,
      });
    } catch (err) {
      res.status(500).json({ error: 'Search failed', details: err.message });
    }
  });

  // 4. Single Track Metadata Lookup
  app.get('/api/track/:videoId', async (req, res) => {
    const videoId = String(req.params.videoId || '').trim();
    if (!VIDEO_ID_REGEX.test(videoId)) {
      return res.status(400).json({ error: 'Invalid 11-character YouTube videoId' });
    }

    try {
      const track = await getTrackMetadata(videoId);
      if (!track) {
        return res.status(404).json({ error: 'Track not found' });
      }
      res.json({ track });
    } catch (err) {
      res.status(500).json({ error: 'Track lookup failed', details: err.message });
    }
  });

  // 5. YouTube Playlist Fast Importer
  app.post('/api/playlist/import', async (req, res) => {
    const playlistUrl = String(req.body?.playlistUrl || req.body?.url || '').trim();
    if (!playlistUrl) {
      return res.status(400).json({ error: 'Missing playlistUrl' });
    }

    const started = Date.now();
    try {
      const result = await importPlaylist(playlistUrl);
      res.json({
        ...result,
        elapsedMs: Date.now() - started,
      });
    } catch (err) {
      res.status(400).json({ error: err.message || 'Playlist import failed' });
    }
  });

  // 6. Stream Warmup & Direct Metadata Check
  app.get('/api/stream', async (req, res) => {
    const videoId = String(req.query.videoId || '').trim();
    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';

    if (!VIDEO_ID_REGEX.test(videoId)) {
      return res.status(400).json({ error: 'Invalid 11-character YouTube videoId' });
    }

    const started = Date.now();
    try {
      const streamInfo = await resolveStreamInfo(videoId, forceRefresh);
      res.json({
        videoId,
        proxyPath: `/api/stream/${encodeURIComponent(videoId)}.m4a`,
        mimeType: streamInfo.mimeType,
        source: streamInfo.source,
        cached: streamInfo.cached,
        elapsedMs: Date.now() - started,
      });
    } catch (err) {
      res.status(500).json({ error: 'Failed to resolve audio stream', details: err.message });
    }
  });

  // 7. Byte-Range Audio Stream Proxy (Fallback for restricted tracks & Mobile Safari background)
  async function handleAudioProxyRequest(req, res, videoId, forceRefresh) {
    if (!VIDEO_ID_REGEX.test(videoId)) {
      return res.status(400).json({ error: 'Invalid 11-character YouTube videoId' });
    }

    try {
      let info = await resolveStreamInfo(videoId, forceRefresh);

      pipeUpstreamAudio(
        req,
        res,
        info.directUrl,
        info.mimeType,
        info.upstreamHeaders,
        async (_statusCode) => {
          try {
            const fresh = await resolveStreamInfo(videoId, true);
            pipeUpstreamAudio(
              req,
              res,
              fresh.directUrl,
              fresh.mimeType,
              fresh.upstreamHeaders,
              null
            );
          } catch (retryErr) {
            if (!res.headersSent) {
              res
                .status(502)
                .json({ error: 'Stream refresh failed', details: retryErr.message });
            }
          }
        }
      );
    } catch (err) {
      if (!res.headersSent) {
        res.status(500).json({ error: 'Stream proxy error', details: err.message });
      }
    }
  }

  // 7b. Ultra-lightweight In-Memory Silent 16-bit PCM WAV Stream for iOS Dynamic Island Remote Mirroring
  function buildWavHeader(dataByteLength, sampleRate = 8000) {
    const header = Buffer.alloc(44);
    header.write('RIFF', 0, 'ascii');
    header.writeUInt32LE(36 + dataByteLength, 4);
    header.write('WAVE', 8, 'ascii');
    header.write('fmt ', 12, 'ascii');
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(1, 22);
    header.writeUInt32LE(sampleRate, 24);
    header.writeUInt32LE(sampleRate * 2, 28);
    header.writeUInt16LE(2, 32);
    header.writeUInt16LE(16, 34);
    header.write('data', 36, 'ascii');
    header.writeUInt32LE(dataByteLength, 40);
    return header;
  }

  const ZERO_PCM_CHUNK = Buffer.alloc(32768, 0);

  app.all('/api/stream/remote-mirror/:mirrorFile', (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return res.status(405).end();
    }

    const rawDur = parseInt(String(req.query.duration || '240'), 10);
    const durationSec = Math.min(14400, Math.max(8, Number.isFinite(rawDur) ? rawDur : 240));
    const sampleRate = 8000;
    const dataSize = durationSec * sampleRate * 2;
    const totalSize = 44 + dataSize;
    const wavHeader = buildWavHeader(dataSize, sampleRate);

    let start = 0;
    let end = totalSize - 1;
    let isPartial = false;

    if (typeof req.headers.range === 'string') {
      const m = req.headers.range.match(/bytes=(\d+)-(\d*)/);
      if (m) {
        start = Math.min(totalSize - 1, parseInt(m[1], 10) || 0);
        end = m[2] ? Math.min(totalSize - 1, parseInt(m[2], 10)) : totalSize - 1;
        if (end < start) end = start;
        isPartial = true;
      }
    }

    const contentLength = end - start + 1;
    res.status(isPartial ? 206 : 200);
    res.setHeader('Content-Type', 'audio/wav');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Length', String(contentLength));
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (isPartial) {
      res.setHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`);
    }

    if (req.method === 'HEAD') {
      return res.end();
    }

    let cursor = start;
    function pumpSilence() {
      while (cursor <= end) {
        if (cursor < 44) {
          const headerSliceEnd = Math.min(44, end + 1);
          const slice = wavHeader.subarray(cursor, headerSliceEnd);
          cursor = headerSliceEnd;
          if (!res.write(slice)) {
            res.once('drain', pumpSilence);
            return;
          }
        } else {
          const remaining = end - cursor + 1;
          const chunkLen = Math.min(ZERO_PCM_CHUNK.length, remaining);
          const slice =
            chunkLen === ZERO_PCM_CHUNK.length
              ? ZERO_PCM_CHUNK
              : ZERO_PCM_CHUNK.subarray(0, chunkLen);
          cursor += chunkLen;
          if (!res.write(slice)) {
            res.once('drain', pumpSilence);
            return;
          }
        }
      }
      res.end();
    }

    pumpSilence();
  });

  // 7b. iOS Native AVPlayer fMP4 HLS Manifest Relay (`/api/stream/ios-hls` & `/api/stream/ios-hls/:sessionId/:hlsFile`)
  app.post('/api/stream/ios-hls', (req, res) => {
    const sessionId = extractSessionId(req);
    const videoId = String(req.body?.videoId || '').trim();
    const m3u8 = typeof req.body?.m3u8 === 'string' ? req.body.m3u8 : '';
    if (!VIDEO_ID_REGEX.test(videoId)) {
      return res.status(400).json({ error: 'Invalid 11-character videoId' });
    }
    if (!m3u8.startsWith('#EXTM3U') || m3u8.length > 350000) {
      return res.status(400).json({ error: 'Invalid HLS m3u8 manifest payload' });
    }
    const now = Date.now();
    for (const [k, entry] of iosHlsStore.entries()) {
      if (now - entry.updatedAt > IOS_HLS_TTL_MS) {
        iosHlsStore.delete(k);
      }
    }
    iosHlsStore.set(`${sessionId}:${videoId}`, { m3u8, updatedAt: now });
    res.json({
      ok: true,
      hlsPath: `/api/stream/ios-hls/${encodeURIComponent(sessionId)}/${encodeURIComponent(videoId)}.m3u8`,
    });
  });

  app.all('/api/stream/ios-hls/:sessionId/:hlsFile', (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return res.status(405).end();
    }
    const sid = sanitizeSessionId(String(req.params.sessionId || ''));
    const vid = String(req.params.hlsFile || '').trim().replace(/\.m3u8$/i, '');
    if (!VIDEO_ID_REGEX.test(vid)) {
      return res.status(400).type('text/plain').send('Invalid videoId');
    }
    const entry = iosHlsStore.get(`${sid}:${vid}`);
    if (!entry || Date.now() - entry.updatedAt > IOS_HLS_TTL_MS) {
      if (entry) iosHlsStore.delete(`${sid}:${vid}`);
      return res.status(404).type('text/plain').send('Not found');
    }
    res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'HEAD') {
      return res.status(200).end();
    }
    return res.status(200).send(entry.m3u8);
  });

  app.get('/api/stream/proxy', (req, res) => {
    const videoId = String(req.query.videoId || '').trim();
    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
    handleAudioProxyRequest(req, res, videoId, forceRefresh);
  });

  app.all('/api/stream/:mediaFile', (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return res.status(405).end();
    }
    const rawFile = String(req.params.mediaFile || '').trim();
    const videoId = rawFile.replace(/\.(m4a|mp4|webm)$/i, '');
    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
    handleAudioProxyRequest(req, res, videoId, forceRefresh);
  });

  // 8. Zero-DB Library REST Sync Endpoints (Supports both 6-digit & Personal Account Room IDs)
  app.get('/api/library/:roomCode', (req, res) => {
    const code = sanitizeRoomCode(req.params.roomCode);
    res.json({ roomCode: code, library: getLibrary(code) });
  });

  app.put('/api/library/:roomCode', (req, res) => {
    const code = sanitizeRoomCode(req.params.roomCode);
    const saved = saveLibrary(code, req.body?.library || req.body);
    res.json({ roomCode: code, library: saved });
  });

  // 9. Multi-User Isolated Google / YouTube Account OAuth2 (`X-YB-Session`)
  app.get('/api/auth/youtube/status', async (req, res) => {
    try {
      const sessionId = extractSessionId(req);
      const clientIp = extractRequestIp(req);
      const status = await getAuthStatus(sessionId, clientIp);
      res.json(status);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/auth/youtube/start', async (req, res) => {
    try {
      const sessionId = extractSessionId(req);
      const clientIp = extractRequestIp(req);
      const status = await startGoogleDeviceSignIn(sessionId, clientIp);
      res.json(status);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/auth/youtube/logout', async (req, res) => {
    try {
      const sessionId = extractSessionId(req);
      const status = await signOutGoogleAccount(sessionId);
      res.json(status);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/auth/youtube/playlists', async (req, res) => {
    try {
      const sessionId = extractSessionId(req);
      const clientIp = extractRequestIp(req);
      const data = await getGoogleAccountPlaylists(sessionId, clientIp);
      res.json(data);
    } catch (err) {
      res.status(500).json({ error: 'Failed to load Google playlists', details: err.message });
    }
  });

  app.get('/api/auth/youtube/playlists/:browseId', async (req, res) => {
    try {
      const sessionId = extractSessionId(req);
      const clientIp = extractRequestIp(req);
      const data = await getGooglePlaylistTracks(req.params.browseId, 10, sessionId, clientIp);
      res.json(data);
    } catch (err) {
      res.status(500).json({ error: 'Failed to load playlist tracks', details: err.message });
    }
  });

  // 10. Multi-User Personalized YouTube Recommendations & Infinite Autoplay Radio
  app.get('/api/recommendations', async (req, res) => {
    const seedVideoId =
      typeof req.query.seedVideoId === 'string' ? req.query.seedVideoId.trim() : null;
    try {
      const sessionId = extractSessionId(req);
      const clientIp = extractRequestIp(req);
      const feed = await getRecommendationsFeed(seedVideoId, sessionId, clientIp);
      res.json(feed);
    } catch (err) {
      res.status(500).json({ error: 'Recommendations failed', details: err.message });
    }
  });

  app.get('/api/radio', async (req, res) => {
    const videoId = String(req.query.videoId || '').trim();
    const excludeRaw = typeof req.query.exclude === 'string' ? req.query.exclude : '';
    const excludeIds = excludeRaw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const limit = Math.min(30, Math.max(1, parseInt(String(req.query.limit || '15'), 10) || 15));

    if (!VIDEO_ID_REGEX.test(videoId)) {
      return res.status(400).json({ error: 'Invalid 11-character videoId' });
    }

    try {
      const sessionId = extractSessionId(req);
      const radio = await getRadioUpNext(videoId, excludeIds, limit, sessionId);
      res.json(radio);
    } catch (err) {
      res.status(500).json({ error: 'Radio fetch failed', details: err.message });
    }
  });

  // 11. Single-Port Production Web App Hosting (Serves `dist/` when built via `npx expo export -p web`)
  if (fs.existsSync(path.join(WEB_DIST_DIR, 'index.html'))) {
    app.use(express.static(WEB_DIST_DIR));
    app.get(/^(?!\/api\/|\/ws).*/, (_req, res) => {
      res.sendFile(path.join(WEB_DIST_DIR, 'index.html'));
    });
  }

  return app;
}

function startServer(port = DEFAULT_PORT, silentIfInUse = false) {
  const app = createApp();
  const server = http.createServer(app);
  attachWebSocketHub(server);

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE' && silentIfInUse) {
      return;
    }
    console.error(`[YoutubeBox Server] Error on port ${port}:`, err.message);
  });

  server.listen(port, '0.0.0.0', () => {
    const endpoints = getDynamicLanEndpoints(port);
    console.log(`[YoutubeBox v3 Multi-User Server] Listening on http://localhost:${port}`);
    if (endpoints.length > 0) {
      console.log(`[YoutubeBox LAN / Wi-Fi] ${endpoints.join('  |  ')}`);
    }
  });

  return { app, server };
}

if (require.main === module) {
  startServer(DEFAULT_PORT, false);
}

module.exports = {
  createApp,
  startServer,
};
