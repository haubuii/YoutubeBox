/**
 * Zero-DB Lightweight Library Store
 * Hot in-memory Map backed by atomic JSON persistence (server/data/libraries.json).
 * Supports both 6-digit guest rooms ("839204") and isolated Google Account personal rooms ("acct_<16hex>").
 */

const fs = require('fs');
const path = require('path');

const DATA_DIR = path.resolve(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'libraries.json');
const ACCOUNT_ROOM_REGEX = /^acct_[a-f0-9]{12,24}$/;

const libraries = new Map();
let saveTimer = null;

function sanitizeRoomCode(raw) {
  const trimmed = String(raw || '').trim();
  if (ACCOUNT_ROOM_REGEX.test(trimmed)) {
    return trimmed;
  }
  const digits = trimmed.replace(/\D/g, '');
  return digits.length === 6 ? digits : '000000';
}

function isPersonalAccountRoom(code) {
  return ACCOUNT_ROOM_REGEX.test(String(code || '').trim());
}

function createEmptyLibrary() {
  return {
    likedTracks: [],
    playlists: [],
    joinedRooms: [],
    updatedAt: 0,
  };
}

function loadFromDisk() {
  try {
    if (!fs.existsSync(DATA_FILE)) return;
    const raw = fs.readFileSync(DATA_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      for (const [roomCode, lib] of Object.entries(parsed)) {
        if (lib && typeof lib === 'object') {
          libraries.set(roomCode, {
            likedTracks: Array.isArray(lib.likedTracks) ? lib.likedTracks : [],
            playlists: Array.isArray(lib.playlists) ? lib.playlists : [],
            joinedRooms: Array.isArray(lib.joinedRooms) ? lib.joinedRooms : [],
            updatedAt: Number(lib.updatedAt) || Date.now(),
          });
        }
      }
    }
  } catch {
    // Start fresh if file does not exist or is unreadable
  }
}

function scheduleFlushToDisk() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const serializable = Object.fromEntries(libraries.entries());
      const tmpFile = `${DATA_FILE}.tmp`;
      fs.writeFileSync(tmpFile, JSON.stringify(serializable, null, 2), 'utf8');
      fs.renameSync(tmpFile, DATA_FILE);
    } catch {
      // Non-fatal persistence error
    }
  }, 250);
  if (saveTimer.unref) saveTimer.unref();
}

loadFromDisk();

function getLibrary(rawRoomCode) {
  const code = sanitizeRoomCode(rawRoomCode);
  if (!libraries.has(code)) {
    libraries.set(code, createEmptyLibrary());
  }
  return libraries.get(code);
}

function saveLibrary(rawRoomCode, incoming) {
  const code = sanitizeRoomCode(rawRoomCode);
  const next = {
    likedTracks: Array.isArray(incoming?.likedTracks) ? incoming.likedTracks : [],
    playlists: Array.isArray(incoming?.playlists) ? incoming.playlists : [],
    joinedRooms: Array.isArray(incoming?.joinedRooms) ? incoming.joinedRooms : [],
    updatedAt: Date.now(),
  };
  libraries.set(code, next);
  scheduleFlushToDisk();
  return next;
}

module.exports = {
  ACCOUNT_ROOM_REGEX,
  isPersonalAccountRoom,
  sanitizeRoomCode,
  getLibrary,
  saveLibrary,
};
