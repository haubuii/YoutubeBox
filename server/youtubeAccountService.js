/**
 * Multi-User Isolated YouTube / Google Account OAuth2 (TV Device Code Flow: google.com/device),
 * Deterministic Personal Account Room Derivation (Spotify Connect Style),
 * Personalized Recommendations Feed, and Infinite Autoplay Radio Engine.
 *
 * Isolation & Security Design:
 * - Every client device sends its own `X-YB-Session` token (`sess_...`).
 * - Each `sessionId` holds its own isolated `Innertube` OAuth session, Playlists, and Recommendations.
 * - Devices signed into the SAME Google Account derive the exact same `personalRoomId` (`acct_<16hex>`)
 *   and `guestPin` (6-digit Guest Jam invite code), auto-pairing across Wi-Fi / 4G without manual codes!
 * - Legacy single-user `google_oauth_tokens.json` is left intact on disk and migrated once to the
 *   first local owner session so existing local logins are preserved seamlessly.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {
  VIDEO_ID_REGEX,
  cacheAndReturnTrack,
  resolveStreamInfo,
} = require('./youtubeEngine');

const DATA_DIR = path.resolve(__dirname, 'data');
const LEGACY_OAUTH_FILE = path.join(DATA_DIR, 'google_oauth_tokens.json');
const SESSIONS_FILE = path.join(DATA_DIR, 'youtube_sessions.json');

let ytAnonClient = null;
let anonInitPromise = null;

// sessionId -> { yt, initPromise, credentials, profile, pendingDeviceAuth, lastError, updatedAt }
const sessionMap = new Map();
let persistedStore = {
  migratedLegacyOwner: false,
  sessions: {},
};
let flushTimer = null;
const authListeners = new Set();

function sanitizeSessionId(raw) {
  const clean = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 72);
  return clean.length >= 8 ? clean : 'anon_default_session';
}

function isLocalNetworkIp(rawIp) {
  const ip = String(rawIp || '').trim().toLowerCase();
  if (!ip) return false;
  return (
    ip === '127.0.0.1' ||
    ip === '::1' ||
    ip === '::ffff:127.0.0.1' ||
    ip.startsWith('192.168.') ||
    ip.startsWith('::ffff:192.168.') ||
    ip.startsWith('10.') ||
    ip.startsWith('::ffff:10.') ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(ip.replace('::ffff:', ''))
  );
}

function loadSessionsStoreFromDisk() {
  try {
    if (fs.existsSync(SESSIONS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(SESSIONS_FILE, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        persistedStore = {
          migratedLegacyOwner: Boolean(parsed.migratedLegacyOwner),
          sessions:
            parsed.sessions && typeof parsed.sessions === 'object'
              ? parsed.sessions
              : {},
        };
      }
    }
  } catch {
    persistedStore = { migratedLegacyOwner: false, sessions: {} };
  }
}

function scheduleSaveSessionsStore() {
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = setTimeout(() => {
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const out = {
        migratedLegacyOwner: persistedStore.migratedLegacyOwner,
        sessions: {},
      };
      for (const [sid, entry] of sessionMap.entries()) {
        if (entry.credentials && (entry.credentials.access_token || entry.credentials.refresh_token)) {
          out.sessions[sid] = {
            credentials: entry.credentials,
            profile: entry.profile || null,
            updatedAt: entry.updatedAt || Date.now(),
          };
        }
      }
      // Keep previously persisted sessions that haven't been hydrated into RAM yet
      for (const [sid, saved] of Object.entries(persistedStore.sessions)) {
        if (!sessionMap.has(sid) && saved?.credentials) {
          out.sessions[sid] = saved;
        }
      }
      persistedStore.sessions = out.sessions;
      const tmp = `${SESSIONS_FILE}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(out, null, 2), 'utf8');
      fs.renameSync(tmp, SESSIONS_FILE);
    } catch {
      // Non-fatal persistence error
    }
  }, 200);
  if (flushTimer.unref) flushTimer.unref();
}

function loadLegacyTokensOnceIfEligible(sessionId, clientIp) {
  if (persistedStore.migratedLegacyOwner) return null;
  if (
    sessionId === 'anon_default_session' ||
    sessionId.startsWith('sess_test_')
  ) {
    return null;
  }
  if (!isLocalNetworkIp(clientIp)) return null;

  try {
    if (!fs.existsSync(LEGACY_OAUTH_FILE)) return null;
    const raw = JSON.parse(fs.readFileSync(LEGACY_OAUTH_FILE, 'utf8'));
    if (raw && (raw.access_token || raw.refresh_token)) {
      persistedStore.migratedLegacyOwner = true;
      persistedStore.sessions[sessionId] = {
        credentials: raw,
        profile: null,
        updatedAt: Date.now(),
      };
      scheduleSaveSessionsStore();
      return raw;
    }
  } catch {
    // Ignore unreadable legacy file
  }
  return null;
}

loadSessionsStoreFromDisk();

function deriveAccountRoomIdentity(identitySeed) {
  const hash = crypto
    .createHash('sha256')
    .update(`youtubebox_v3_account:${String(identitySeed).toLowerCase().trim()}`)
    .digest('hex');
  const accountId = hash.slice(0, 16);
  const personalRoomId = `acct_${accountId}`;
  const pinNum = 100000 + (parseInt(hash.slice(16, 24), 16) % 900000);
  const guestPin = String(pinNum);
  return { accountId, personalRoomId, guestPin };
}

function parseSimpleDuration(rawText) {
  if (!rawText || typeof rawText !== 'string') return 0;
  const clean = rawText.trim();
  if (!/^\d+:\d{2}(:\d{2})?$/.test(clean)) return 0;
  const parts = clean.split(':').map(Number);
  if (parts.some((n) => Number.isNaN(n))) return 0;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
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

  if (typeof videoId !== 'string' || !VIDEO_ID_REGEX.test(videoId)) {
    return null;
  }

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
  const overlays = tr?.header?.tileHeaderRenderer?.thumbnailOverlays || [];
  for (const ov of overlays) {
    const timeText =
      ov?.thumbnailOverlayTimeStatusRenderer?.text?.simpleText ||
      ov?.thumbnailOverlayTimeStatusRenderer?.text?.runs?.[0]?.text ||
      '';
    const parsed = parseSimpleDuration(timeText);
    if (parsed > 0) {
      durationSeconds = parsed;
      break;
    }
  }

  const thumbs = tr?.header?.tileHeaderRenderer?.thumbnail?.thumbnails || [];
  const thumbUrl =
    Array.isArray(thumbs) && thumbs.length > 0
      ? thumbs[thumbs.length - 1]?.url || thumbs[0]?.url || ''
      : '';

  return cacheAndReturnTrack({
    id: videoId,
    title: String(title).trim(),
    artist: String(artist).trim(),
    thumbnailUrl: thumbUrl,
    durationSeconds,
  });
}

function extractTrackFromAnonNode(node) {
  if (!node || typeof node !== 'object') return null;
  if (node.tileRenderer) return extractTrackFromTvTile(node);

  const videoId =
    node.video_id ||
    node.id ||
    node.content_id ||
    node?.endpoint?.payload?.videoId ||
    node?.flex_columns?.[0]?.title?.runs?.[0]?.endpoint?.payload?.videoId ||
    '';

  if (typeof videoId !== 'string' || !VIDEO_ID_REGEX.test(videoId)) {
    return null;
  }

  const title =
    node.title?.text ||
    node.title?.toString?.() ||
    node.metadata?.title?.text ||
    node.metadata?.title?.toString?.() ||
    node.flex_columns?.[0]?.title?.text ||
    node.flex_columns?.[0]?.title?.toString?.() ||
    '';

  const artist =
    node.artists?.[0]?.name ||
    node.author?.name ||
    (typeof node.author === 'string' ? node.author : '') ||
    node.subtitle?.toString?.() ||
    node.metadata?.metadata?.metadata_rows?.[0]?.metadata_parts?.[0]?.text?.toString?.() ||
    node.flex_columns?.[1]?.title?.text ||
    node.flex_columns?.[1]?.title?.toString?.() ||
    'YouTube';

  const thumbs =
    node.thumbnails ||
    node.thumbnail?.contents ||
    node.thumbnail ||
    node.content_image?.image ||
    [];
  const thumbUrl =
    Array.isArray(thumbs) && thumbs.length > 0
      ? thumbs[0]?.url || thumbs[thumbs.length - 1]?.url || ''
      : '';

  let durationSeconds = 0;
  if (typeof node?.duration?.seconds === 'number' && node.duration.seconds > 0) {
    durationSeconds = node.duration.seconds;
  } else {
    for (const ov of node?.content_image?.overlays || []) {
      for (const b of ov?.badges || []) {
        const parsed = parseSimpleDuration(b?.text || '');
        if (parsed > 0) {
          durationSeconds = parsed;
          break;
        }
      }
    }
  }

  return cacheAndReturnTrack({
    id: videoId,
    title: String(title || '').trim(),
    artist: String(artist || 'YouTube').replace(/\s*•.*$/, '').trim(),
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

function findAccountItemNode(root) {
  let found = null;
  function walk(obj) {
    if (!obj || typeof obj !== 'object') return;
    if (obj.type === 'AccountItem' || obj.account_name) {
      if (!found || obj.is_selected) {
        found = obj;
        if (obj.is_selected) return;
      }
    }
    for (const v of Object.values(obj)) {
      walk(v);
    }
  }
  walk(root);
  return found;
}

async function refreshSessionProfile(entry) {
  try {
    const info = await entry.yt.account.getInfo();
    const acc = findAccountItemNode(info);

    if (acc) {
      const name =
        acc.account_name?.text ||
        acc.account_name?.toString?.() ||
        'Tài khoản YouTube';
      const handle =
        acc.channel_handle?.text ||
        acc.channel_handle?.toString?.() ||
        null;
      const photos = Array.isArray(acc.account_photo) ? acc.account_photo : [];
      const photoUrl = photos[0]?.url || null;

      // Stable unique account identifier so ALL devices signed into this Google account share 1 room
      const stableTokens =
        acc?.endpoint?.payload?.supportedTokens ||
        acc?.service_endpoint?.selectActiveIdentityEndpoint?.supportedTokens ||
        [];
      let datasyncId = '';
      for (const tok of Array.isArray(stableTokens) ? stableTokens : []) {
        const dsid =
          tok?.datasyncIdToken?.datasyncIdToken ||
          tok?.accountStateToken?.obfuscatedGaiaId ||
          '';
        if (dsid) {
          datasyncId = String(dsid).split('||')[0];
          break;
        }
      }

      const cleanName = String(name).trim() || 'Tài khoản YouTube';
      const cleanHandle = handle ? String(handle).trim() : null;
      const seed = datasyncId || cleanHandle || `${cleanName}:${photoUrl || ''}`;
      const { accountId, personalRoomId, guestPin } = deriveAccountRoomIdentity(seed);

      entry.profile = {
        id: accountId,
        name: cleanName,
        handle: cleanHandle,
        photoUrl,
        personalRoomId,
        guestPin,
      };
      entry.updatedAt = Date.now();
      scheduleSaveSessionsStore();
      return entry.profile;
    }
  } catch {
    // Fallback below
  }

  const fallbackSeed = entry.credentials?.refresh_token || `sess_${Date.now()}`;
  const { accountId, personalRoomId, guestPin } = deriveAccountRoomIdentity(fallbackSeed);
  entry.profile = {
    id: accountId,
    name: 'Tài khoản YouTube đã kết nối',
    handle: null,
    photoUrl: null,
    personalRoomId,
    guestPin,
  };
  entry.updatedAt = Date.now();
  scheduleSaveSessionsStore();
  return entry.profile;
}

function buildAuthStatusSnapshot(entry) {
  const loggedIn = Boolean(entry?.yt?.session?.logged_in);
  if (
    entry?.pendingDeviceAuth &&
    entry.pendingDeviceAuth.expiresAt &&
    entry.pendingDeviceAuth.expiresAt < Date.now()
  ) {
    entry.pendingDeviceAuth = null;
  }

  return {
    loggedIn,
    status: loggedIn
      ? 'signed_in'
      : entry?.pendingDeviceAuth
      ? 'pending'
      : 'signed_out',
    account: loggedIn ? entry.profile : null,
    pendingAuth: loggedIn ? null : entry?.pendingDeviceAuth || null,
    error: entry?.lastError || null,
  };
}

function notifyAuthListeners(sessionId, entry) {
  const snapshot = buildAuthStatusSnapshot(entry);
  for (const listener of authListeners) {
    try {
      listener(snapshot, sessionId);
    } catch {
      // Ignore listener failure
    }
  }
}

async function createInnertubeInstance() {
  const { Innertube, UniversalCache, Log } = await import('youtubei.js');
  if (Log && Log.setLevel && Log.Level) {
    Log.setLevel(Log.Level.NONE);
  }
  return Innertube.create({
    cache: new UniversalCache(false),
    lang: 'vi',
    location: 'VN',
    generate_session_locally: true,
  });
}

async function getAnonInnertube() {
  if (ytAnonClient) return ytAnonClient;
  if (!anonInitPromise) {
    anonInitPromise = createInnertubeInstance()
      .then((inst) => {
        ytAnonClient = inst;
        return inst;
      })
      .catch((err) => {
        anonInitPromise = null;
        throw err;
      });
  }
  return anonInitPromise;
}

function bindEntryEvents(sessionId, entry) {
  const yt = entry.yt;

  yt.session.on('update-credentials', ({ credentials }) => {
    if (credentials) {
      entry.credentials = credentials;
      entry.updatedAt = Date.now();
      scheduleSaveSessionsStore();
    }
  });

  yt.session.on('auth', async ({ credentials }) => {
    yt.session.logged_in = true;
    entry.pendingDeviceAuth = null;
    entry.lastError = null;
    if (credentials) {
      entry.credentials = credentials;
    }
    await refreshSessionProfile(entry);
    scheduleSaveSessionsStore();
    notifyAuthListeners(sessionId, entry);
  });

  yt.session.on('auth-error', (err) => {
    entry.pendingDeviceAuth = null;
    entry.lastError = err?.message || 'Xác thực Google thất bại hoặc đã hết hạn.';
    notifyAuthListeners(sessionId, entry);
  });
}

async function getOrCreateSessionEntry(rawSessionId, clientIp = '') {
  const sessionId = sanitizeSessionId(rawSessionId);
  let entry = sessionMap.get(sessionId);

  if (!entry) {
    const saved = persistedStore.sessions[sessionId];
    const migratedCreds = !saved ? loadLegacyTokensOnceIfEligible(sessionId, clientIp) : null;
    entry = {
      sessionId,
      yt: null,
      initPromise: null,
      credentials: saved?.credentials || migratedCreds || null,
      profile: saved?.profile || null,
      pendingDeviceAuth: null,
      lastError: null,
      updatedAt: saved?.updatedAt || Date.now(),
    };
    sessionMap.set(sessionId, entry);
  }

  if (entry.yt) return entry;

  if (!entry.initPromise) {
    entry.initPromise = (async () => {
      const instance = await createInnertubeInstance();
      entry.yt = instance;
      bindEntryEvents(sessionId, entry);

      if (entry.credentials) {
        try {
          await instance.session.signIn(entry.credentials);
          if (!entry.profile || !entry.profile.personalRoomId) {
            await refreshSessionProfile(entry);
          }
        } catch {
          entry.credentials = null;
          entry.profile = null;
          delete persistedStore.sessions[sessionId];
          scheduleSaveSessionsStore();
        }
      }
      return entry;
    })().catch((err) => {
      entry.initPromise = null;
      throw err;
    });
  }

  return entry.initPromise;
}

function getSessionAuthSnapshotSync(rawSessionId) {
  const sessionId = sanitizeSessionId(rawSessionId);
  const entry = sessionMap.get(sessionId);
  if (!entry) {
    const saved = persistedStore.sessions[sessionId];
    if (saved?.profile?.personalRoomId) {
      return {
        loggedIn: true,
        status: 'signed_in',
        account: saved.profile,
        pendingAuth: null,
        error: null,
      };
    }
    return {
      loggedIn: false,
      status: 'signed_out',
      account: null,
      pendingAuth: null,
      error: null,
    };
  }
  return buildAuthStatusSnapshot(entry);
}

async function getAuthStatus(rawSessionId, clientIp = '') {
  const entry = await getOrCreateSessionEntry(rawSessionId, clientIp);
  if (entry.yt.session.logged_in && (!entry.profile || !entry.profile.personalRoomId)) {
    await refreshSessionProfile(entry);
  }
  return buildAuthStatusSnapshot(entry);
}

async function startGoogleDeviceSignIn(rawSessionId, clientIp = '') {
  const sessionId = sanitizeSessionId(rawSessionId);
  const entry = await getOrCreateSessionEntry(sessionId, clientIp);

  if (entry.yt.session.logged_in) {
    if (!entry.profile || !entry.profile.personalRoomId) {
      await refreshSessionProfile(entry);
    }
    return buildAuthStatusSnapshot(entry);
  }

  if (
    entry.pendingDeviceAuth &&
    entry.pendingDeviceAuth.expiresAt > Date.now() + 30000
  ) {
    return buildAuthStatusSnapshot(entry);
  }

  entry.lastError = null;

  return new Promise((resolve, reject) => {
    let settled = false;
    const timeout = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error('Quá thời gian khởi tạo mã đăng nhập thiết bị Google.'));
      }
    }, 10000);

    const onPending = (data) => {
      entry.pendingDeviceAuth = {
        userCode: data.user_code,
        verificationUrl: data.verification_url || 'https://www.google.com/device',
        intervalSec: Number(data.interval) || 5,
        expiresAt: Date.now() + (Number(data.expires_in) || 1800) * 1000,
      };
      notifyAuthListeners(sessionId, entry);

      if (!settled) {
        settled = true;
        clearTimeout(timeout);
        resolve(buildAuthStatusSnapshot(entry));
      }
    };

    entry.yt.session.once('auth-pending', onPending);

    entry.yt.session.signIn().catch((err) => {
      entry.yt.session.off('auth-pending', onPending);
      entry.pendingDeviceAuth = null;
      entry.lastError = err?.message || 'Đăng nhập Google bị hủy hoặc hết hạn.';
      notifyAuthListeners(sessionId, entry);
      if (!settled) {
        settled = true;
        clearTimeout(timeout);
        reject(new Error(entry.lastError));
      }
    });
  });
}

async function signOutGoogleAccount(rawSessionId) {
  const sessionId = sanitizeSessionId(rawSessionId);
  const entry = sessionMap.get(sessionId);

  delete persistedStore.sessions[sessionId];
  scheduleSaveSessionsStore();

  if (entry) {
    entry.credentials = null;
    entry.pendingDeviceAuth = null;
    entry.profile = null;
    entry.lastError = null;

    if (entry.yt?.session?.logged_in) {
      try {
        await entry.yt.session.signOut();
      } catch {
        // Ignore revoke errors
      }
    }

    const freshYt = await createInnertubeInstance();
    entry.yt = freshYt;
    entry.initPromise = Promise.resolve(entry);
    bindEntryEvents(sessionId, entry);
    notifyAuthListeners(sessionId, entry);
    return buildAuthStatusSnapshot(entry);
  }

  return {
    loggedIn: false,
    status: 'signed_out',
    account: null,
    pendingAuth: null,
    error: null,
  };
}

// ============================================================================
// INFINITE AUTOPLAY RADIO ("UP NEXT" SIMILAR SONGS PER USER SESSION)
// ============================================================================
async function getRadioUpNext(seedVideoId, excludeIds = [], limit = 20, rawSessionId = '') {
  const cleanId = String(seedVideoId || '').trim();
  if (!VIDEO_ID_REGEX.test(cleanId)) {
    return { tracks: [], personalized: false };
  }

  const entry = await getOrCreateSessionEntry(rawSessionId);
  const yt = entry.yt;
  const isLoggedIn = Boolean(yt.session.logged_in);
  const excluded = new Set([cleanId, ...excludeIds]);
  const collected = [];
  const seen = new Set();

  const pushUnique = (track) => {
    if (!track || excluded.has(track.id) || seen.has(track.id)) return;
    seen.add(track.id);
    collected.push(track);
  };

  if (isLoggedIn) {
    try {
      const tvNext = await yt.actions.execute('/next', {
        videoId: cleanId,
        playlistId: `RD${cleanId}`,
        client: 'TV',
      });

      function walkTiles(obj) {
        if (!obj || typeof obj !== 'object' || collected.length >= limit) return;
        if (obj.tileRenderer) {
          const track = extractTrackFromTvTile(obj.tileRenderer);
          if (track) pushUnique(track);
          return;
        }
        for (const val of Object.values(obj)) {
          walkTiles(val);
        }
      }
      walkTiles(tvNext?.data);
    } catch {
      // Fall back to anonymous InnerTube below
    }
  }

  if (collected.length < limit) {
    const anon = await getAnonInnertube();
    const [watchInfo, musicUpNext] = await Promise.all([
      anon.getInfo(cleanId).catch(() => null),
      anon.music.getUpNext(cleanId, true).catch(() => null),
    ]);

    if (watchInfo && Array.isArray(watchInfo.watch_next_feed)) {
      for (const item of watchInfo.watch_next_feed) {
        if (item?.type === 'CompactPlaylist') continue;
        const track = extractTrackFromAnonNode(item);
        if (track) {
          pushUnique(track);
          if (collected.length >= limit) break;
        }
      }
    }

    if (collected.length < limit && musicUpNext && Array.isArray(musicUpNext.contents)) {
      for (const item of musicUpNext.contents) {
        const track = extractTrackFromAnonNode(item);
        if (track) {
          pushUnique(track);
          if (collected.length >= limit) break;
        }
      }
    }
  }

  if (collected[0]) {
    resolveStreamInfo(collected[0].id, false).catch(() => {});
  }

  return {
    tracks: collected.slice(0, limit),
    personalized: isLoggedIn,
  };
}

// ============================================================================
// PERSONALIZED YOUTUBE HOME & LIBRARY RECOMMENDATIONS (ISOLATED PER SESSION)
// ============================================================================
async function getRecommendationsFeed(seedVideoId = null, rawSessionId = '', clientIp = '') {
  const entry = await getOrCreateSessionEntry(rawSessionId, clientIp);
  const yt = entry.yt;
  const isPersonalized = Boolean(yt.session.logged_in);

  if (isPersonalized && (!entry.profile || !entry.profile.personalRoomId)) {
    await refreshSessionProfile(entry);
  }

  const sections = [];
  const globalSeen = new Set();

  if (isPersonalized) {
    const [tvMusic, tvHome, tvLibrary] = await Promise.all([
      yt.actions.execute('/browse', { browseId: 'FEtopics_music', client: 'TV' }).catch(() => null),
      yt.actions.execute('/browse', { browseId: 'FEwhat_to_watch', client: 'TV' }).catch(() => null),
      yt.actions.execute('/browse', { browseId: 'FElibrary', client: 'TV' }).catch(() => null),
    ]);

    if (tvMusic?.data) {
      const musicShelves = extractShelvesFromTvData(tvMusic.data);
      musicShelves.forEach((shelf, idx) => {
        if (shelf.title.toLowerCase() === 'shorts') return;
        const tracks = [];
        for (const item of shelf.items) {
          const t = extractTrackFromTvTile(item);
          if (t && !globalSeen.has(t.id)) {
            globalSeen.add(t.id);
            tracks.push(t);
            if (tracks.length >= 16) break;
          }
        }
        if (tracks.length > 0) {
          sections.push({
            id: `tv_music_${idx}`,
            title: shelf.title || `Nhạc đề xuất #${idx + 1}`,
            tracks,
          });
        }
      });
    }

    if (tvHome?.data) {
      const homeShelves = extractShelvesFromTvData(tvHome.data);
      homeShelves.forEach((shelf, idx) => {
        if (shelf.title.toLowerCase() === 'shorts') return;
        const tracks = [];
        for (const item of shelf.items) {
          const t = extractTrackFromTvTile(item);
          if (t && !globalSeen.has(t.id)) {
            globalSeen.add(t.id);
            tracks.push(t);
            if (tracks.length >= 14) break;
          }
        }
        if (tracks.length > 0) {
          const niceTitle =
            shelf.title === 'Đề xuất' && entry.profile?.name
              ? `Đề xuất YouTube cho ${entry.profile.name}`
              : shelf.title || `Đề xuất #${idx + 1}`;
          sections.push({
            id: `tv_home_${idx}`,
            title: niceTitle,
            tracks,
          });
        }
      });
    }

    if (tvLibrary?.data) {
      const libShelves = extractShelvesFromTvData(tvLibrary.data);
      const wantedTitles = ['Video đã thích', 'Video đã xem', 'Xem sau'];
      libShelves.forEach((shelf, idx) => {
        if (!wantedTitles.some((w) => shelf.title.includes(w))) return;
        const tracks = [];
        for (const item of shelf.items) {
          const t = extractTrackFromTvTile(item);
          if (t && !globalSeen.has(t.id)) {
            globalSeen.add(t.id);
            tracks.push(t);
            if (tracks.length >= 16) break;
          }
        }
        if (tracks.length > 0) {
          sections.push({
            id: `tv_lib_${idx}`,
            title: `${shelf.title} trên YouTube`,
            tracks,
          });
        }
      });
    }
  }

  if (seedVideoId && VIDEO_ID_REGEX.test(seedVideoId)) {
    const seedRadio = await getRadioUpNext(seedVideoId, [], 10, rawSessionId).catch(() => null);
    if (seedRadio && Array.isArray(seedRadio.tracks)) {
      const tracks = seedRadio.tracks.filter((t) => !globalSeen.has(t.id));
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
    try {
      const anon = await getAnonInnertube();
      const musicHome = await anon.music.getHomeFeed();
      (musicHome?.sections || []).forEach((sec, idx) => {
        const tracks = [];
        for (const node of sec?.contents || []) {
          const t = extractTrackFromAnonNode(node);
          if (t && !globalSeen.has(t.id)) {
            globalSeen.add(t.id);
            tracks.push(t);
            if (tracks.length >= 12) break;
          }
        }
        if (tracks.length > 0) {
          const secTitle =
            sec?.header?.title?.text ||
            sec?.header?.title?.toString?.() ||
            `Tuyển tập âm nhạc #${idx + 1}`;
          sections.push({
            id: `ytm_sec_${idx}`,
            title: secTitle,
            tracks,
          });
        }
      });
    } catch {
      // Ignore fallback failure
    }
  }

  if (sections[0]?.tracks?.[0]) {
    resolveStreamInfo(sections[0].tracks[0].id, false).catch(() => {});
  }

  return {
    personalized: isPersonalized,
    account: isPersonalized ? entry.profile : null,
    sections,
  };
}

function onAuthStatusChanged(listener) {
  authListeners.add(listener);
  return () => authListeners.delete(listener);
}

// ============================================================================
// GOOGLE ACCOUNT YOUTUBE PLAYLISTS (ISOLATED PER SESSION)
// ============================================================================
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
  const overlays = tr?.header?.tileHeaderRenderer?.thumbnailOverlays || [];
  for (const ov of overlays) {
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
    Array.isArray(thumbs) && thumbs.length > 0
      ? thumbs[thumbs.length - 1]?.url || thumbs[0]?.url || ''
      : '';

  return {
    id: contentId || browseId,
    browseId,
    title: String(title).trim(),
    subtitle: lineParts.join(' • ') || 'YouTube',
    trackCountText: trackCountText || 'Playlist',
    thumbnailUrl,
  };
}

async function getGoogleAccountPlaylists(rawSessionId = '', clientIp = '') {
  const entry = await getOrCreateSessionEntry(rawSessionId, clientIp);
  const yt = entry.yt;
  if (!yt.session.logged_in) {
    return { loggedIn: false, account: null, playlists: [] };
  }

  if (!entry.profile || !entry.profile.personalRoomId) {
    await refreshSessionProfile(entry);
  }

  const res = await yt.actions.execute('/browse', {
    browseId: 'FElibrary',
    client: 'TV',
  });

  const shelves = extractShelvesFromTvData(res?.data);
  const playlists = [];
  const seenIds = new Set();

  const likedShelf = shelves.find((s) => s.title.includes('Video đã thích'));
  if (likedShelf && likedShelf.items.length > 0) {
    const firstLikedTrack = extractTrackFromTvTile(likedShelf.items[0]);
    playlists.push({
      id: 'LL',
      browseId: 'VLLL',
      title: 'Video đã thích trên YouTube',
      subtitle: 'Tự động đồng bộ từ YouTube',
      trackCountText: `${likedShelf.items.length}+ bài`,
      thumbnailUrl: firstLikedTrack?.thumbnailUrl || '',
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
    account: entry.profile,
    playlists,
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

async function getGooglePlaylistTracks(rawBrowseId, maxPages = 10, rawSessionId = '', clientIp = '') {
  const clean = String(rawBrowseId || '').trim();
  if (!clean) return { tracks: [] };

  const entry = await getOrCreateSessionEntry(rawSessionId, clientIp);
  const yt = entry.yt;
  if (!yt.session.logged_in) {
    throw new Error('Chưa kết nối tài khoản Google / YouTube.');
  }

  const browseId = clean.startsWith('VL') ? clean : `VL${clean}`;
  const tracks = [];
  const seenVideos = new Set();

  const collectVideos = (dataNode) => {
    function walk(obj) {
      if (!obj || typeof obj !== 'object') return;
      if (obj.tileRenderer) {
        const t = extractTrackFromTvTile(obj.tileRenderer);
        if (t && !seenVideos.has(t.id)) {
          seenVideos.add(t.id);
          tracks.push(t);
        }
        return;
      }
      for (const val of Object.values(obj)) {
        walk(val);
      }
    }
    walk(dataNode);
  };

  let pageData = (
    await yt.actions.execute('/browse', {
      browseId,
      client: 'TV',
    })
  )?.data;

  collectVideos(pageData);

  let currentPage = 1;
  let nextToken = findContinuationToken(pageData);
  const visitedTokens = new Set();

  while (nextToken && currentPage < maxPages && !visitedTokens.has(nextToken)) {
    visitedTokens.add(nextToken);
    currentPage += 1;
    try {
      const contRes = await yt.actions.execute('/browse', {
        continuation: nextToken,
        client: 'TV',
      });
      pageData = contRes?.data;
      const beforeCount = tracks.length;
      collectVideos(pageData);
      if (tracks.length === beforeCount) break;
      nextToken = findContinuationToken(pageData);
    } catch {
      break;
    }
  }

  if (tracks[0]) {
    resolveStreamInfo(tracks[0].id, false).catch(() => {});
  }

  return {
    browseId,
    tracks,
  };
}

module.exports = {
  sanitizeSessionId,
  deriveAccountRoomIdentity,
  getSessionAuthSnapshotSync,
  getAuthStatus,
  startGoogleDeviceSignIn,
  signOutGoogleAccount,
  getRadioUpNext,
  getRecommendationsFeed,
  getGoogleAccountPlaylists,
  getGooglePlaylistTracks,
  onAuthStatusChanged,
};
