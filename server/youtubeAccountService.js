/**
 * YouTube / Google Account OAuth2 (TV Device Code Flow: google.com/device),
 * Personalized Recommendations Feed, and Infinite Autoplay Radio ("Up Next") Engine.
 *
 * Architectural Note:
 * - Google's TV Device Code OAuth issues a Bearer token scoped to the 'TV' (TVHTML5) InnerTube client.
 * - Authenticated requests MUST execute with `{ client: 'TV' }` (returning `shelfRenderer` / `tileRenderer`),
 *   while unauthenticated fallback requests use a separate anonymous `Innertube` client (`ytAnon`).
 */

const fs = require('fs');
const path = require('path');
const {
  VIDEO_ID_REGEX,
  cacheAndReturnTrack,
  resolveStreamInfo,
} = require('./youtubeEngine');

const DATA_DIR = path.resolve(__dirname, 'data');
const OAUTH_FILE = path.join(DATA_DIR, 'google_oauth_tokens.json');

let ytAuthClient = null;
let authInitPromise = null;

let ytAnonClient = null;
let anonInitPromise = null;

let pendingDeviceAuth = null; // { userCode, verificationUrl, intervalSec, expiresAt }
let cachedAccountProfile = null; // { name, handle, photoUrl }
let lastAuthError = null;
const authListeners = new Set();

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

/**
 * Extracts a normalized Track from a YouTube TV `tileRenderer` node
 * (returned by authenticated `{ client: 'TV' }` /browse and /next endpoints).
 */
function extractTrackFromTvTile(tileObj) {
  const tr = tileObj?.tileRenderer || tileObj;
  if (!tr || typeof tr !== 'object') return null;

  // Exclude YouTube Shorts & non-video tiles (channels, folders, etc.)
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

/**
 * Extracts a normalized Track from standard Web / YTMusic AST nodes (anonymous fallback).
 */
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

function saveTokensToDisk(credentials) {
  try {
    if (!credentials) return;
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = `${OAUTH_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(credentials, null, 2), 'utf8');
    fs.renameSync(tmp, OAUTH_FILE);
  } catch {
    // Non-fatal persistence error
  }
}

function loadTokensFromDisk() {
  try {
    if (!fs.existsSync(OAUTH_FILE)) return null;
    const raw = JSON.parse(fs.readFileSync(OAUTH_FILE, 'utf8'));
    if (raw && (raw.access_token || raw.refresh_token)) {
      return raw;
    }
    return null;
  } catch {
    return null;
  }
}

function deleteTokensFromDisk() {
  try {
    if (fs.existsSync(OAUTH_FILE)) {
      fs.unlinkSync(OAUTH_FILE);
    }
  } catch {
    // Ignore
  }
}

function findAccountItemNode(root) {
  let found = null;
  function walk(obj) {
    if (!obj || typeof obj !== 'object' || found) return;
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

async function refreshAccountProfile(yt) {
  try {
    const info = await yt.account.getInfo();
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

      cachedAccountProfile = {
        name: String(name).trim() || 'Tài khoản YouTube',
        handle: handle ? String(handle).trim() : null,
        photoUrl,
      };
      return cachedAccountProfile;
    }
  } catch {
    // Fallback below
  }

  cachedAccountProfile = {
    name: 'Tài khoản YouTube đã kết nối',
    handle: null,
    photoUrl: null,
  };
  return cachedAccountProfile;
}

function notifyAuthListeners() {
  const snapshot = getAuthStatusSync();
  for (const listener of authListeners) {
    try {
      listener(snapshot);
    } catch {
      // Ignore listener failure
    }
  }
}

function bindSessionEvents(yt) {
  yt.session.on('update-credentials', ({ credentials }) => {
    saveTokensToDisk(credentials);
  });

  yt.session.on('auth', async ({ credentials }) => {
    // Mark logged_in immediately before querying profile (youtubei.js's own once('auth') runs after ours)
    yt.session.logged_in = true;
    pendingDeviceAuth = null;
    lastAuthError = null;
    if (credentials) {
      saveTokensToDisk(credentials);
    }
    await refreshAccountProfile(yt);
    notifyAuthListeners();
  });

  yt.session.on('auth-error', (err) => {
    pendingDeviceAuth = null;
    lastAuthError = err?.message || 'Xác thực Google thất bại hoặc đã hết hạn.';
    notifyAuthListeners();
  });
}

async function createInnertubeInstance(bindAuth = false) {
  const { Innertube, UniversalCache, Log } = await import('youtubei.js');
  if (Log && Log.setLevel && Log.Level) {
    Log.setLevel(Log.Level.NONE);
  }
  const instance = await Innertube.create({
    cache: new UniversalCache(false),
    lang: 'vi',
    location: 'VN',
    generate_session_locally: true,
  });
  if (bindAuth) {
    bindSessionEvents(instance);
  }
  return instance;
}

async function getAnonInnertube() {
  if (ytAnonClient) return ytAnonClient;
  if (!anonInitPromise) {
    anonInitPromise = createInnertubeInstance(false)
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

async function getAccountInnertube() {
  if (ytAuthClient) return ytAuthClient;
  if (!authInitPromise) {
    authInitPromise = (async () => {
      const instance = await createInnertubeInstance(true);
      const savedTokens = loadTokensFromDisk();
      if (savedTokens) {
        try {
          await instance.session.signIn(savedTokens);
          if (!cachedAccountProfile) {
            await refreshAccountProfile(instance);
          }
        } catch {
          deleteTokensFromDisk();
        }
      }
      ytAuthClient = instance;
      return instance;
    })().catch((err) => {
      authInitPromise = null;
      throw err;
    });
  }
  return authInitPromise;
}

function getAuthStatusSync() {
  const loggedIn = Boolean(ytAuthClient?.session?.logged_in);
  if (
    pendingDeviceAuth &&
    pendingDeviceAuth.expiresAt &&
    pendingDeviceAuth.expiresAt < Date.now()
  ) {
    pendingDeviceAuth = null;
  }

  return {
    loggedIn,
    status: loggedIn
      ? 'signed_in'
      : pendingDeviceAuth
      ? 'pending'
      : 'signed_out',
    account: loggedIn ? cachedAccountProfile : null,
    pendingAuth: loggedIn ? null : pendingDeviceAuth,
    error: lastAuthError,
  };
}

async function getAuthStatus() {
  const yt = await getAccountInnertube();
  if (yt.session.logged_in && !cachedAccountProfile) {
    await refreshAccountProfile(yt);
  }
  return getAuthStatusSync();
}

async function startGoogleDeviceSignIn() {
  const yt = await getAccountInnertube();
  if (yt.session.logged_in) {
    if (!cachedAccountProfile) {
      await refreshAccountProfile(yt);
    }
    return getAuthStatusSync();
  }

  if (
    pendingDeviceAuth &&
    pendingDeviceAuth.expiresAt > Date.now() + 30000
  ) {
    return getAuthStatusSync();
  }

  lastAuthError = null;

  return new Promise((resolve, reject) => {
    let settled = false;
    const timeout = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error('Quá thời gian khởi tạo mã đăng nhập thiết bị Google.'));
      }
    }, 10000);

    const onPending = (data) => {
      pendingDeviceAuth = {
        userCode: data.user_code,
        verificationUrl: data.verification_url || 'https://www.google.com/device',
        intervalSec: Number(data.interval) || 5,
        expiresAt: Date.now() + (Number(data.expires_in) || 1800) * 1000,
      };
      notifyAuthListeners();

      if (!settled) {
        settled = true;
        clearTimeout(timeout);
        resolve(getAuthStatusSync());
      }
    };

    yt.session.once('auth-pending', onPending);

    yt.session.signIn().catch((err) => {
      yt.session.off('auth-pending', onPending);
      pendingDeviceAuth = null;
      lastAuthError = err?.message || 'Đăng nhập Google bị hủy hoặc hết hạn.';
      notifyAuthListeners();
      if (!settled) {
        settled = true;
        clearTimeout(timeout);
        reject(new Error(lastAuthError));
      }
    });
  });
}

async function signOutGoogleAccount() {
  deleteTokensFromDisk();
  pendingDeviceAuth = null;
  cachedAccountProfile = null;
  lastAuthError = null;

  if (ytAuthClient?.session?.logged_in) {
    try {
      await ytAuthClient.session.signOut();
    } catch {
      // Ignore revoke errors
    }
  }

  ytAuthClient = await createInnertubeInstance(true);
  authInitPromise = Promise.resolve(ytAuthClient);
  notifyAuthListeners();
  return getAuthStatusSync();
}

// ============================================================================
// INFINITE AUTOPLAY RADIO ("UP NEXT" SIMILAR SONGS LIKE YOUTUBE)
// ============================================================================
async function getRadioUpNext(seedVideoId, excludeIds = [], limit = 20) {
  const cleanId = String(seedVideoId || '').trim();
  if (!VIDEO_ID_REGEX.test(cleanId)) {
    return { tracks: [], personalized: false };
  }

  const yt = await getAccountInnertube();
  const isLoggedIn = Boolean(yt.session.logged_in);
  const excluded = new Set([cleanId, ...excludeIds]);
  const collected = [];
  const seen = new Set();

  const pushUnique = (track) => {
    if (!track || excluded.has(track.id) || seen.has(track.id)) return;
    seen.add(track.id);
    collected.push(track);
  };

  // 1. Authenticated TV /next Music Radio Mix (RD<videoId> — 50 pure personalized music tracks!)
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

  // 2. Anonymous Watch-Next + YouTube Music AutoMix complement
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
// PERSONALIZED YOUTUBE HOME & LIBRARY RECOMMENDATIONS
// ============================================================================
async function getRecommendationsFeed(seedVideoId = null) {
  const yt = await getAccountInnertube();
  const isPersonalized = Boolean(yt.session.logged_in);

  if (isPersonalized && !cachedAccountProfile) {
    await refreshAccountProfile(yt);
  }

  const sections = [];
  const globalSeen = new Set();

  // 1. Authenticated Google Account Personalized YouTube Music + Home + Library Shelves ({ client: 'TV' })
  if (isPersonalized) {
    const [tvMusic, tvHome, tvLibrary] = await Promise.all([
      yt.actions.execute('/browse', { browseId: 'FEtopics_music', client: 'TV' }).catch(() => null),
      yt.actions.execute('/browse', { browseId: 'FEwhat_to_watch', client: 'TV' }).catch(() => null),
      yt.actions.execute('/browse', { browseId: 'FElibrary', client: 'TV' }).catch(() => null),
    ]);

    // 1a. Pure Music Personalized Shelves (Đã phát gần đây, Nghe lại, Bản phối lại...)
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

    // 1b. Main YouTube Home Personalized Shelves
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
            shelf.title === 'Đề xuất' && cachedAccountProfile?.name
              ? `Đề xuất YouTube cho ${cachedAccountProfile.name}`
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
      // Prioritize "Video đã thích" & "Video đã xem" from user's YouTube Library!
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

  // 2. Seed-based similar tracks ("Gợi ý tương tự bài bạn vừa nghe")
  if (seedVideoId && VIDEO_ID_REGEX.test(seedVideoId)) {
    const seedRadio = await getRadioUpNext(seedVideoId, [], 10).catch(() => null);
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

  // 3. Supplement with YouTube Music Mixes if we still need more shelves (or when signed out)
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
    account: isPersonalized ? cachedAccountProfile : null,
    sections,
  };
}

function onAuthStatusChanged(listener) {
  authListeners.add(listener);
  return () => authListeners.delete(listener);
}

// ============================================================================
// GOOGLE ACCOUNT YOUTUBE PLAYLISTS (PUBLIC, UNLISTED & PRIVATE!)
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

async function getGoogleAccountPlaylists() {
  const yt = await getAccountInnertube();
  if (!yt.session.logged_in) {
    return { loggedIn: false, account: null, playlists: [] };
  }

  if (!cachedAccountProfile) {
    await refreshAccountProfile(yt);
  }

  const res = await yt.actions.execute('/browse', {
    browseId: 'FElibrary',
    client: 'TV',
  });

  const shelves = extractShelvesFromTvData(res?.data);
  const playlists = [];
  const seenIds = new Set();

  // 1. Add special Liked Videos ("VLLL") if user has liked videos shelf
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

  // 2. Extract all user playlists from "Danh sách phát" (and any playlist tiles across FElibrary)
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
    account: cachedAccountProfile,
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

async function getGooglePlaylistTracks(rawBrowseId, maxPages = 10) {
  const clean = String(rawBrowseId || '').trim();
  if (!clean) return { tracks: [] };

  const yt = await getAccountInnertube();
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
  getAuthStatus,
  startGoogleDeviceSignIn,
  signOutGoogleAccount,
  getRadioUpNext,
  getRecommendationsFeed,
  getGoogleAccountPlaylists,
  getGooglePlaylistTracks,
  onAuthStatusChanged,
};
