import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  DeviceRole,
  JoinedRoomHistoryItem,
  LibraryState,
} from '../types/music.types';

const KEYS = {
  AUTH_SESSION_ID: '@youtubebox/auth_session_id_v3',
  DEVICE_IDENTITY: '@youtubebox/device_identity_v2',
  ROOM_CODE: '@youtubebox/room_code_v2',
  GUEST_ROOM_OVERRIDE: '@youtubebox/guest_room_override_v3',
  DEVICE_ROLE: '@youtubebox/device_role_v2',
  LIBRARY: '@youtubebox/library_v2',
  CUSTOM_SERVER_URL: '@youtubebox/custom_server_url_v2',
} as const;

export interface DeviceIdentity {
  deviceId: string;
  deviceName: string;
}

let memorySessionIdCache: string | null = null;

function generateRandomDigits(length: number): string {
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += Math.floor(Math.random() * 10).toString();
  }
  return out === '000000' ? '482915' : out;
}

function generateRandomHex(length: number): string {
  const chars = '0123456789abcdef';
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

function defaultDeviceName(): string {
  if (Platform.OS === 'ios') return 'iPhone / iPad';
  if (Platform.OS === 'android') return 'Android';
  return 'Desktop / Web';
}

async function rawGet(key: string): Promise<string | null> {
  try {
    if (Platform.OS === 'web' && typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage.getItem(key);
    }
    return await AsyncStorage.getItem(key);
  } catch {
    return null;
  }
}

async function rawSet(key: string, value: string | null): Promise<void> {
  try {
    if (Platform.OS === 'web' && typeof window !== 'undefined' && window.localStorage) {
      if (value === null) window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, value);
      return;
    }
    if (value === null) await AsyncStorage.removeItem(key);
    else await AsyncStorage.setItem(key, value);
  } catch {
    // Ignore storage quota / permission issues
  }
}

export const storageService = {
  async getOrCreateAuthSessionId(): Promise<string> {
    if (memorySessionIdCache) return memorySessionIdCache;
    const saved = await rawGet(KEYS.AUTH_SESSION_ID);
    if (saved && /^sess_[a-zA-Z0-9_-]{12,}$/.test(saved)) {
      memorySessionIdCache = saved;
      return saved;
    }
    const created = `sess_${Platform.OS}_${Date.now().toString(36)}_${generateRandomHex(18)}`;
    memorySessionIdCache = created;
    await rawSet(KEYS.AUTH_SESSION_ID, created);
    return created;
  },

  async getOrCreateIdentity(): Promise<DeviceIdentity> {
    const raw = await rawGet(KEYS.DEVICE_IDENTITY);
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as Partial<DeviceIdentity>;
        if (parsed.deviceId && parsed.deviceName) {
          return { deviceId: parsed.deviceId, deviceName: parsed.deviceName };
        }
      } catch {
        // Regenerate below
      }
    }
    const created: DeviceIdentity = {
      deviceId: `${Platform.OS}_${Date.now().toString(36)}_${generateRandomDigits(4)}`,
      deviceName: defaultDeviceName(),
    };
    await rawSet(KEYS.DEVICE_IDENTITY, JSON.stringify(created));
    return created;
  },

  async saveIdentity(identity: DeviceIdentity): Promise<void> {
    await rawSet(KEYS.DEVICE_IDENTITY, JSON.stringify(identity));
  },

  async getOrCreateRoomCode(): Promise<string> {
    const saved = await rawGet(KEYS.ROOM_CODE);
    if (saved && (/^\d{6}$/.test(saved) || /^acct_[a-f0-9]{12,24}$/.test(saved))) {
      return saved;
    }
    const generated = generateRandomDigits(6);
    await rawSet(KEYS.ROOM_CODE, generated);
    return generated;
  },

  async saveRoomCode(code: string): Promise<string> {
    const trimmed = code.trim();
    if (/^acct_[a-f0-9]{12,24}$/.test(trimmed)) {
      await rawSet(KEYS.ROOM_CODE, trimmed);
      return trimmed;
    }
    const digits = trimmed.replace(/\D/g, '').slice(0, 6);
    const valid = digits.length === 6 ? digits : generateRandomDigits(6);
    await rawSet(KEYS.ROOM_CODE, valid);
    return valid;
  },

  async clearLegacyGuestOverride(): Promise<void> {
    await rawSet(KEYS.GUEST_ROOM_OVERRIDE, null);
  },

  async getDeviceRole(): Promise<DeviceRole> {
    const saved = await rawGet(KEYS.DEVICE_ROLE);
    return saved === 'remote' ? 'remote' : 'player';
  },

  async saveDeviceRole(role: DeviceRole): Promise<void> {
    await rawSet(KEYS.DEVICE_ROLE, role);
  },

  async getLibrary(): Promise<LibraryState> {
    const raw = await rawGet(KEYS.LIBRARY);
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as Partial<LibraryState>;
        const joinedRooms: JoinedRoomHistoryItem[] = Array.isArray(parsed.joinedRooms)
          ? parsed.joinedRooms.filter(
              (r): r is JoinedRoomHistoryItem =>
                Boolean(r && typeof r.roomPin === 'string' && /^\d{6}$/.test(r.roomPin))
            )
          : [];
        return {
          likedTracks: Array.isArray(parsed.likedTracks) ? parsed.likedTracks : [],
          playlists: Array.isArray(parsed.playlists) ? parsed.playlists : [],
          joinedRooms,
          updatedAt: Number(parsed.updatedAt) || 0,
        };
      } catch {
        // Return empty default
      }
    }
    return { likedTracks: [], playlists: [], joinedRooms: [], updatedAt: 0 };
  },

  async saveLibrary(library: LibraryState): Promise<void> {
    await rawSet(KEYS.LIBRARY, JSON.stringify(library));
  },

  async getCustomServerUrl(): Promise<string | null> {
    return rawGet(KEYS.CUSTOM_SERVER_URL);
  },

  async saveCustomServerUrl(url: string | null): Promise<void> {
    const clean = url && url.trim() ? url.trim().replace(/\/+$/, '') : null;
    await rawSet(KEYS.CUSTOM_SERVER_URL, clean);
  },
};
