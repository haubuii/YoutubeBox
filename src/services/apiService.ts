import { Platform } from 'react-native';
import Constants from 'expo-constants';
import {
  ActiveRoomSummary,
  GoogleYoutubePlaylist,
  LibraryState,
  RecommendationSection,
  ServerHealthStatus,
  Track,
  YoutubeAuthStatus,
} from '../types/music.types';
import { storageService } from './storageService';

const DEFAULT_SERVER_PORT = 3001;
export const CLOUD_SERVER_URL = 'https://ytb.impluto.cv';
let cachedBaseUrl: string | null = null;
let serverSupportsM4aRoute = false;
let serverSupportsRemoteMirror = false;

function sanitizeUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

export function httpToWsUrl(
  httpBaseUrl: string,
  sessionId?: string,
  roomCode?: string,
  isGuestJoin?: boolean
): string {
  const clean = sanitizeUrl(httpBaseUrl);
  const params = new URLSearchParams();
  if (sessionId) params.set('sessionId', sessionId);
  if (roomCode && roomCode !== '------') params.set('roomCode', roomCode);
  if (isGuestJoin) params.set('guest', '1');
  const qs = params.toString() ? `?${params.toString()}` : '';

  try {
    const parsed = new URL(clean);
    const wsProtocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
    const port =
      parsed.port === '8081' || parsed.port === '19006'
        ? String(DEFAULT_SERVER_PORT)
        : parsed.port;
    const hostWithPort = port ? `${parsed.hostname}:${port}` : parsed.hostname;
    return `${wsProtocol}//${hostWithPort}/ws${qs}`;
  } catch {
    return `wss://ytb.impluto.cv/ws${qs}`;
  }
}

function buildCandidateUrls(customUrl: string | null): string[] {
  const list: string[] = [];

  if (customUrl && customUrl !== 'local') {
    list.push(sanitizeUrl(customUrl));
  }

  const envUrl = process.env.EXPO_PUBLIC_API_URL;
  if (envUrl && envUrl.trim()) {
    list.push(sanitizeUrl(envUrl));
  }

  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    const { protocol, hostname, port, origin } = window.location;
    const isMetroDev = port === '8081' || port === '19006';

    if (origin && !isMetroDev) {
      // Production domain (e.g. https://ytb.impluto.cv) -> same-origin Worker API & WSS!
      list.push(sanitizeUrl(origin));
    } else if (protocol === 'http:') {
      if (customUrl !== 'local') {
        list.push(CLOUD_SERVER_URL);
      }
      list.push(`http://${hostname || 'localhost'}:${DEFAULT_SERVER_PORT}`);
    }
    list.push(CLOUD_SERVER_URL);
  } else {
    // Native iOS / Android: Connect to Cloud Domain https://ytb.impluto.cv first so Phone & Web PC pair anywhere!
    if (customUrl !== 'local') {
      list.push(CLOUD_SERVER_URL);
    }
    const hostUri =
      Constants.expoConfig?.hostUri ??
      (Constants as unknown as { manifest2?: { extra?: { expoGo?: { debuggerHost?: string } } } })
        .manifest2?.extra?.expoGo?.debuggerHost ??
      '';
    const lanIp = hostUri.split(':')[0];
    if (lanIp) {
      list.push(`http://${lanIp}:${DEFAULT_SERVER_PORT}`);
    }
    list.push(CLOUD_SERVER_URL);
  }

  if (Platform.OS !== 'web' || (typeof window !== 'undefined' && window.location.protocol === 'http:')) {
    list.push(`http://localhost:${DEFAULT_SERVER_PORT}`);
    list.push(`http://127.0.0.1:${DEFAULT_SERVER_PORT}`);
  }

  return Array.from(new Set(list));
}

async function fetchJsonWithTimeout<T>(
  url: string,
  init: RequestInit = {},
  timeoutMs: number = 22000
): Promise<T> {
  const sessionId = await storageService.getOrCreateAuthSessionId();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const mergedHeaders: Record<string, string> = {
      'X-YB-Session': sessionId,
      ...((init.headers as Record<string, string>) || {}),
    };
    const res = await fetch(url, {
      ...init,
      headers: mergedHeaders,
      signal: controller.signal,
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string; details?: string };
      throw new Error(body.error || body.details || `HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

export const apiService = {
  async resolveBaseUrl(forceProbe: boolean = false): Promise<string> {
    if (cachedBaseUrl && !forceProbe) {
      return cachedBaseUrl;
    }

    const custom = await storageService.getCustomServerUrl();
    const candidates = buildCandidateUrls(custom);

    for (const candidate of candidates) {
      try {
        const data = await fetchJsonWithTimeout<{
          status?: string;
          version?: string;
          remoteMirror?: boolean;
        }>(`${candidate}/api/health`, { method: 'GET' }, 2200);
        if (data.status === 'ok') {
          cachedBaseUrl = candidate;
          serverSupportsM4aRoute = Boolean(data.version);
          serverSupportsRemoteMirror = Boolean(data.remoteMirror);
          return candidate;
        }
      } catch {
        // Continue probing next candidate
      }
    }

    const fallback = candidates[0] ?? `http://localhost:${DEFAULT_SERVER_PORT}`;
    cachedBaseUrl = fallback;
    return fallback;
  },

  async setCustomServerUrl(url: string | null): Promise<ServerHealthStatus> {
    await storageService.saveCustomServerUrl(url);
    cachedBaseUrl = null;
    return this.checkHealth(true);
  },

  async checkHealth(forceProbe: boolean = false): Promise<ServerHealthStatus> {
    const baseUrl = await this.resolveBaseUrl(forceProbe);
    const sessionId = await storageService.getOrCreateAuthSessionId();
    const wsUrl = httpToWsUrl(baseUrl, sessionId);
    const started = Date.now();
    try {
      const data = await fetchJsonWithTimeout<{
        status?: string;
        engine?: string;
        version?: string;
        remoteMirror?: boolean;
        lanUrls?: string[];
      }>(`${baseUrl}/api/health`, { method: 'GET' }, 3500);
      serverSupportsM4aRoute = Boolean(data.version);
      serverSupportsRemoteMirror = Boolean(data.remoteMirror);
      return {
        online: data.status === 'ok',
        baseUrl,
        wsUrl,
        engine: data.engine ?? null,
        latencyMs: Date.now() - started,
        lanUrls: Array.isArray(data.lanUrls) ? data.lanUrls : [],
      };
    } catch {
      return {
        online: false,
        baseUrl,
        wsUrl,
        engine: null,
        latencyMs: null,
        lanUrls: [],
      };
    }
  },

  async getActiveRooms(): Promise<ActiveRoomSummary[]> {
    try {
      const baseUrl = await this.resolveBaseUrl();
      const data = await fetchJsonWithTimeout<{ rooms?: ActiveRoomSummary[] }>(
        `${baseUrl}/api/rooms`,
        { method: 'GET' },
        3500
      );
      return Array.isArray(data.rooms) ? data.rooms : [];
    } catch {
      return [];
    }
  },

  async searchTracks(
    query: string,
    limit: number = 18
  ): Promise<{ tracks: Track[]; source: string; elapsedMs: number; cached: boolean }> {
    const clean = query.trim();
    if (!clean) {
      return { tracks: [], source: 'empty', elapsedMs: 0, cached: true };
    }
    const baseUrl = await this.resolveBaseUrl();
    const started = Date.now();
    const data = await fetchJsonWithTimeout<{
      tracks?: Track[];
      source?: string;
      elapsedMs?: number;
      cached?: boolean;
    }>(`${baseUrl}/api/search?q=${encodeURIComponent(clean)}&limit=${limit}`, { method: 'GET' });

    return {
      tracks: Array.isArray(data.tracks) ? data.tracks : [],
      source: data.source ?? 'innertube',
      elapsedMs: data.elapsedMs ?? Date.now() - started,
      cached: Boolean(data.cached),
    };
  },

  async importYoutubePlaylist(playlistUrl: string): Promise<{
    title: string;
    youtubePlaylistId: string;
    tracks: Track[];
    source: string;
    elapsedMs: number;
  }> {
    const baseUrl = await this.resolveBaseUrl();
    const started = Date.now();
    const data = await fetchJsonWithTimeout<{
      title?: string;
      youtubePlaylistId?: string;
      tracks?: Track[];
      source?: string;
      elapsedMs?: number;
    }>(
      `${baseUrl}/api/playlist/import`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ playlistUrl: playlistUrl.trim() }),
      },
      38000
    );

    return {
      title: data.title || 'YouTube Playlist',
      youtubePlaylistId: data.youtubePlaylistId || playlistUrl.trim(),
      tracks: Array.isArray(data.tracks) ? data.tracks : [],
      source: data.source ?? 'innertube',
      elapsedMs: data.elapsedMs ?? Date.now() - started,
    };
  },

  async getStreamProxyUrl(videoId: string, forceRefresh: boolean = false): Promise<string> {
    const baseUrl = await this.resolveBaseUrl();
    const cleanId = encodeURIComponent(videoId.trim());
    if (serverSupportsM4aRoute) {
      const query = forceRefresh ? `?refresh=1&t=${Date.now()}` : '';
      return `${baseUrl}/api/stream/${cleanId}.m4a${query}`;
    }
    const suffix = forceRefresh ? `&refresh=1&t=${Date.now()}` : '';
    return `${baseUrl}/api/stream/proxy?videoId=${cleanId}${suffix}`;
  },

  supportsRemoteMirror(): boolean {
    return serverSupportsRemoteMirror;
  },

  async getSilentMirrorWavUrl(tag: string, durationSeconds: number): Promise<string> {
    const baseUrl = await this.resolveBaseUrl();
    const safeDur = Math.max(10, Math.round(Number(durationSeconds) || 240));
    const safeTag = encodeURIComponent(tag.trim() || 'mirror');
    return `${baseUrl}/api/stream/remote-mirror/${safeTag}.wav?duration=${safeDur}`;
  },

  async registerIosHlsManifest(videoId: string, m3u8: string): Promise<string | null> {
    const baseUrl = await this.resolveBaseUrl();
    const ordered = baseUrl.startsWith('https://')
      ? [baseUrl, CLOUD_SERVER_URL]
      : [CLOUD_SERVER_URL, baseUrl];
    const targets = Array.from(new Set(ordered));
    for (const targetBase of targets) {
      try {
        const data = await fetchJsonWithTimeout<{ hlsPath?: string }>(
          `${targetBase}/api/stream/ios-hls`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ videoId: videoId.trim(), m3u8 }),
          },
          8000
        );
        if (data.hlsPath) {
          return data.hlsPath.startsWith('http')
            ? data.hlsPath
            : `${targetBase}${data.hlsPath}`;
        }
      } catch {
        // Try next target (e.g. fallback from stale local dev server to HTTPS cloud worker)
      }
    }
    return null;
  },

  async getYoutubeVisitorData(): Promise<string | null> {
    const baseUrl = await this.resolveBaseUrl();
    const ordered = baseUrl.startsWith('https://')
      ? [baseUrl, CLOUD_SERVER_URL]
      : [CLOUD_SERVER_URL, baseUrl];
    for (const targetBase of Array.from(new Set(ordered))) {
      try {
        const data = await fetchJsonWithTimeout<{ visitorData?: string }>(
          `${targetBase}/api/yt-visitor`,
          { method: 'GET' },
          5000
        );
        if (typeof data.visitorData === 'string' && data.visitorData.length > 10) {
          return data.visitorData;
        }
      } catch {
        // Try next candidate
      }
    }
    return null;
  },

  reportClientDiag(event: string, details: Record<string, unknown> = {}): void {
    (async () => {
      try {
        const baseUrl = await this.resolveBaseUrl();
        const target = baseUrl.startsWith('https://') ? baseUrl : CLOUD_SERVER_URL;
        await fetchJsonWithTimeout(
          `${target}/api/client-diag`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              event,
              platform: Platform.OS,
              ts: Date.now(),
              ...details,
            }),
          },
          4000
        );
      } catch {
        // Non-blocking diagnostic telemetry
      }
    })();
  },

  getLockScreenArtworkUrl(track: Track): string {
    if (/^[a-zA-Z0-9_-]{11}$/.test(track.id)) {
      return `https://i.ytimg.com/vi/${track.id}/hqdefault.jpg`;
    }
    return track.thumbnailUrl;
  },

  async prewarmStream(videoId: string): Promise<void> {
    if (!videoId.trim()) return;
    try {
      const baseUrl = await this.resolveBaseUrl();
      await fetchJsonWithTimeout(
        `${baseUrl}/api/stream?videoId=${encodeURIComponent(videoId.trim())}&prewarm=1`,
        { method: 'GET' },
        4000
      );
    } catch {
      // Background optimization only
    }
  },

  async pushLibraryFallback(roomCode: string, library: LibraryState): Promise<void> {
    try {
      const baseUrl = await this.resolveBaseUrl();
      await fetchJsonWithTimeout(
        `${baseUrl}/api/library/${encodeURIComponent(roomCode)}`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ library }),
        },
        5000
      );
    } catch {
      // Local storage already persisted safely
    }
  },

  async getYoutubeAuthStatus(): Promise<YoutubeAuthStatus> {
    try {
      const baseUrl = await this.resolveBaseUrl();
      return await fetchJsonWithTimeout<YoutubeAuthStatus>(
        `${baseUrl}/api/auth/youtube/status`,
        { method: 'GET' },
        6000
      );
    } catch {
      return {
        loggedIn: false,
        status: 'signed_out',
        account: null,
        pendingAuth: null,
        error: null,
      };
    }
  },

  async startYoutubeDeviceLogin(): Promise<YoutubeAuthStatus> {
    const baseUrl = await this.resolveBaseUrl();
    return fetchJsonWithTimeout<YoutubeAuthStatus>(
      `${baseUrl}/api/auth/youtube/start`,
      { method: 'POST' },
      12000
    );
  },

  async logoutYoutubeAccount(): Promise<YoutubeAuthStatus> {
    const baseUrl = await this.resolveBaseUrl();
    return fetchJsonWithTimeout<YoutubeAuthStatus>(
      `${baseUrl}/api/auth/youtube/logout`,
      { method: 'POST' },
      8000
    );
  },

  async getGoogleAccountPlaylists(): Promise<GoogleYoutubePlaylist[]> {
    const baseUrl = await this.resolveBaseUrl();
    const data = await fetchJsonWithTimeout<{ playlists?: GoogleYoutubePlaylist[] }>(
      `${baseUrl}/api/auth/youtube/playlists`,
      { method: 'GET' },
      18000
    );
    return Array.isArray(data.playlists) ? data.playlists : [];
  },

  async getGooglePlaylistTracks(browseId: string): Promise<Track[]> {
    const baseUrl = await this.resolveBaseUrl();
    const data = await fetchJsonWithTimeout<{ tracks?: Track[] }>(
      `${baseUrl}/api/auth/youtube/playlists/${encodeURIComponent(browseId.trim())}`,
      { method: 'GET' },
      30000
    );
    return Array.isArray(data.tracks) ? data.tracks : [];
  },

  async getRecommendations(seedVideoId?: string | null): Promise<{
    personalized: boolean;
    sections: RecommendationSection[];
  }> {
    const baseUrl = await this.resolveBaseUrl();
    const qs = seedVideoId ? `?seedVideoId=${encodeURIComponent(seedVideoId)}` : '';
    const data = await fetchJsonWithTimeout<{
      personalized?: boolean;
      sections?: RecommendationSection[];
    }>(`${baseUrl}/api/recommendations${qs}`, { method: 'GET' }, 20000);
    return {
      personalized: Boolean(data.personalized),
      sections: Array.isArray(data.sections) ? data.sections : [],
    };
  },

  async getRadioTracks(
    videoId: string,
    excludeIds: string[] = [],
    limit: number = 15
  ): Promise<Track[]> {
    const cleanId = videoId.trim();
    if (!cleanId) return [];
    const baseUrl = await this.resolveBaseUrl();
    const excludeParam =
      excludeIds.length > 0
        ? `&exclude=${encodeURIComponent(excludeIds.slice(-30).join(','))}`
        : '';
    const data = await fetchJsonWithTimeout<{ tracks?: Track[] }>(
      `${baseUrl}/api/radio?videoId=${encodeURIComponent(cleanId)}&limit=${limit}${excludeParam}`,
      { method: 'GET' },
      20000
    );
    return Array.isArray(data.tracks) ? data.tracks : [];
  },
};
