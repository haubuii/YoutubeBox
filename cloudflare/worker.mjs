/**
 * YoutubeBox v3 — Cloudflare Workers + SQLite Durable Objects Edge Backend
 * Custom Domain: https://ytb.impluto.cv  (WebSocket: wss://ytb.impluto.cv/ws)
 *
 * Architecture:
 * - Static Web SPA served at edge via Workers Static Assets (`env.ASSETS`)
 * - `YoutubeBoxRoomDO`: Per-room SQLite Durable Object with WebSocket Hibernation (<15ms Spotify Connect & Guest Jam)
 * - `YoutubeBoxSessionDO`: Per-session SQLite Durable Object for isolated Google TV OAuth2, Playlists & Recommendations
 * - `YoutubeBoxRegistryDO`: Sharded SQLite Durable Object for 6-digit Guest PIN -> Personal Room lookup & Same-Router LAN room discovery
 */

import { DurableObject } from 'cloudflare:workers';

const VIDEO_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;
const ACCOUNT_ROOM_REGEX = /^acct_[a-f0-9]{12,24}$/;

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Range, X-YB-Session',
  'Access-Control-Expose-Headers': 'Content-Range, Content-Length, Accept-Ranges, Content-Type',
};

const YT_WEB_CONTEXT = {
  client: {
    clientName: 'WEB',
    clientVersion: '2.20250215.01.00',
    hl: 'vi',
    gl: 'VN',
  },
};

const YT_REMIX_CONTEXT = {
  client: {
    clientName: 'WEB_REMIX',
    clientVersion: '1.20250219.01.00',
    hl: 'vi',
    gl: 'VN',
  },
};

const YT_TV_CONTEXT = {
  client: {
    clientName: 'TVHTML5',
    clientVersion: '7.20260311.12.00',
    hl: 'vi',
    gl: 'VN',
  },
};

const YT_IOS_CLIENT = {
  ua: 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)',
  context: {
    client: {
      clientName: 'IOS',
      clientVersion: '20.10.4',
      deviceMake: 'Apple',
      deviceModel: 'iPhone16,2',
      osName: 'iPhone',
      osVersion: '18.3.2.22D82',
      hl: 'vi',
      gl: 'VN',
    },
  },
};

const YT_VR_CLIENT = {
  ua: 'com.google.android.apps.youtube.vr.oculus/1.61.48 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip',
  context: {
    client: {
      clientName: 'ANDROID_VR',
      clientVersion: '1.61.48',
      deviceMake: 'Oculus',
      deviceModel: 'Quest 3',
      androidSdkVersion: 32,
      osName: 'Android',
      osVersion: '12L',
      hl: 'vi',
      gl: 'VN',
    },
  },
};

const TV_UA = 'Mozilla/5.0 (ChromiumStylePlatform) Cobalt/Version';
const WEB_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...CORS_HEADERS,
    },
  });
}

function sanitizeSessionId(raw) {
  const clean = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 72);
  return clean.length >= 8 ? clean : 'anon_default_session';
}

function sanitizeRoomCode(raw) {
  const trimmed = String(raw || '').trim();
  if (ACCOUNT_ROOM_REGEX.test(trimmed)) return trimmed;
  const digits = trimmed.replace(/\D/g, '');
  return digits.length === 6 ? digits : '000000';
}

function isPersonalAccountRoom(code) {
  return ACCOUNT_ROOM_REGEX.test(String(code || '').trim());
}

function extractClientIp(request) {
  return (
    request.headers.get('CF-Connecting-IP') ||
    request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() ||
    'local'
  );
}

function normalizeNetworkGroup(ip) {
  const clean = String(ip || '').trim().replace(/^::ffff:/i, '');
  if (!clean || clean === '127.0.0.1' || clean === '::1') return 'local';
  // Group IPv4 by full public router WAN IP (all devices on same Wi-Fi share exact WAN IP!)
  if (/^\d+\.\d+\.\d+\.\d+$/.test(clean)) return clean;
  // Group IPv6 by /64 prefix (all devices on same IPv6 router share the /64 prefix!)
  const v6Parts = clean.split(':');
  if (v6Parts.length >= 4) {
    return v6Parts.slice(0, 4).join(':').toLowerCase();
  }
  return clean.toLowerCase();
}

function extractSessionId(request, url) {
  return sanitizeSessionId(
    request.headers.get('X-YB-Session') || url.searchParams.get('sessionId') || ''
  );
}

async function sha256Hex(input) {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function deriveAccountRoomIdentity(identitySeed) {
  const hash = await sha256Hex(
    `youtubebox_v3_account:${String(identitySeed).toLowerCase().trim()}`
  );
  const accountId = hash.slice(0, 16);
  const personalRoomId = `acct_${accountId}`;
  const pinNum = 100000 + (parseInt(hash.slice(16, 24), 16) % 900000);
  const guestPin = String(pinNum);
  return { accountId, personalRoomId, guestPin };
}

function parseDurationText(rawText) {
  if (!rawText || typeof rawText !== 'string') return 0;
  const clean = rawText.trim();
  if (!/^\d+:\d{2}(:\d{2})?$/.test(clean)) return 0;
  const parts = clean.split(':').map(Number);
  if (parts.some((n) => Number.isNaN(n))) return 0;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

function normalizeTrack(track) {
  if (!track || !VIDEO_ID_REGEX.test(track.id)) return null;
  const title = String(track.title || '').trim();
  if (!title || title === '[Private video]' || title === '[Deleted video]') {
    return null;
  }
  return {
    id: track.id,
    title,
    artist: String(track.artist || 'YouTube Music').trim(),
    thumbnailUrl:
      track.thumbnailUrl && String(track.thumbnailUrl).startsWith('http')
        ? track.thumbnailUrl
        : `https://i.ytimg.com/vi/${track.id}/hqdefault.jpg`,
    durationSeconds: Math.max(0, Number(track.durationSeconds) || 0),
  };
}

// ============================================================================
// YOUTUBE INNERTUBE PARSERS (SEARCH, PLAYLISTS, TV TILES, WATCH-NEXT)
// ============================================================================
function extractTrackFromVideoRenderer(vr, fallbackArtist = 'YouTube Music') {
  if (!vr || typeof vr !== 'object') return null;
  const id = vr.videoId;
  if (!id || !VIDEO_ID_REGEX.test(id)) return null;

  const title =
    vr.title?.runs?.map((r) => r.text).join('') || vr.title?.simpleText || '';
  const artist =
    vr.ownerText?.runs?.[0]?.text ||
    vr.longBylineText?.runs?.[0]?.text ||
    vr.shortBylineText?.runs?.[0]?.text ||
    fallbackArtist;
  const durText =
    vr.lengthText?.simpleText || vr.lengthText?.runs?.[0]?.text || '';
  const thumbs = vr.thumbnail?.thumbnails || [];
  const thumb = thumbs.length > 0 ? thumbs[thumbs.length - 1]?.url : '';

  return normalizeTrack({
    id,
    title,
    artist,
    thumbnailUrl: thumb,
    durationSeconds: parseDurationText(durText),
  });
}

function extractTrackFromTvTile(tileObj) {
  const tr = tileObj?.tileRenderer || tileObj;
  if (!tr || typeof tr !== 'object') return null;
  if (tr.style === 'TILE_STYLE_YTLR_SHORTS') return null;
  if (tr.contentType && tr.contentType !== 'TILE_CONTENT_TYPE_VIDEO') return null;

  const videoId =
    tr?.onSelectCommand?.watchEndpoint?.videoId ||
    tr?.onSelectCommand?.reelWatchEndpoint?.videoId ||
    tr?.contentId ||
    '';
  if (!VIDEO_ID_REGEX.test(videoId)) return null;

  const meta = tr?.metadata?.tileMetadataRenderer;
  const title =
    meta?.title?.simpleText ||
    meta?.title?.runs?.map((r) => r.text).join('') ||
    '';
  if (!title) return null;

  const artist =
    meta?.lines?.[0]?.lineRenderer?.items?.[0]?.lineItemRenderer?.text?.simpleText ||
    meta?.lines?.[0]?.lineRenderer?.items?.[0]?.lineItemRenderer?.text?.runs?.[0]?.text ||
    'YouTube';

  let durationSeconds = 0;
  for (const ov of tr?.header?.tileHeaderRenderer?.thumbnailOverlays || []) {
    const timeText =
      ov?.thumbnailOverlayTimeStatusRenderer?.text?.simpleText ||
      ov?.thumbnailOverlayTimeStatusRenderer?.text?.runs?.[0]?.text ||
      '';
    const parsed = parseDurationText(timeText);
    if (parsed > 0) {
      durationSeconds = parsed;
      break;
    }
  }

  const thumbs = tr?.header?.tileHeaderRenderer?.thumbnail?.thumbnails || [];
  const thumbUrl = thumbs.length > 0 ? thumbs[thumbs.length - 1]?.url || '' : '';

  return normalizeTrack({
    id: videoId,
    title,
    artist,
    thumbnailUrl: thumbUrl,
    durationSeconds,
  });
}

function extractTrackFromMusicResponsiveItem(mri) {
  if (!mri || typeof mri !== 'object') return null;
  const videoId =
    mri?.playlistItemData?.videoId ||
    mri?.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer
      ?.playNavigationEndpoint?.watchEndpoint?.videoId ||
    '';
  if (!VIDEO_ID_REGEX.test(videoId)) return null;

  const cols = mri.flexColumns || [];
  const title =
    cols[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs
      ?.map((r) => r.text)
      .join('') || '';
  const subRuns =
    cols[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || [];
  const artist = subRuns[0]?.text || 'YouTube Music';
  let durationSeconds = 0;
  for (const r of subRuns) {
    const p = parseDurationText(r?.text || '');
    if (p > 0) {
      durationSeconds = p;
      break;
    }
  }
  const thumbs =
    mri?.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails || [];
  const thumbUrl = thumbs.length > 0 ? thumbs[thumbs.length - 1]?.url || '' : '';

  return normalizeTrack({
    id: videoId,
    title,
    artist,
    thumbnailUrl: thumbUrl,
    durationSeconds,
  });
}

function extractShelvesFromTvData(rawData) {
  const shelves = [];
  function walk(obj) {
    if (!obj || typeof obj !== 'object') return;
    if (obj.shelfRenderer) {
      const sr = obj.shelfRenderer;
      const title =
        sr?.headerRenderer?.shelfHeaderRenderer?.avatarLockup?.avatarLockupRenderer?.title
          ?.runs?.[0]?.text ||
        sr?.headerRenderer?.shelfHeaderRenderer?.avatarLockup?.avatarLockupRenderer?.title
          ?.simpleText ||
        sr?.headerRenderer?.shelfHeaderRenderer?.title?.runs?.[0]?.text ||
        sr?.headerRenderer?.shelfHeaderRenderer?.title?.simpleText ||
        sr?.title?.runs?.[0]?.text ||
        sr?.title?.simpleText ||
        '';
      const items =
        sr?.content?.horizontalListRenderer?.items ||
        sr?.content?.verticalListRenderer?.items ||
        sr?.content?.gridRenderer?.items ||
        [];
      if (items.length > 0) {
        shelves.push({ title: String(title).trim(), items });
      }
      return;
    }
    for (const val of Object.values(obj)) {
      walk(val);
    }
  }
  walk(rawData);
  return shelves;
}

function extractPlaylistFromTvTile(tileObj) {
  const tr = tileObj?.tileRenderer || tileObj;
  if (!tr || typeof tr !== 'object') return null;
  if (tr.contentType !== 'TILE_CONTENT_TYPE_PLAYLIST') return null;

  const contentId = String(tr.contentId || '').trim();
  const browseId =
    tr?.onSelectCommand?.browseEndpoint?.browseId ||
    (contentId ? (contentId.startsWith('VL') ? contentId : `VL${contentId}`) : '');
  if (!browseId) return null;

  const meta = tr?.metadata?.tileMetadataRenderer;
  const title =
    meta?.title?.simpleText ||
    meta?.title?.runs?.map((r) => r.text).join('') ||
    'YouTube Playlist';

  const lineParts = [];
  for (const line of meta?.lines || []) {
    const text = (line?.lineRenderer?.items || [])
      .map((it) => it?.lineItemRenderer?.text?.simpleText || '')
      .filter(Boolean)
      .join(' ');
    if (text) lineParts.push(text);
  }

  let trackCountText = '';
  for (const ov of tr?.header?.tileHeaderRenderer?.thumbnailOverlays || []) {
    const runs = ov?.thumbnailOverlayTimeStatusRenderer?.text?.runs;
    const simple = ov?.thumbnailOverlayTimeStatusRenderer?.text?.simpleText;
    if (Array.isArray(runs) && runs.length > 0) {
      trackCountText = runs.map((r) => r.text).join('').trim();
      break;
    }
    if (simple) {
      trackCountText = String(simple).trim();
      break;
    }
  }

  const thumbs = tr?.header?.tileHeaderRenderer?.thumbnail?.thumbnails || [];
  const thumbnailUrl =
    thumbs.length > 0 ? thumbs[thumbs.length - 1]?.url || thumbs[0]?.url || '' : '';

  return {
    id: contentId || browseId,
    browseId,
    title: String(title).trim(),
    subtitle: lineParts.join(' • ') || 'YouTube',
    trackCountText: trackCountText || 'Playlist',
    thumbnailUrl,
  };
}

function findContinuationToken(rawData) {
  let token = null;
  function walk(obj) {
    if (!obj || typeof obj !== 'object' || token) return;
    if (typeof obj?.nextContinuationData?.continuation === 'string') {
      token = obj.nextContinuationData.continuation;
      return;
    }
    if (typeof obj?.continuationCommand?.token === 'string') {
      token = obj.continuationCommand.token;
      return;
    }
    for (const val of Object.values(obj)) {
      walk(val);
    }
  }
  walk(rawData);
  return token;
}

async function searchYoutubeEdge(query, limit = 18) {
  const res = await fetch(
    'https://www.youtube.com/youtubei/v1/search?prettyPrint=false',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': WEB_UA,
      },
      body: JSON.stringify({
        context: YT_WEB_CONTEXT,
        query,
      }),
    }
  );
  if (!res.ok) throw new Error(`YouTube search HTTP ${res.status}`);
  const data = await res.json();
  const tracks = [];
  const seen = new Set();

  function walk(obj) {
    if (!obj || typeof obj !== 'object' || tracks.length >= limit) return;
    if (obj.videoRenderer) {
      const t = extractTrackFromVideoRenderer(obj.videoRenderer);
      if (t && !seen.has(t.id)) {
        seen.add(t.id);
        tracks.push(t);
      }
      return;
    }
    for (const val of Object.values(obj)) {
      walk(val);
    }
  }
  walk(data);
  return tracks;
}

async function lookupTrackEdge(videoId) {
  const res = await fetch(
    'https://www.youtube.com/youtubei/v1/player?prettyPrint=false',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': YT_VR_CLIENT.ua,
      },
      body: JSON.stringify({
        context: YT_VR_CLIENT.context,
        videoId,
        contentCheckOk: true,
        racyCheckOk: true,
      }),
    }
  );
  if (!res.ok) return null;
  const data = await res.json();
  const vd = data?.videoDetails;
  if (!vd || !vd.videoId) return null;
  return normalizeTrack({
    id: vd.videoId,
    title: vd.title,
    artist: vd.author,
    thumbnailUrl: vd.thumbnail?.thumbnails?.slice(-1)?.[0]?.url || '',
    durationSeconds: Number(vd.lengthSeconds) || 0,
  });
}

function extractPlaylistId(input) {
  const raw = String(input || '').trim();
  if (/^(PL|OLAK5uy_|UU|FL|RD|VL)[a-zA-Z0-9_-]{10,}$/.test(raw)) {
    return raw.startsWith('VL') ? raw.slice(2) : raw;
  }
  try {
    const parsed = new URL(raw);
    const host = parsed.hostname.toLowerCase();
    if (!host.endsWith('youtube.com') && !host.endsWith('youtu.be')) return null;
    const list = parsed.searchParams.get('list');
    if (list && /^[a-zA-Z0-9_-]{10,}$/.test(list)) return list;
  } catch {
    return null;
  }
  return null;
}

async function importPublicPlaylistEdge(playlistUrl) {
  const playlistId = extractPlaylistId(playlistUrl);
  if (!playlistId) {
    throw new Error('Link hoặc ID YouTube Playlist không hợp lệ.');
  }

  const browseId = playlistId.startsWith('VL') ? playlistId : `VL${playlistId}`;
  const res = await fetch(
    'https://www.youtube.com/youtubei/v1/browse?prettyPrint=false',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': WEB_UA,
      },
      body: JSON.stringify({
        context: YT_WEB_CONTEXT,
        browseId,
      }),
    }
  );
  if (!res.ok) throw new Error(`Playlist browse HTTP ${res.status}`);
  const data = await res.json();

  const title =
    data?.metadata?.playlistMetadataRenderer?.title ||
    data?.header?.playlistHeaderRenderer?.title?.simpleText ||
    'YouTube Playlist';

  const tracks = [];
  const seen = new Set();

  function walk(obj) {
    if (!obj || typeof obj !== 'object' || tracks.length >= 200) return;
    if (obj.playlistVideoRenderer) {
      const t = extractTrackFromVideoRenderer(obj.playlistVideoRenderer);
      if (t && !seen.has(t.id)) {
        seen.add(t.id);
        tracks.push(t);
      }
      return;
    }
    for (const val of Object.values(obj)) {
      walk(val);
    }
  }
  walk(data);

  if (tracks.length === 0) {
    throw new Error('Playlist trống hoặc đang để chế độ Riêng tư.');
  }

  return {
    title: String(title).trim(),
    youtubePlaylistId: playlistId,
    tracks,
    source: 'cloudflare-edge-innertube',
  };
}

async function fetchAnonymousRadioEdge(seedVideoId, excludedSet, limit) {
  const collected = [];
  const seen = new Set();
  const pushUnique = (t) => {
    if (!t || excludedSet.has(t.id) || seen.has(t.id)) return;
    seen.add(t.id);
    collected.push(t);
  };

  const [webNext, musicNext] = await Promise.all([
    fetch('https://www.youtube.com/youtubei/v1/next?prettyPrint=false', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': WEB_UA },
      body: JSON.stringify({
        context: YT_WEB_CONTEXT,
        videoId: seedVideoId,
        playlistId: `RD${seedVideoId}`,
      }),
    })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null),
    fetch('https://music.youtube.com/youtubei/v1/next?prettyPrint=false', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': WEB_UA },
      body: JSON.stringify({
        context: YT_REMIX_CONTEXT,
        videoId: seedVideoId,
        isAudioOnly: true,
        enablePersistentPlaylistPanel: true,
      }),
    })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null),
  ]);

  function walkNodes(obj) {
    if (!obj || typeof obj !== 'object' || collected.length >= limit) return;
    if (obj.playlistPanelVideoRenderer || obj.compactVideoRenderer || obj.videoRenderer) {
      const vr =
        obj.playlistPanelVideoRenderer || obj.compactVideoRenderer || obj.videoRenderer;
      const t = extractTrackFromVideoRenderer(vr);
      if (t) pushUnique(t);
      return;
    }
    for (const val of Object.values(obj)) {
      walkNodes(val);
    }
  }

  if (webNext) walkNodes(webNext);
  if (collected.length < limit && musicNext) walkNodes(musicNext);
  return collected.slice(0, limit);
}

async function fetchAnonymousRecommendationsEdge() {
  const queries = [
    { id: 'vn_chill', title: 'Nhạc Việt Chill & Lofi Thịnh Hành', q: 'Nhạc Việt Chill Lofi Hay Nhất' },
    { id: 'vpop_hits', title: 'V-Pop Acoustic & Bản Phối Mới', q: 'V-Pop Acoustic Chill Cover' },
    { id: 'focus_beats', title: 'Lofi Hip Hop & Piano Tập Trung', q: 'Lofi Hip Hop Chill Beats Study' },
  ];

  const results = await Promise.all(
    queries.map(async (item) => {
      const tracks = await searchYoutubeEdge(item.q, 12).catch(() => []);
      return { id: item.id, title: item.title, tracks };
    })
  );

  return results.filter((s) => s.tracks.length > 0);
}

async function resolveDirectStreamAtEdge(videoId) {
  for (const client of [YT_IOS_CLIENT, YT_VR_CLIENT]) {
    try {
      const res = await fetch(
        'https://www.youtube.com/youtubei/v1/player?prettyPrint=false',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': client.ua,
          },
          body: JSON.stringify({
            videoId,
            context: client.context,
            contentCheckOk: true,
            racyCheckOk: true,
          }),
        }
      );
      if (!res.ok) continue;
      const data = await res.json();
      if (data?.playabilityStatus?.status !== 'OK') continue;
      const formats = Array.isArray(data?.streamingData?.adaptiveFormats)
        ? data.streamingData.adaptiveFormats
        : [];
      const m4a = formats
        .filter(
          (f) =>
            typeof f.url === 'string' &&
            f.url.startsWith('https://') &&
            String(f.mimeType || '').includes('audio/mp4')
        )
        .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
      if (m4a.length > 0) {
        return {
          directUrl: m4a[0].url,
          mimeType: 'audio/mp4',
          ua: client.ua,
          source: 'cloudflare-edge-innertube',
        };
      }
    } catch {
      // Try next client profile
    }
  }
  return null;
}

// ============================================================================
// SILENT 16-BIT PCM WAV STREAMING (iOS Dynamic Island & Lock Screen Mirror)
// ============================================================================
function buildWavHeaderBytes(dataByteLength, sampleRate = 8000) {
  const buf = new ArrayBuffer(44);
  const view = new DataView(buf);
  const writeAscii = (offset, str) => {
    for (let i = 0; i < str.length; i += 1) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };
  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataByteLength, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataByteLength, true);
  return new Uint8Array(buf);
}

const ZERO_PCM_32K = new Uint8Array(32768);

function handleSilentWavMirrorRequest(request, url) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(null, { status: 405, headers: CORS_HEADERS });
  }

  const rawDur = parseInt(url.searchParams.get('duration') || '240', 10);
  const durationSec = Math.min(14400, Math.max(8, Number.isFinite(rawDur) ? rawDur : 240));
  const sampleRate = 8000;
  const dataSize = durationSec * sampleRate * 2;
  const totalSize = 44 + dataSize;
  const wavHeader = buildWavHeaderBytes(dataSize, sampleRate);

  let start = 0;
  let end = totalSize - 1;
  let isPartial = false;

  const rangeHeader = request.headers.get('Range');
  if (rangeHeader) {
    const m = rangeHeader.match(/bytes=(\d+)-(\d*)/);
    if (m) {
      start = Math.min(totalSize - 1, parseInt(m[1], 10) || 0);
      end = m[2] ? Math.min(totalSize - 1, parseInt(m[2], 10)) : totalSize - 1;
      if (end < start) end = start;
      isPartial = true;
    }
  }

  const contentLength = end - start + 1;
  const headers = {
    'Content-Type': 'audio/wav',
    'Accept-Ranges': 'bytes',
    'Content-Length': String(contentLength),
    ...CORS_HEADERS,
  };
  if (isPartial) {
    headers['Content-Range'] = `bytes ${start}-${end}/${totalSize}`;
  }

  if (request.method === 'HEAD') {
    return new Response(null, { status: isPartial ? 206 : 200, headers });
  }

  let cursor = start;
  const stream = new ReadableStream({
    pull(controller) {
      if (cursor > end) {
        controller.close();
        return;
      }
      if (cursor < 44) {
        const headerEnd = Math.min(44, end + 1);
        controller.enqueue(wavHeader.subarray(cursor, headerEnd));
        cursor = headerEnd;
        return;
      }
      const remaining = end - cursor + 1;
      const chunkLen = Math.min(ZERO_PCM_32K.length, remaining);
      controller.enqueue(
        chunkLen === ZERO_PCM_32K.length
          ? ZERO_PCM_32K
          : ZERO_PCM_32K.subarray(0, chunkLen)
      );
      cursor += chunkLen;
      if (cursor > end) {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    status: isPartial ? 206 : 200,
    headers,
  });
}

// ============================================================================
// 1. SHARDED REGISTRY DURABLE OBJECT (`pin:<6digits>` & `net:<ipGroup>`)
// ============================================================================
export class YoutubeBoxRegistryDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS kv_entries (
          k TEXT PRIMARY KEY,
          v TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        )
      `);
    });
  }

  async setPinTarget(targetRoomCode) {
    this.ctx.storage.sql.exec(
      `INSERT OR REPLACE INTO kv_entries (k, v, updated_at) VALUES ('pin', ?, ?)`,
      targetRoomCode,
      Date.now()
    );
  }

  async getPinTarget() {
    const rows = this.ctx.storage.sql
      .exec(`SELECT v FROM kv_entries WHERE k = 'pin'`)
      .toArray();
    if (rows.length === 0) return null;
    return String(rows[0].v);
  }

  async listNetworkRooms() {
    this.ctx.storage.sql.exec(`DELETE FROM kv_entries WHERE k LIKE 'room:%'`);
    return [];
  }
}

// ============================================================================
// 2. PER-USER GOOGLE OAUTH2 & PERSONALIZED YOUTUBE SESSION DURABLE OBJECT
// ============================================================================
export class YoutubeBoxSessionDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS session_kv (
          k TEXT PRIMARY KEY,
          v TEXT NOT NULL
        )
      `);
    });
  }

  #readJson(key) {
    const rows = this.ctx.storage.sql
      .exec(`SELECT v FROM session_kv WHERE k = ?`, key)
      .toArray();
    if (rows.length === 0) return null;
    try {
      return JSON.parse(String(rows[0].v));
    } catch {
      return null;
    }
  }

  #writeJson(key, val) {
    if (val === null || val === undefined) {
      this.ctx.storage.sql.exec(`DELETE FROM session_kv WHERE k = ?`, key);
      return;
    }
    this.ctx.storage.sql.exec(
      `INSERT OR REPLACE INTO session_kv (k, v) VALUES (?, ?)`,
      key,
      JSON.stringify(val)
    );
  }

  async #getTvClientIdentity() {
    const cached = this.#readJson('tv_client_id');
    if (cached?.client_id && cached?.client_secret) {
      return cached;
    }

    const tvRes = await fetch('https://www.youtube.com/tv', {
      headers: {
        'User-Agent': TV_UA,
        Referer: 'https://www.youtube.com/tv',
        'Accept-Language': 'en-US',
      },
    });
    if (!tvRes.ok) {
      throw new Error(`Không thể kết nối YouTube TV OAuth (${tvRes.status})`);
    }
    const html = await tvRes.text();
    const scriptMatch = /<script\s+id="base-js"\s+src="([^"]+)"[^>]*><\/script>/.exec(html);
    if (!scriptMatch?.[1]) {
      throw new Error('Không tìm thấy cấu hình YouTube TV OAuth script.');
    }

    const scriptUrl = scriptMatch[1].startsWith('http')
      ? scriptMatch[1]
      : `https://www.youtube.com${scriptMatch[1]}`;
    const jsRes = await fetch(scriptUrl, { headers: { 'User-Agent': TV_UA } });
    if (!jsRes.ok) {
      throw new Error(`Không tải được YouTube TV script (${jsRes.status})`);
    }
    const jsText = await jsRes.text();
    const idMatch = /clientId:"(?<client_id>[^"]+)",[^"]*?:"(?<client_secret>[^"]+)"/.exec(
      jsText
    );
    if (!idMatch?.groups?.client_id || !idMatch?.groups?.client_secret) {
      throw new Error('Không trích xuất được OAuth clientId từ YouTube TV.');
    }

    const client = {
      client_id: idMatch.groups.client_id,
      client_secret: idMatch.groups.client_secret,
    };
    this.#writeJson('tv_client_id', client);
    return client;
  }

  async #getValidAccessToken() {
    const creds = this.#readJson('credentials');
    if (!creds?.access_token && !creds?.refresh_token) return null;

    if (creds.access_token && creds.expiry_ms && Date.now() < creds.expiry_ms - 120000) {
      return creds.access_token;
    }

    if (!creds.refresh_token) return null;

    try {
      const client = creds.client || (await this.#getTvClientIdentity());
      const res = await fetch('https://www.youtube.com/o/oauth2/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_id: client.client_id,
          client_secret: client.client_secret,
          refresh_token: creds.refresh_token,
          grant_type: 'refresh_token',
        }),
      });
      if (!res.ok) return null;
      const data = await res.json();
      if (!data.access_token) return null;

      const updated = {
        ...creds,
        access_token: data.access_token,
        expiry_ms: Date.now() + (Number(data.expires_in) || 3500) * 1000,
        client,
      };
      this.#writeJson('credentials', updated);
      return updated.access_token;
    } catch {
      return null;
    }
  }

  async #refreshAccountProfile(accessToken) {
    try {
      const res = await fetch(
        'https://www.youtube.com/youtubei/v1/account/accounts_list?prettyPrint=false',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${accessToken}`,
            'User-Agent': TV_UA,
          },
          body: JSON.stringify({ context: YT_TV_CONTEXT }),
        }
      );
      if (res.ok) {
        const data = await res.json();
        let selectedAcc = null;
        function walk(obj) {
          if (!obj || typeof obj !== 'object') return;
          if (obj.accountItem) {
            if (!selectedAcc || obj.accountItem.isSelected) {
              selectedAcc = obj.accountItem;
            }
            return;
          }
          for (const v of Object.values(obj)) walk(v);
        }
        walk(data);

        if (selectedAcc) {
          const name =
            selectedAcc.accountName?.simpleText ||
            selectedAcc.accountName?.runs?.map((r) => r.text).join('') ||
            'Tài khoản YouTube';
          const handle =
            selectedAcc.channelHandle?.simpleText ||
            selectedAcc.channelHandle?.runs?.map((r) => r.text).join('') ||
            null;
          const photoUrl = selectedAcc.accountPhoto?.thumbnails?.[0]?.url || null;

          let gaiaId = '';
          const tokens =
            selectedAcc.serviceEndpoint?.selectActiveIdentityEndpoint?.supportedTokens || [];
          for (const t of tokens) {
            const idCandidate =
              t?.accountStateToken?.obfuscatedGaiaId ||
              t?.datasyncIdToken?.datasyncIdToken ||
              '';
            if (idCandidate) {
              gaiaId = String(idCandidate).split('||')[0];
              break;
            }
          }

          const seed = gaiaId || handle || `${name}:${photoUrl || ''}`;
          const { accountId, personalRoomId, guestPin } =
            await deriveAccountRoomIdentity(seed);
          const profile = {
            id: accountId,
            name: String(name).trim(),
            handle: handle ? String(handle).trim() : null,
            photoUrl,
            personalRoomId,
            guestPin,
          };
          this.#writeJson('profile', profile);
          return profile;
        }
      }
    } catch {
      // Fallback below
    }

    const creds = this.#readJson('credentials');
    const { accountId, personalRoomId, guestPin } = await deriveAccountRoomIdentity(
      creds?.refresh_token || crypto.randomUUID()
    );
    const fallbackProfile = {
      id: accountId,
      name: 'Tài khoản YouTube đã kết nối',
      handle: null,
      photoUrl: null,
      personalRoomId,
      guestPin,
    };
    this.#writeJson('profile', fallbackProfile);
    return fallbackProfile;
  }

  async #tryPollPendingDeviceCode() {
    const pending = this.#readJson('pending_auth');
    if (!pending?.device_code || !pending?.client) return false;

    if (pending.expiresAt && pending.expiresAt < Date.now()) {
      this.#writeJson('pending_auth', null);
      return false;
    }

    // Throttle Google token polls to at least 4.5s apart
    if (pending.lastPolledAt && Date.now() - pending.lastPolledAt < 4500) {
      return false;
    }
    this.#writeJson('pending_auth', { ...pending, lastPolledAt: Date.now() });

    try {
      const res = await fetch('https://www.youtube.com/o/oauth2/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_id: pending.client.client_id,
          client_secret: pending.client.client_secret,
          code: pending.device_code,
          grant_type: 'http://oauth.net/grant_type/device/1.0',
        }),
      });
      const data = await res.json();

      if (data.error) {
        if (data.error === 'authorization_pending' || data.error === 'slow_down') {
          await this.ctx.storage.setAlarm(Date.now() + 5000);
          return false;
        }
        this.#writeJson('pending_auth', null);
        this.#writeJson('last_error', data.error_description || data.error);
        return false;
      }

      if (data.access_token && data.refresh_token) {
        const credentials = {
          access_token: data.access_token,
          refresh_token: data.refresh_token,
          expiry_ms: Date.now() + (Number(data.expires_in) || 3500) * 1000,
          client: pending.client,
        };
        this.#writeJson('credentials', credentials);
        this.#writeJson('pending_auth', null);
        this.#writeJson('last_error', null);
        const profile = await this.#refreshAccountProfile(data.access_token);

        // Pre-register the user's 6-digit Guest Jam PIN -> Personal Account Room
        if (profile?.guestPin && profile?.personalRoomId) {
          const pinStub = this.env.REGISTRY.get(
            this.env.REGISTRY.idFromName(`pin:${profile.guestPin}`)
          );
          await pinStub.setPinTarget(profile.personalRoomId).catch(() => {});
        }
        return true;
      }
    } catch {
      await this.ctx.storage.setAlarm(Date.now() + 5500);
    }
    return false;
  }

  async alarm() {
    await this.#tryPollPendingDeviceCode();
  }

  async getAuthStatus() {
    const token = await this.#getValidAccessToken();
    if (token) {
      let profile = this.#readJson('profile');
      if (!profile?.personalRoomId) {
        profile = await this.#refreshAccountProfile(token);
      }
      if (profile?.guestPin && profile?.personalRoomId && !this.#readJson('pin_synced')) {
        const pinStub = this.env.REGISTRY.get(
          this.env.REGISTRY.idFromName(`pin:${profile.guestPin}`)
        );
        await pinStub.setPinTarget(profile.personalRoomId).catch(() => {});
        this.#writeJson('pin_synced', true);
      }
      return {
        loggedIn: true,
        status: 'signed_in',
        account: profile,
        pendingAuth: null,
        error: null,
      };
    }

    const justCompleted = await this.#tryPollPendingDeviceCode();
    if (justCompleted) {
      return {
        loggedIn: true,
        status: 'signed_in',
        account: this.#readJson('profile'),
        pendingAuth: null,
        error: null,
      };
    }

    const pending = this.#readJson('pending_auth');
    if (pending && pending.expiresAt > Date.now()) {
      return {
        loggedIn: false,
        status: 'pending',
        account: null,
        pendingAuth: {
          userCode: pending.userCode,
          verificationUrl: pending.verificationUrl,
          intervalSec: pending.intervalSec,
          expiresAt: pending.expiresAt,
        },
        error: null,
      };
    }

    return {
      loggedIn: false,
      status: 'signed_out',
      account: null,
      pendingAuth: null,
      error: this.#readJson('last_error') || null,
    };
  }

  async startSignIn() {
    const current = await this.getAuthStatus();
    if (current.loggedIn) return current;
    if (
      current.status === 'pending' &&
      current.pendingAuth &&
      current.pendingAuth.expiresAt > Date.now() + 30000
    ) {
      return current;
    }

    const client = await this.#getTvClientIdentity();
    const res = await fetch('https://www.youtube.com/o/oauth2/device/code', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_id: client.client_id,
        scope: 'http://gdata.youtube.com https://www.googleapis.com/auth/youtube-paid-content',
        device_id: crypto.randomUUID(),
        device_model: 'ytlr::',
      }),
    });

    if (!res.ok) {
      throw new Error(`Không khởi tạo được mã đăng nhập Google (${res.status})`);
    }
    const data = await res.json();
    if (!data.user_code || !data.device_code) {
      throw new Error('Phản hồi mã đăng nhập Google không hợp lệ.');
    }

    const pendingRecord = {
      device_code: data.device_code,
      userCode: data.user_code,
      verificationUrl: data.verification_url || 'https://www.google.com/device',
      intervalSec: Number(data.interval) || 5,
      expiresAt: Date.now() + (Number(data.expires_in) || 1800) * 1000,
      client,
      lastPolledAt: 0,
    };
    this.#writeJson('pending_auth', pendingRecord);
    this.#writeJson('last_error', null);
    await this.ctx.storage.setAlarm(Date.now() + 5000);

    return {
      loggedIn: false,
      status: 'pending',
      account: null,
      pendingAuth: {
        userCode: pendingRecord.userCode,
        verificationUrl: pendingRecord.verificationUrl,
        intervalSec: pendingRecord.intervalSec,
        expiresAt: pendingRecord.expiresAt,
      },
      error: null,
    };
  }

  async signOut() {
    const creds = this.#readJson('credentials');
    this.#writeJson('credentials', null);
    this.#writeJson('profile', null);
    this.#writeJson('pending_auth', null);
    this.#writeJson('last_error', null);
    await this.ctx.storage.deleteAlarm();

    if (creds?.access_token) {
      fetch(
        `https://www.youtube.com/o/oauth2/revoke?token=${encodeURIComponent(
          creds.access_token
        )}`,
        { method: 'POST' }
      ).catch(() => {});
    }

    return {
      loggedIn: false,
      status: 'signed_out',
      account: null,
      pendingAuth: null,
      error: null,
    };
  }

  async #callTvApi(endpoint, payload) {
    const token = await this.#getValidAccessToken();
    if (!token) return null;
    const res = await fetch(
      `https://www.youtube.com/youtubei/v1/${endpoint}?prettyPrint=false`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'User-Agent': TV_UA,
        },
        body: JSON.stringify({
          context: YT_TV_CONTEXT,
          ...payload,
        }),
      }
    );
    if (!res.ok) return null;
    return res.json();
  }

  async getGooglePlaylists() {
    const status = await this.getAuthStatus();
    if (!status.loggedIn) {
      return { loggedIn: false, account: null, playlists: [] };
    }

    const data = await this.#callTvApi('browse', { browseId: 'FElibrary' });
    const shelves = extractShelvesFromTvData(data);
    const playlists = [];
    const seenIds = new Set();

    const likedShelf = shelves.find((s) => s.title.includes('Video đã thích'));
    if (likedShelf && likedShelf.items.length > 0) {
      const firstLiked = extractTrackFromTvTile(likedShelf.items[0]);
      playlists.push({
        id: 'LL',
        browseId: 'VLLL',
        title: 'Video đã thích trên YouTube',
        subtitle: 'Tự động đồng bộ từ YouTube',
        trackCountText: `${likedShelf.items.length}+ bài`,
        thumbnailUrl: firstLiked?.thumbnailUrl || '',
      });
      seenIds.add('VLLL');
    }

    for (const shelf of shelves) {
      for (const item of shelf.items) {
        const pl = extractPlaylistFromTvTile(item);
        if (pl && !seenIds.has(pl.browseId)) {
          seenIds.add(pl.browseId);
          playlists.push(pl);
        }
      }
    }

    return {
      loggedIn: true,
      account: status.account,
      playlists,
    };
  }

  async getGooglePlaylistTracks(rawBrowseId, maxPages = 10) {
    const status = await this.getAuthStatus();
    if (!status.loggedIn) {
      throw new Error('Chưa kết nối tài khoản Google / YouTube.');
    }

    const clean = String(rawBrowseId || '').trim();
    const browseId = clean.startsWith('VL') ? clean : `VL${clean}`;
    const tracks = [];
    const seen = new Set();

    const collect = (node) => {
      function walk(obj) {
        if (!obj || typeof obj !== 'object') return;
        if (obj.tileRenderer) {
          const t = extractTrackFromTvTile(obj.tileRenderer);
          if (t && !seen.has(t.id)) {
            seen.add(t.id);
            tracks.push(t);
          }
          return;
        }
        for (const v of Object.values(obj)) walk(v);
      }
      walk(node);
    };

    let pageData = await this.#callTvApi('browse', { browseId });
    collect(pageData);

    let page = 1;
    let nextToken = findContinuationToken(pageData);
    const visited = new Set();

    while (nextToken && page < maxPages && !visited.has(nextToken)) {
      visited.add(nextToken);
      page += 1;
      pageData = await this.#callTvApi('browse', { continuation: nextToken });
      if (!pageData) break;
      const before = tracks.length;
      collect(pageData);
      if (tracks.length === before) break;
      nextToken = findContinuationToken(pageData);
    }

    return { browseId, tracks };
  }

  async getRadioUpNext(seedVideoId, excludeIds = [], limit = 15) {
    const excluded = new Set([seedVideoId, ...excludeIds]);
    const collected = [];
    const seen = new Set();
    const pushUnique = (t) => {
      if (!t || excluded.has(t.id) || seen.has(t.id)) return;
      seen.add(t.id);
      collected.push(t);
    };

    const tvNext = await this.#callTvApi('next', {
      videoId: seedVideoId,
      playlistId: `RD${seedVideoId}`,
    });

    if (tvNext) {
      function walkTiles(obj) {
        if (!obj || typeof obj !== 'object' || collected.length >= limit) return;
        if (obj.tileRenderer) {
          const t = extractTrackFromTvTile(obj.tileRenderer);
          if (t) pushUnique(t);
          return;
        }
        for (const v of Object.values(obj)) walkTiles(v);
      }
      walkTiles(tvNext);
    }

    const isPersonalized = Boolean(tvNext);

    if (collected.length < limit) {
      const fallback = await fetchAnonymousRadioEdge(
        seedVideoId,
        excluded,
        limit - collected.length + 4
      );
      for (const t of fallback) {
        pushUnique(t);
        if (collected.length >= limit) break;
      }
    }

    return {
      tracks: collected.slice(0, limit),
      personalized: isPersonalized,
    };
  }

  async getRecommendationsFeed(seedVideoId = null) {
    const status = await this.getAuthStatus();
    const sections = [];
    const globalSeen = new Set();

    if (status.loggedIn) {
      const [tvMusic, tvHome, tvLib] = await Promise.all([
        this.#callTvApi('browse', { browseId: 'FEtopics_music' }),
        this.#callTvApi('browse', { browseId: 'FEwhat_to_watch' }),
        this.#callTvApi('browse', { browseId: 'FElibrary' }),
      ]);

      const appendShelves = (data, prefix, maxTracks, filterFn = null, suffix = '') => {
        if (!data) return;
        const shelves = extractShelvesFromTvData(data);
        shelves.forEach((shelf, idx) => {
          if (shelf.title.toLowerCase() === 'shorts') return;
          if (filterFn && !filterFn(shelf.title)) return;
          const tracks = [];
          for (const item of shelf.items) {
            const t = extractTrackFromTvTile(item);
            if (t && !globalSeen.has(t.id)) {
              globalSeen.add(t.id);
              tracks.push(t);
              if (tracks.length >= maxTracks) break;
            }
          }
          if (tracks.length > 0) {
            const title =
              shelf.title === 'Đề xuất' && status.account?.name
                ? `Đề xuất YouTube cho ${status.account.name}`
                : `${shelf.title || 'Đề xuất'}${suffix}`;
            sections.push({ id: `${prefix}_${idx}`, title, tracks });
          }
        });
      };

      appendShelves(tvMusic, 'tv_music', 16);
      appendShelves(tvHome, 'tv_home', 14);
      appendShelves(
        tvLib,
        'tv_lib',
        16,
        (t) => ['Video đã thích', 'Video đã xem', 'Xem sau'].some((w) => t.includes(w)),
        ' trên YouTube'
      );
    }

    if (seedVideoId && VIDEO_ID_REGEX.test(seedVideoId)) {
      const radio = await this.getRadioUpNext(seedVideoId, [], 10).catch(() => null);
      if (radio?.tracks?.length) {
        const tracks = radio.tracks.filter((t) => !globalSeen.has(t.id));
        for (const t of tracks) globalSeen.add(t.id);
        if (tracks.length > 0) {
          sections.push({
            id: 'seed_similar',
            title: 'Gợi ý tương tự bài bạn đang nghe',
            tracks,
          });
        }
      }
    }

    if (sections.length < 2) {
      const anonSections = await fetchAnonymousRecommendationsEdge();
      for (const sec of anonSections) {
        const tracks = sec.tracks.filter((t) => !globalSeen.has(t.id));
        for (const t of tracks) globalSeen.add(t.id);
        if (tracks.length > 0) {
          sections.push({ id: sec.id, title: sec.title, tracks });
        }
      }
    }

    return {
      personalized: status.loggedIn,
      account: status.account,
      sections,
    };
  }

  async saveHlsManifest(videoId, m3u8) {
    this.#writeJson(`hls:${videoId}`, { m3u8, updatedAt: Date.now() });
    return true;
  }

  async getHlsManifest(videoId) {
    const entry = this.#readJson(`hls:${videoId}`);
    if (!entry?.m3u8) return null;
    if (Date.now() - Number(entry.updatedAt || 0) > 6 * 3600 * 1000) {
      this.#writeJson(`hls:${videoId}`, null);
      return null;
    }
    return String(entry.m3u8);
  }
}

// ============================================================================
// 3. PER-ROOM WEBSOCKET HIBERNATION & SQLITE DURABLE OBJECT (`YoutubeBoxRoomDO`)
// ============================================================================
export class YoutubeBoxRoomDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS room_kv (
          k TEXT PRIMARY KEY,
          v TEXT NOT NULL
        )
      `);
    });
  }

  #readJson(key, fallbackVal) {
    const rows = this.ctx.storage.sql
      .exec(`SELECT v FROM room_kv WHERE k = ?`, key)
      .toArray();
    if (rows.length === 0) return fallbackVal;
    try {
      return JSON.parse(String(rows[0].v));
    } catch {
      return fallbackVal;
    }
  }

  #writeJson(key, val) {
    this.ctx.storage.sql.exec(
      `INSERT OR REPLACE INTO room_kv (k, v) VALUES (?, ?)`,
      key,
      JSON.stringify(val)
    );
  }

  #getPlayback() {
    return this.#readJson('playback', {
      currentTrack: null,
      queue: [],
      queueMode: 'radio',
      isPlaying: false,
      positionMs: 0,
      durationMs: 0,
      volume: 1,
      repeatMode: 'off',
      isShuffle: false,
      isAutoplay: true,
      updatedAt: Date.now(),
    });
  }

  #getMeta() {
    return this.#readJson('meta', {
      roomCode: '000000',
      guestPin: null,
      ownerName: null,
    });
  }

  async getLibrary() {
    return this.#readJson('library', {
      likedTracks: [],
      playlists: [],
      joinedRooms: [],
      updatedAt: 0,
    });
  }

  async saveLibrary(incoming) {
    const next = {
      likedTracks: Array.isArray(incoming?.likedTracks) ? incoming.likedTracks : [],
      playlists: Array.isArray(incoming?.playlists) ? incoming.playlists : [],
      joinedRooms: Array.isArray(incoming?.joinedRooms) ? incoming.joinedRooms : [],
      updatedAt: Date.now(),
    };
    this.#writeJson('library', next);
    return next;
  }

  #getConnectedDevices() {
    const sockets = this.ctx.getWebSockets();
    const byId = new Map();
    for (const ws of sockets) {
      const att = ws.deserializeAttachment();
      if (!att || !att.deviceId || !att.joined) continue;
      const prev = byId.get(att.deviceId);
      if (!prev || (att.connectedAt || 0) >= (prev.att.connectedAt || 0)) {
        if (prev) {
          try {
            prev.ws.serializeAttachment({ joined: false });
            prev.ws.close(1000, 'Superseded duplicate socket');
          } catch {
            // Ignore
          }
        }
        byId.set(att.deviceId, { ws, att });
      } else {
        try {
          ws.serializeAttachment({ joined: false });
          ws.close(1000, 'Superseded duplicate socket');
        } catch {
          // Ignore
        }
      }
    }

    let hasSeenPlayer = false;
    const list = [];
    for (const { ws, att } of byId.values()) {
      if (att.role === 'player') {
        if (hasSeenPlayer) {
          const fixed = { ...att, role: 'remote' };
          ws.serializeAttachment(fixed);
          list.push(fixed);
          continue;
        }
        hasSeenPlayer = true;
      }
      list.push(att);
    }
    return list;
  }

  #serializeDevices() {
    return this.#getConnectedDevices().map((d) => ({
      deviceId: d.deviceId,
      deviceName: d.deviceName,
      role: d.role,
      platform: d.platform,
      connectedAt: d.connectedAt,
      accountName: d.accountName || null,
      isGuest: Boolean(d.isGuest),
    }));
  }

  #broadcast(payload, excludeWs = null) {
    const encoded = JSON.stringify(payload);
    for (const ws of this.ctx.getWebSockets()) {
      if (ws !== excludeWs) {
        try {
          ws.send(encoded);
        } catch {
          // Ignore closing socket
        }
      }
    }
  }

  async #syncNetworkRegistry() {
    // Same-network room discovery disabled (1 Google account = 1 personal room + explicit PIN history)
  }

  async fetch(request) {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return jsonResponse({ error: 'Expected WebSocket Upgrade' }, 426);
    }

    const url = new URL(request.url);
    const roomCode = url.searchParams.get('roomCode') || '000000';
    const networkGroup = url.searchParams.get('networkGroup') || 'local';
    const accountJson = url.searchParams.get('account') || '';
    let clientAccount = null;
    if (accountJson) {
      try {
        clientAccount = JSON.parse(accountJson);
      } catch {
        clientAccount = null;
      }
    }

    const meta = this.#getMeta();
    meta.roomCode = roomCode;
    if (!isPersonalAccountRoom(roomCode)) {
      meta.guestPin = roomCode;
    }
    this.#writeJson('meta', meta);

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({
      joined: false,
      roomCode,
      networkGroup,
      clientAccount,
    });

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, rawMessage) {
    let msg;
    try {
      const text =
        typeof rawMessage === 'string'
          ? rawMessage
          : new TextDecoder().decode(rawMessage);
      msg = JSON.parse(text);
    } catch {
      return;
    }
    if (!msg || typeof msg.type !== 'string') return;

    if (msg.type === 'ping') {
      ws.send(
        JSON.stringify({
          type: 'pong',
          clientSentAt: msg.clientSentAt || Date.now(),
          serverTime: Date.now(),
        })
      );
      return;
    }

    const currentAtt = ws.deserializeAttachment() || {};

    if (msg.type === 'join_room') {
      const meta = this.#getMeta();
      const code = meta.roomCode;
      const clientAccount = currentAtt.clientAccount || null;

      const isOwnerOfPersonal = Boolean(
        isPersonalAccountRoom(code) && clientAccount?.personalRoomId === code
      );
      const isGuestInPersonal = Boolean(
        (isPersonalAccountRoom(code) && !isOwnerOfPersonal) ||
          (clientAccount?.personalRoomId && code !== clientAccount.personalRoomId)
      );

      if (isOwnerOfPersonal && clientAccount) {
        meta.ownerName = clientAccount.name;
        if (clientAccount.guestPin) {
          meta.guestPin = clientAccount.guestPin;
          const pinStub = this.env.REGISTRY.get(
            this.env.REGISTRY.idFromName(`pin:${clientAccount.guestPin}`)
          );
          await pinStub.setPinTarget(code).catch(() => {});
        }
        this.#writeJson('meta', meta);
      }

      const incomingDeviceId = String(msg.deviceId || `dev_${Date.now()}`).slice(0, 48);

      // Evict stale duplicate WebSocket(s) belonging to the SAME deviceId before checking existingPlayer!
      let sameDeviceWasPlayer = false;
      const otherDevices = [];
      for (const otherWs of this.ctx.getWebSockets()) {
        if (otherWs === ws) continue;
        const att = otherWs.deserializeAttachment();
        if (!att?.deviceId) continue;
        if (att.deviceId === incomingDeviceId) {
          if (att.role === 'player') sameDeviceWasPlayer = true;
          try {
            otherWs.serializeAttachment({ joined: false });
            otherWs.close(1000, 'Replaced by newer connection');
          } catch {
            // Ignore
          }
          continue;
        }
        otherDevices.push(att);
      }
      const existingPlayer = otherDevices.find((d) => d.role === 'player');
      const requestedRole =
        msg.role === 'remote' && !sameDeviceWasPlayer ? 'remote' : 'player';
      const assignedRole =
        (requestedRole === 'player' && existingPlayer) || isGuestInPersonal
          ? 'remote'
          : requestedRole;

      const deviceInfo = {
        joined: true,
        roomCode: code,
        networkGroup: currentAtt.networkGroup || 'local',
        clientAccount,
        deviceId: incomingDeviceId,
        deviceName: String(msg.deviceName || 'Thiết bị YoutubeBox').slice(0, 40),
        role: assignedRole,
        platform: String(msg.platform || 'web').slice(0, 16),
        connectedAt: Date.now(),
        accountName: clientAccount?.name || null,
        isGuest: isGuestInPersonal,
      };
      ws.serializeAttachment(deviceInfo);

      const playback = this.#getPlayback();
      const library = isGuestInPersonal ? null : await this.getLibrary();

      ws.send(
        JSON.stringify({
          type: 'room_welcome',
          roomCode: code,
          displayPin: meta.guestPin || code,
          isPersonalRoom: isPersonalAccountRoom(code),
          isGuestSession: isGuestInPersonal,
          hostAccountName: meta.ownerName || null,
          assignedRole,
          activePlayerName: existingPlayer?.deviceName || null,
          devices: this.#serializeDevices(),
          playback,
          library,
        })
      );

      this.#broadcast(
        {
          type: 'devices_updated',
          devices: this.#serializeDevices(),
        },
        ws
      );

      await this.#syncNetworkRegistry();
      return;
    }

    if (!currentAtt.deviceId) return;

    if (msg.type === 'refresh_devices') {
      const cleanDevices = this.#serializeDevices();
      this.#broadcast({
        type: 'devices_updated',
        devices: cleanDevices,
      });
      ws.send(
        JSON.stringify({
          type: 'playback_synced',
          playback: this.#getPlayback(),
          fromDeviceId: currentAtt.deviceId,
        })
      );
      return;
    }

    if (msg.type === 'remove_device' && typeof msg.targetDeviceId === 'string') {
      const targetId = msg.targetDeviceId.trim();
      if (!targetId || targetId === currentAtt.deviceId) return;
      for (const otherWs of this.ctx.getWebSockets()) {
        if (otherWs === ws) continue;
        const att = otherWs.deserializeAttachment();
        if (att?.deviceId === targetId) {
          try {
            otherWs.send(
              JSON.stringify({
                type: 'kicked_from_room',
                byDeviceId: currentAtt.deviceId,
                byDeviceName: currentAtt.deviceName,
              })
            );
          } catch {
            // Ignore
          }
          try {
            otherWs.serializeAttachment({ joined: false });
            otherWs.close(4001, 'Removed by user');
          } catch {
            // Ignore
          }
        }
      }
      this.#broadcast({
        type: 'devices_updated',
        devices: this.#serializeDevices(),
      });
      return;
    }

    if (msg.type === 'update_device') {
      const updatedSender = { ...currentAtt };
      if (typeof msg.deviceName === 'string' && msg.deviceName.trim()) {
        updatedSender.deviceName = msg.deviceName.trim().slice(0, 40);
      }

      if (msg.role === 'player') {
        for (const otherWs of this.ctx.getWebSockets()) {
          if (otherWs === ws) continue;
          const otherAtt = otherWs.deserializeAttachment();
          if (otherAtt?.deviceId && otherAtt.role === 'player') {
            otherWs.serializeAttachment({ ...otherAtt, role: 'remote' });
            otherWs.send(
              JSON.stringify({
                type: 'role_forced',
                role: 'remote',
                byDeviceId: updatedSender.deviceId,
                byDeviceName: updatedSender.deviceName,
              })
            );
          }
        }
        updatedSender.role = 'player';
      } else if (msg.role === 'remote') {
        updatedSender.role = 'remote';
      }

      ws.serializeAttachment(updatedSender);
      this.#broadcast({
        type: 'devices_updated',
        devices: this.#serializeDevices(),
      });
      await this.#syncNetworkRegistry();
      return;
    }

    if (msg.type === 'set_active_player' && typeof msg.targetDeviceId === 'string') {
      const cleanDevices = this.#getConnectedDevices();
      const targetAtt =
        cleanDevices.find((d) => d.deviceId === msg.targetDeviceId) || null;
      if (!targetAtt) return;

      const playback = this.#getPlayback();
      if (playback.isPlaying && playback.updatedAt > 0) {
        const elapsed = Math.max(0, Date.now() - playback.updatedAt);
        const nextPos = playback.positionMs + elapsed;
        playback.positionMs =
          playback.durationMs > 0 ? Math.min(playback.durationMs, nextPos) : nextPos;
        playback.updatedAt = Date.now();
        this.#writeJson('playback', playback);
      }

      for (const clientWs of this.ctx.getWebSockets()) {
        const att = clientWs.deserializeAttachment();
        if (!att?.deviceId || !att.joined) continue;
        const nextRole = att.deviceId === targetAtt.deviceId ? 'player' : 'remote';
        clientWs.serializeAttachment({ ...att, role: nextRole });
        clientWs.send(
          JSON.stringify({
            type: 'role_assigned',
            role: nextRole,
            activePlayerId: targetAtt.deviceId,
            activePlayerName: targetAtt.deviceName,
            triggeredBy: currentAtt.deviceName,
            playback,
          })
        );
      }

      this.#broadcast({
        type: 'devices_updated',
        devices: this.#serializeDevices(),
      });
      await this.#syncNetworkRegistry();
      return;
    }

    if (msg.type === 'player_state' && msg.playback) {
      const prev = this.#getPlayback();
      const incoming = msg.playback;
      const next = {
        currentTrack: incoming.currentTrack ?? prev.currentTrack,
        queue: Array.isArray(incoming.queue) ? incoming.queue : prev.queue,
        queueMode:
          incoming.queueMode === 'playlist' || incoming.queueMode === 'radio'
            ? incoming.queueMode
            : prev.queueMode,
        isPlaying:
          typeof incoming.isPlaying === 'boolean' ? incoming.isPlaying : prev.isPlaying,
        positionMs: Math.max(0, Math.round(Number(incoming.positionMs) || 0)),
        durationMs: Math.max(0, Math.round(Number(incoming.durationMs) || 0)),
        volume:
          typeof incoming.volume === 'number' && Number.isFinite(incoming.volume)
            ? Math.min(1, Math.max(0, incoming.volume))
            : prev.volume,
        repeatMode: ['off', 'all', 'one'].includes(incoming.repeatMode)
          ? incoming.repeatMode
          : prev.repeatMode,
        isShuffle:
          typeof incoming.isShuffle === 'boolean' ? incoming.isShuffle : prev.isShuffle,
        isAutoplay:
          typeof incoming.isAutoplay === 'boolean'
            ? incoming.isAutoplay
            : prev.isAutoplay,
        updatedAt: Date.now(),
      };
      this.#writeJson('playback', next);

      this.#broadcast(
        {
          type: 'playback_synced',
          playback: next,
          fromDeviceId: currentAtt.deviceId,
        },
        ws
      );
      return;
    }

    if (msg.type === 'remote_command' && msg.command) {
      const cmd = { ...msg.command };
      const actorLabel = currentAtt.accountName || currentAtt.deviceName;
      const playback = this.#getPlayback();

      if (cmd.action === 'PLAY_TRACK' && cmd.track) {
        cmd.track = { ...cmd.track, addedBy: cmd.track.addedBy || actorLabel };
        playback.currentTrack = cmd.track;
        if (cmd.mode === 'playlist' && Array.isArray(cmd.queue) && cmd.queue.length > 0) {
          cmd.queue = cmd.queue.map((t) => ({
            ...t,
            addedBy: t.addedBy || actorLabel,
          }));
          playback.queueMode = 'playlist';
          playback.queue = cmd.queue;
        } else {
          playback.queueMode = 'radio';
          playback.queue = [cmd.track];
        }
        playback.updatedAt = Date.now();
        this.#writeJson('playback', playback);
      } else if (cmd.action === 'QUEUE_ADD' && cmd.track) {
        cmd.track = { ...cmd.track, addedBy: cmd.track.addedBy || actorLabel };
        if (!playback.queue.some((t) => t.id === cmd.track.id)) {
          playback.queue = [...playback.queue, cmd.track];
          playback.updatedAt = Date.now();
          this.#writeJson('playback', playback);
        }
      } else if (
        cmd.action === 'SYNC_RADIO_QUEUE' &&
        cmd.seedTrackId &&
        Array.isArray(cmd.tracks)
      ) {
        cmd.tracks = cmd.tracks.map((t) => ({
          ...t,
          addedBy: t.addedBy || `Gợi ý theo ${actorLabel}`,
        }));
        if (
          playback.currentTrack?.id === cmd.seedTrackId &&
          playback.queueMode === 'radio'
        ) {
          playback.queue = [
            playback.currentTrack,
            ...cmd.tracks.filter((t) => t.id !== cmd.seedTrackId),
          ];
          playback.updatedAt = Date.now();
          this.#writeJson('playback', playback);
        }
      }

      let deliveredToPlayer = false;
      for (const clientWs of this.ctx.getWebSockets()) {
        const att = clientWs.deserializeAttachment();
        if (att?.role === 'player') {
          clientWs.send(
            JSON.stringify({
              type: 'execute_command',
              command: cmd,
              fromDeviceId: currentAtt.deviceId,
              fromDeviceName: actorLabel,
            })
          );
          deliveredToPlayer = true;
        }
      }

      if (!deliveredToPlayer) {
        if (cmd.action === 'PLAY_TRACK' && cmd.track) {
          playback.positionMs = 0;
          playback.durationMs = (cmd.track.durationSeconds || 0) * 1000;
          playback.isPlaying = true;
        } else if (cmd.action === 'TOGGLE_PLAY') {
          playback.isPlaying = !playback.isPlaying;
        } else if (cmd.action === 'SEEK' && typeof cmd.positionMs === 'number') {
          playback.positionMs = Math.max(0, Math.round(cmd.positionMs));
        } else if (
          cmd.action === 'SET_VOLUME' &&
          typeof cmd.volume === 'number' &&
          Number.isFinite(cmd.volume)
        ) {
          playback.volume = Math.min(1, Math.max(0, cmd.volume));
        }
        playback.updatedAt = Date.now();
        this.#writeJson('playback', playback);
        this.#broadcast({
          type: 'playback_synced',
          playback,
          fromDeviceId: currentAtt.deviceId,
        });
      }
      return;
    }

    if (msg.type === 'library_sync' && msg.library && !currentAtt.isGuest) {
      const saved = await this.saveLibrary(msg.library);
      const encoded = JSON.stringify({
        type: 'library_synced',
        library: saved,
        fromDeviceId: currentAtt.deviceId,
      });
      for (const clientWs of this.ctx.getWebSockets()) {
        const att = clientWs.deserializeAttachment();
        if (clientWs !== ws && att && !att.isGuest) {
          clientWs.send(encoded);
        }
      }
    }
  }

  async webSocketClose(ws, code, reason) {
    try {
      ws.close(code, reason);
    } catch {
      // Ignore already closed socket
    }
    this.#broadcast({
      type: 'devices_updated',
      devices: this.#serializeDevices(),
    });
    await this.#syncNetworkRegistry();
  }

  async webSocketError(ws) {
    try {
      ws.close(1011, 'WebSocket error');
    } catch {
      // Ignore
    }
    this.#broadcast({
      type: 'devices_updated',
      devices: this.#serializeDevices(),
    });
    await this.#syncNetworkRegistry();
  }
}

// ============================================================================
// MAIN CLOUDFLARE WORKER FETCH ROUTER (`https://ytb.impluto.cv`)
// ============================================================================
export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const pathname = url.pathname;

    try {
      // 1. WebSocket Upgrade (`/ws`) -> Resolve Guest PIN or Personal Google Room -> Route to `YoutubeBoxRoomDO`
      if (pathname === '/ws') {
        if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
          return jsonResponse({ error: 'WebSocket Upgrade required on /ws' }, 426);
        }
        const sessionId = extractSessionId(request, url);
        const sessionStub = env.USER_SESSION.get(env.USER_SESSION.idFromName(sessionId));
        const authStatus = await sessionStub.getAuthStatus().catch(() => null);
        const clientAccount = authStatus?.loggedIn ? authStatus.account : null;

        // Wait for initial `join_room` roomCode OR inspect query `roomCode` if provided
        // Wait: wsHub routes ONE room per DO! Let's check if client passes `?roomCode=...` on ws URL!
        const requestedCode = url.searchParams.get('roomCode') || '';
        const isGuestJoin = url.searchParams.get('guest') === '1';
        const digits = requestedCode.replace(/\D/g, '');
        let targetRoomCode = sanitizeRoomCode(requestedCode);

        // Signed-in Google Account ALWAYS enters its single main Personal Account Room first unless explicitly visiting a Guest PIN (`guest=1`)!
        if (clientAccount?.personalRoomId && !isGuestJoin) {
          targetRoomCode = clientAccount.personalRoomId;
        } else if (digits.length === 6) {
          const pinStub = env.REGISTRY.get(env.REGISTRY.idFromName(`pin:${digits}`));
          const mappedPersonal = await pinStub.getPinTarget().catch(() => null);
          targetRoomCode = mappedPersonal || digits;
        } else if (
          (requestedCode === 'personal' || requestedCode === clientAccount?.personalRoomId) &&
          clientAccount?.personalRoomId
        ) {
          targetRoomCode = clientAccount.personalRoomId;
        } else if (isPersonalAccountRoom(requestedCode)) {
          targetRoomCode =
            clientAccount?.personalRoomId === requestedCode ? requestedCode : '000000';
        } else if (!requestedCode && clientAccount?.personalRoomId) {
          targetRoomCode = clientAccount.personalRoomId;
        }

        const networkGroup = normalizeNetworkGroup(extractClientIp(request));
        const doUrl = new URL(request.url);
        doUrl.searchParams.set('roomCode', targetRoomCode);
        doUrl.searchParams.set('networkGroup', networkGroup);
        if (clientAccount) {
          doUrl.searchParams.set('account', JSON.stringify(clientAccount));
        }

        const roomStub = env.ROOM_HUB.get(env.ROOM_HUB.idFromName(targetRoomCode));
        return roomStub.fetch(new Request(doUrl.toString(), request));
      }

      // 2. Health Telemetry
      if (pathname === '/api/health') {
        return jsonResponse({
          status: 'ok',
          version: '3.1.0-cloudflare',
          multiUser: true,
          remoteMirror: true,
          architecture: 'cloudflare-workers-durable-objects',
          engine: 'cloudflare-edge-innertube+yt-iframe',
          wsPath: '/ws',
          lanUrls: ['https://ytb.impluto.cv'],
        });
      }

      // 3. Same-Network Room Discovery Disabled
      if (pathname === '/api/rooms') {
        return jsonResponse({ rooms: [] });
      }

      // 4. Ultra-Fast YouTube Search
      if (pathname === '/api/search') {
        const q = (url.searchParams.get('q') || '').trim();
        const limit = Math.min(30, Math.max(1, parseInt(url.searchParams.get('limit') || '18', 10) || 18));
        if (!q) {
          return jsonResponse({ tracks: [], source: 'empty', elapsedMs: 0, cached: true });
        }
        const started = Date.now();
        const tracks = await searchYoutubeEdge(q, limit);
        return jsonResponse({
          tracks,
          source: 'cloudflare-edge-innertube',
          cached: false,
          elapsedMs: Date.now() - started,
        });
      }

      // 5. Single Track Metadata
      if (pathname.startsWith('/api/track/')) {
        const videoId = decodeURIComponent(pathname.slice('/api/track/'.length)).trim();
        if (!VIDEO_ID_REGEX.test(videoId)) {
          return jsonResponse({ error: 'Invalid 11-character videoId' }, 400);
        }
        const track = await lookupTrackEdge(videoId);
        if (!track) return jsonResponse({ error: 'Track not found' }, 404);
        return jsonResponse({ track });
      }

      // 6. Public YouTube Playlist Importer
      if (pathname === '/api/playlist/import' && request.method === 'POST') {
        const body = await request.json().catch(() => ({}));
        const started = Date.now();
        const result = await importPublicPlaylistEdge(body.playlistUrl || body.url || '');
        return jsonResponse({ ...result, elapsedMs: Date.now() - started });
      }

      // 6b. YouTube Visitor Data Fallback & Client Playback Diagnostics
      if (pathname === '/api/yt-visitor' && request.method === 'GET') {
        const swRes = await fetch('https://www.youtube.com/sw.js_data', {
          headers: { 'User-Agent': WEB_UA },
        });
        const swText = await swRes.text();
        const match = swText.match(/"(Cg[a-zA-Z0-9_%-]+)"/);
        return jsonResponse({ visitorData: match?.[1] || null });
      }

      if (pathname === '/api/client-diag' && request.method === 'POST') {
        const body = await request.json().catch(() => ({}));
        console.log(
          JSON.stringify({
            type: 'client_diag',
            sessionId: extractSessionId(request, url),
            ...body,
          })
        );
        return jsonResponse({ ok: true });
      }

      // 7. Silent 16-bit PCM WAV Stream for iOS Dynamic Island & Lock Screen Remote Mode
      if (pathname.startsWith('/api/stream/remote-mirror/')) {
        return handleSilentWavMirrorRequest(request, url);
      }

      // 7b. iOS Native AVPlayer fMP4 HLS Manifest Relay (`/api/stream/ios-hls` & `/api/stream/ios-hls/:sid/:id.m3u8`)
      if (pathname === '/api/stream/ios-hls' && request.method === 'POST') {
        const sessionId = extractSessionId(request, url);
        const body = await request.json().catch(() => ({}));
        const videoId = String(body.videoId || '').trim();
        const m3u8 = typeof body.m3u8 === 'string' ? body.m3u8 : '';
        if (!VIDEO_ID_REGEX.test(videoId)) {
          return jsonResponse({ error: 'Invalid 11-character videoId' }, 400);
        }
        if (!m3u8.startsWith('#EXTM3U') || m3u8.length > 350000) {
          return jsonResponse({ error: 'Invalid HLS m3u8 manifest payload' }, 400);
        }
        const sessionStub = env.USER_SESSION.get(env.USER_SESSION.idFromName(sessionId));
        await sessionStub.saveHlsManifest(videoId, m3u8);
        return jsonResponse({
          ok: true,
          hlsPath: `/api/stream/ios-hls/${encodeURIComponent(sessionId)}/${encodeURIComponent(videoId)}.m3u8`,
        });
      }

      if (pathname.startsWith('/api/stream/ios-hls/')) {
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          return new Response(null, { status: 405, headers: CORS_HEADERS });
        }
        const rest = pathname.slice('/api/stream/ios-hls/'.length).split('/');
        const rawSid = rest[0] || '';
        const rawFile = rest[1] || '';
        const sid = sanitizeSessionId(decodeURIComponent(rawSid));
        const vid = decodeURIComponent(rawFile).trim().replace(/\.m3u8$/i, '');
        if (!VIDEO_ID_REGEX.test(vid)) {
          return new Response('Invalid videoId', { status: 400, headers: CORS_HEADERS });
        }
        const sessionStub = env.USER_SESSION.get(env.USER_SESSION.idFromName(sid));
        const m3u8 = await sessionStub.getHlsManifest(vid);
        if (!m3u8) {
          return new Response('Not found', { status: 404, headers: CORS_HEADERS });
        }
        return new Response(request.method === 'HEAD' ? null : m3u8, {
          status: 200,
          headers: {
            'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
            'Cache-Control': 'no-store',
            ...CORS_HEADERS,
          },
        });
      }

      // 8. Edge Audio Stream Fallback (`/api/stream`, `/api/stream/proxy`, `/api/stream/:id.m4a`)
      if (pathname === '/api/stream') {
        const videoId = (url.searchParams.get('videoId') || '').trim();
        if (!VIDEO_ID_REGEX.test(videoId)) {
          return jsonResponse({ error: 'Invalid 11-character videoId' }, 400);
        }
        return jsonResponse({
          videoId,
          proxyPath: `/api/stream/${encodeURIComponent(videoId)}.m4a`,
          mimeType: 'audio/mp4',
          source: 'cloudflare-edge',
          cached: false,
          elapsedMs: 1,
        });
      }

      if (pathname === '/api/stream/proxy' || pathname.startsWith('/api/stream/')) {
        const videoId =
          pathname === '/api/stream/proxy'
            ? (url.searchParams.get('videoId') || '').trim()
            : decodeURIComponent(pathname.slice('/api/stream/'.length))
                .trim()
                .replace(/\.(m4a|mp4|webm)$/i, '');

        if (!VIDEO_ID_REGEX.test(videoId)) {
          return jsonResponse({ error: 'Invalid 11-character videoId' }, 400);
        }

        const resolved = await resolveDirectStreamAtEdge(videoId);
        if (!resolved) {
          return jsonResponse(
            { error: 'Edge stream restricted for this videoId; use direct client/IFrame.' },
            502
          );
        }

        const upstreamHeaders = {
          'User-Agent': resolved.ua,
        };
        const range = request.headers.get('Range');
        if (range) upstreamHeaders['Range'] = range;

        const upstream = await fetch(resolved.directUrl, {
          method: request.method === 'HEAD' ? 'HEAD' : 'GET',
          headers: upstreamHeaders,
        });

        const respHeaders = new Headers(CORS_HEADERS);
        respHeaders.set(
          'Content-Type',
          upstream.headers.get('Content-Type') || resolved.mimeType
        );
        respHeaders.set('Accept-Ranges', 'bytes');
        for (const h of ['Content-Length', 'Content-Range']) {
          const v = upstream.headers.get(h);
          if (v) respHeaders.set(h, v);
        }

        return new Response(request.method === 'HEAD' ? null : upstream.body, {
          status: upstream.status,
          headers: respHeaders,
        });
      }

      // 9. Room Library REST Fallback (`/api/library/:roomCode`)
      if (pathname.startsWith('/api/library/')) {
        const code = sanitizeRoomCode(
          decodeURIComponent(pathname.slice('/api/library/'.length))
        );
        const roomStub = env.ROOM_HUB.get(env.ROOM_HUB.idFromName(code));
        if (request.method === 'PUT') {
          const body = await request.json().catch(() => ({}));
          const saved = await roomStub.saveLibrary(body.library || body);
          return jsonResponse({ roomCode: code, library: saved });
        }
        const library = await roomStub.getLibrary();
        return jsonResponse({ roomCode: code, library });
      }

      // 10. Multi-User Isolated Google Account OAuth2 & Playlists (`YoutubeBoxSessionDO`)
      if (pathname.startsWith('/api/auth/youtube/')) {
        const sessionId = extractSessionId(request, url);
        const sessionStub = env.USER_SESSION.get(env.USER_SESSION.idFromName(sessionId));

        if (pathname === '/api/auth/youtube/status' && request.method === 'GET') {
          return jsonResponse(await sessionStub.getAuthStatus());
        }
        if (pathname === '/api/auth/youtube/start' && request.method === 'POST') {
          return jsonResponse(await sessionStub.startSignIn());
        }
        if (pathname === '/api/auth/youtube/logout' && request.method === 'POST') {
          return jsonResponse(await sessionStub.signOut());
        }
        if (pathname === '/api/auth/youtube/playlists' && request.method === 'GET') {
          return jsonResponse(await sessionStub.getGooglePlaylists());
        }
        if (pathname.startsWith('/api/auth/youtube/playlists/') && request.method === 'GET') {
          const browseId = decodeURIComponent(
            pathname.slice('/api/auth/youtube/playlists/'.length)
          );
          return jsonResponse(await sessionStub.getGooglePlaylistTracks(browseId, 10));
        }
      }

      // 11. Personalized Recommendations & Autoplay Radio (`YoutubeBoxSessionDO`)
      if (pathname === '/api/recommendations') {
        const sessionId = extractSessionId(request, url);
        const seedVideoId = url.searchParams.get('seedVideoId') || null;
        const sessionStub = env.USER_SESSION.get(env.USER_SESSION.idFromName(sessionId));
        return jsonResponse(await sessionStub.getRecommendationsFeed(seedVideoId));
      }

      if (pathname === '/api/radio') {
        const videoId = (url.searchParams.get('videoId') || '').trim();
        if (!VIDEO_ID_REGEX.test(videoId)) {
          return jsonResponse({ error: 'Invalid 11-character videoId' }, 400);
        }
        const excludeRaw = url.searchParams.get('exclude') || '';
        const excludeIds = excludeRaw
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        const limit = Math.min(
          30,
          Math.max(1, parseInt(url.searchParams.get('limit') || '15', 10) || 15)
        );
        const sessionId = extractSessionId(request, url);
        const sessionStub = env.USER_SESSION.get(env.USER_SESSION.idFromName(sessionId));
        return jsonResponse(await sessionStub.getRadioUpNext(videoId, excludeIds, limit));
      }

      // 12. Static Web App SPA (`https://ytb.impluto.cv`)
      if (env.ASSETS) {
        return env.ASSETS.fetch(request);
      }

      return jsonResponse({ status: 'ok', service: 'youtubebox-edge' });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(JSON.stringify({ message: 'worker_request_failed', pathname, error: message }));
      return jsonResponse({ error: message }, 500);
    }
  },
};
