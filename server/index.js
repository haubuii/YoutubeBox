/**
 * YoutubeBox Zero-DB & Ultra-Fast Server (Express REST + Native WebSocket Hub)
 * - Port 3001 (0.0.0.0 for LAN Phone <-> PC discovery)
 * - Zero Supabase / Zero PostgreSQL / Zero Google API Key
 */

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
const { attachWebSocketHub, getActiveRoomsSummary } = require('./wsHub');
const {
  getAuthStatus,
  startGoogleDeviceSignIn,
  signOutGoogleAccount,
  getRadioUpNext,
  getRecommendationsFeed,
  getGoogleAccountPlaylists,
  getGooglePlaylistTracks,
} = require('./youtubeAccountService');

const DEFAULT_PORT = Number(process.env.PORT) || 3001;

function createApp() {
  const app = express();

  app.use(
    cors({
      origin: '*',
      methods: ['GET', 'POST', 'PUT', 'HEAD', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Range'],
      exposedHeaders: ['Content-Range', 'Content-Length', 'Accept-Ranges', 'Content-Type'],
    })
  );
  app.use(express.json({ limit: '1mb' }));

  // 1. Health & Engine Telemetry
  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      version: '2.3.0',
      remoteMirror: true,
      architecture: 'zero-db-ultrafast',
      engine: 'innertube+youtubei.js+ytdlp-fallback',
      wsPath: '/ws',
      activeRooms: getActiveRoomsSummary().length,
      ...getEngineStats(),
    });
  });

  // 2. Active LAN Pairing Rooms (for 1-tap connect from Phone to PC)
  app.get('/api/rooms', (_req, res) => {
    res.json({ rooms: getActiveRoomsSummary() });
  });

  // 3. Ultra-Fast Search (~120ms InnerTube)
  app.get('/api/search', async (req, res) => {
    const query = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const limit = Math.min(30, Math.max(1, parseInt(String(req.query.limit || '18'), 10) || 18));

    if (!query) {
      return res.status(400).json({ error: 'Query parameter "q" is required' });
    }

    const startedAt = Date.now();
    try {
      const result = await searchTracks(query, limit);
      return res.json({
        tracks: result.tracks,
        source: result.source,
        cached: result.cached,
        elapsedMs: Date.now() - startedAt,
      });
    } catch (err) {
      return res.status(500).json({
        error: 'Search failed',
        details: err.message,
      });
    }
  });

  // 4. Single Track Metadata
  app.get('/api/track/:videoId', async (req, res) => {
    const videoId = String(req.params.videoId || '').trim();
    if (!VIDEO_ID_REGEX.test(videoId)) {
      return res.status(400).json({ error: 'Invalid 11-character videoId' });
    }

    try {
      const track = await getTrackMetadata(videoId);
      if (!track) {
        return res.status(404).json({ error: 'Track unavailable' });
      }
      return res.json({ track });
    } catch (err) {
      return res.status(500).json({ error: 'Metadata lookup failed', details: err.message });
    }
  });

  // 5. Public YouTube Playlist Import (~150ms InnerTube Browse)
  app.post('/api/playlist/import', async (req, res) => {
    const rawUrl = req.body?.playlistUrl || req.body?.url || '';
    const startedAt = Date.now();
    try {
      const imported = await importPlaylist(rawUrl);
      return res.json({
        ...imported,
        elapsedMs: Date.now() - startedAt,
      });
    } catch (err) {
      const status = err.message.includes('Invalid') ? 400 : 500;
      return res.status(status).json({
        error: err.message || 'Playlist import failed',
      });
    }
  });

  // 6. Resolve / Pre-warm Audio Stream Info
  app.get('/api/stream', async (req, res) => {
    const videoId = String(req.query.videoId || '').trim();
    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
    const isPrewarm = req.query.prewarm === '1' || req.query.prewarm === 'true';

    if (!VIDEO_ID_REGEX.test(videoId)) {
      return res.status(400).json({ error: 'Invalid 11-character videoId' });
    }

    if (isPrewarm) {
      resolveStreamInfo(videoId, forceRefresh).catch(() => {});
      return res.json({ status: 'prewarming', videoId });
    }

    const startedAt = Date.now();
    try {
      const info = await resolveStreamInfo(videoId, forceRefresh);
      const baseUrl = `${req.protocol}://${req.get('host')}`;
      return res.json({
        videoId,
        streamUrl: `${baseUrl}/api/stream/${encodeURIComponent(videoId)}.m4a`,
        mimeType: info.mimeType,
        source: info.source,
        expiresAt: info.expiresAt,
        elapsedMs: Date.now() - startedAt,
      });
    } catch (err) {
      return res.status(500).json({ error: 'Stream extraction failed', details: err.message });
    }
  });

  // 7. RFC 7233 HTTP 206 Range Audio Proxy (supports both /api/stream/:id.m4a for iOS AVURLAsset and /api/stream/proxy?videoId=:id)
  async function handleAudioProxyRequest(req, res, videoId, forceRefresh) {
    if (!VIDEO_ID_REGEX.test(videoId)) {
      return res.status(400).json({ error: 'Invalid 11-character videoId' });
    }

    try {
      const info = await resolveStreamInfo(videoId, forceRefresh);
      pipeUpstreamAudio(
        req,
        res,
        info.directUrl,
        info.mimeType,
        info.upstreamHeaders,
        async () => {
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

  // 7b. Ultra-lightweight In-Memory Silent 16-bit PCM WAV Stream for iOS Dynamic Island & Lock Screen Remote Mirroring
  function buildWavHeader(dataByteLength, sampleRate = 8000) {
    const header = Buffer.alloc(44);
    header.write('RIFF', 0, 'ascii');
    header.writeUInt32LE(36 + dataByteLength, 4);
    header.write('WAVE', 8, 'ascii');
    header.write('fmt ', 12, 'ascii');
    header.writeUInt32LE(16, 16); // PCM fmt chunk size
    header.writeUInt16LE(1, 20); // AudioFormat = 1 (Linear PCM)
    header.writeUInt16LE(1, 22); // NumChannels = 1 (Mono)
    header.writeUInt32LE(sampleRate, 24);
    header.writeUInt32LE(sampleRate * 2, 28); // ByteRate = SampleRate * Channels * 2
    header.writeUInt16LE(2, 32); // BlockAlign = 2 bytes
    header.writeUInt16LE(16, 34); // BitsPerSample = 16-bit signed (0x0000 = pure silence)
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

  // 8. Zero-DB Library REST Sync Endpoints (Playlists & Liked Songs per Room)
  app.get('/api/library/:roomCode', (req, res) => {
    const code = sanitizeRoomCode(req.params.roomCode);
    res.json({ roomCode: code, library: getLibrary(code) });
  });

  app.put('/api/library/:roomCode', (req, res) => {
    const code = sanitizeRoomCode(req.params.roomCode);
    const saved = saveLibrary(code, req.body?.library || req.body);
    res.json({ roomCode: code, library: saved });
  });

  // 9. Google / YouTube Account OAuth2 (TV Device Code Flow: google.com/device)
  app.get('/api/auth/youtube/status', async (_req, res) => {
    try {
      const status = await getAuthStatus();
      res.json(status);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/auth/youtube/start', async (_req, res) => {
    try {
      const status = await startGoogleDeviceSignIn();
      res.json(status);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/auth/youtube/logout', async (_req, res) => {
    try {
      const status = await signOutGoogleAccount();
      res.json(status);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/auth/youtube/playlists', async (_req, res) => {
    try {
      const data = await getGoogleAccountPlaylists();
      res.json(data);
    } catch (err) {
      res.status(500).json({ error: 'Failed to load Google playlists', details: err.message });
    }
  });

  app.get('/api/auth/youtube/playlists/:browseId', async (req, res) => {
    try {
      const data = await getGooglePlaylistTracks(req.params.browseId);
      res.json(data);
    } catch (err) {
      res.status(500).json({ error: 'Failed to load playlist tracks', details: err.message });
    }
  });

  // 10. Personalized YouTube Recommendations & Infinite Autoplay Radio
  app.get('/api/recommendations', async (req, res) => {
    const seedVideoId =
      typeof req.query.seedVideoId === 'string' ? req.query.seedVideoId.trim() : null;
    try {
      const feed = await getRecommendationsFeed(seedVideoId);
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
      const radio = await getRadioUpNext(videoId, excludeIds, limit);
      res.json(radio);
    } catch (err) {
      res.status(500).json({ error: 'Radio fetch failed', details: err.message });
    }
  });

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
    console.log(`[YoutubeBox Zero-DB Server] HTTP + WebSocket listening on http://0.0.0.0:${port}`);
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
