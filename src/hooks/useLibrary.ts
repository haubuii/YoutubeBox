import { useState, useEffect, useCallback, useRef } from 'react';
import {
  JoinedRoomHistoryItem,
  LibraryState,
  Playlist,
  Track,
} from '../types/music.types';
import { storageService } from '../services/storageService';
import { apiService } from '../services/apiService';

function sanitizeJoinedRooms(
  raw: JoinedRoomHistoryItem[] | undefined
): JoinedRoomHistoryItem[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: JoinedRoomHistoryItem[] = [];
  for (const item of raw) {
    const pin = String(item?.roomPin || '')
      .replace(/\D/g, '')
      .slice(0, 6);
    if (pin.length !== 6 || pin === '000000' || seen.has(pin)) continue;
    seen.add(pin);
    out.push({
      roomPin: pin,
      hostName:
        typeof item.hostName === 'string' && item.hostName.trim()
          ? item.hostName.trim().slice(0, 48)
          : null,
      lastTrackTitle:
        typeof item.lastTrackTitle === 'string' && item.lastTrackTitle.trim()
          ? item.lastTrackTitle.trim().slice(0, 90)
          : null,
      lastJoinedAt: Number(item.lastJoinedAt) || Date.now(),
    });
  }
  return out.slice(0, 25);
}

export interface UseLibraryResult {
  likedTracks: Track[];
  playlists: Playlist[];
  joinedRooms: JoinedRoomHistoryItem[];
  isImporting: boolean;
  libraryError: string | null;
  isLiked: (trackId: string) => boolean;
  toggleLike: (track: Track) => void;
  createPlaylist: (title: string) => Playlist | null;
  deletePlaylist: (playlistId: string) => void;
  addTrackToPlaylist: (playlistId: string, track: Track) => void;
  removeTrackFromPlaylist: (playlistId: string, trackId: string) => void;
  importYoutubePlaylist: (
    url: string
  ) => Promise<{ playlist: Playlist; elapsedMs: number } | null>;
  upsertJoinedRoom: (entry: {
    roomPin: string;
    hostName?: string | null;
    lastTrackTitle?: string | null;
    bumpTimestamp?: boolean;
  }) => void;
  removeJoinedRoom: (roomPin: string) => void;
  applySyncedLibrary: (
    incoming: LibraryState,
    pushBackIfServerEmpty?: (lib: LibraryState) => void
  ) => void;
  clearLibraryError: () => void;
}

export function useLibrary(
  onMutateBroadcast?: (nextLibrary: LibraryState) => void
): UseLibraryResult {
  const [library, setLibrary] = useState<LibraryState>({
    likedTracks: [],
    playlists: [],
    joinedRooms: [],
    updatedAt: 0,
  });
  const [isImporting, setIsImporting] = useState<boolean>(false);
  const [libraryError, setLibraryError] = useState<string | null>(null);

  const libraryRef = useRef<LibraryState>(library);
  libraryRef.current = library;

  const onMutateRef = useRef(onMutateBroadcast);
  onMutateRef.current = onMutateBroadcast;

  useEffect(() => {
    storageService.getLibrary().then((saved) => {
      const normalized: LibraryState = {
        likedTracks: saved.likedTracks,
        playlists: saved.playlists,
        joinedRooms: sanitizeJoinedRooms(saved.joinedRooms),
        updatedAt: saved.updatedAt,
      };
      setLibrary(normalized);
      libraryRef.current = normalized;
    });
  }, []);

  const commitMutation = useCallback(
    (producer: (prev: LibraryState) => LibraryState | null) => {
      const next = producer(libraryRef.current);
      if (!next) return;
      const stamped: LibraryState = {
        likedTracks: next.likedTracks,
        playlists: next.playlists,
        joinedRooms: sanitizeJoinedRooms(next.joinedRooms),
        updatedAt: Date.now(),
      };
      libraryRef.current = stamped;
      setLibrary(stamped);
      storageService.saveLibrary(stamped).catch(() => {});
      onMutateRef.current?.(stamped);
    },
    []
  );

  const isLiked = useCallback(
    (trackId: string): boolean => {
      return library.likedTracks.some((t) => t.id === trackId);
    },
    [library.likedTracks]
  );

  const toggleLike = useCallback(
    (track: Track) => {
      commitMutation((prev) => {
        const exists = prev.likedTracks.some((t) => t.id === track.id);
        const likedTracks = exists
          ? prev.likedTracks.filter((t) => t.id !== track.id)
          : [track, ...prev.likedTracks];
        return { ...prev, likedTracks };
      });
    },
    [commitMutation]
  );

  const createPlaylist = useCallback(
    (title: string): Playlist | null => {
      const clean = title.trim();
      if (!clean) {
        setLibraryError('Vui lòng nhập tên danh sách phát.');
        return null;
      }
      const created: Playlist = {
        id: `pl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        title: clean,
        youtubePlaylistId: null,
        tracks: [],
        createdAt: Date.now(),
      };
      commitMutation((prev) => ({
        ...prev,
        playlists: [created, ...prev.playlists],
      }));
      return created;
    },
    [commitMutation]
  );

  const deletePlaylist = useCallback(
    (playlistId: string) => {
      commitMutation((prev) => ({
        ...prev,
        playlists: prev.playlists.filter((p) => p.id !== playlistId),
      }));
    },
    [commitMutation]
  );

  const addTrackToPlaylist = useCallback(
    (playlistId: string, track: Track) => {
      commitMutation((prev) => ({
        ...prev,
        playlists: prev.playlists.map((pl) => {
          if (pl.id !== playlistId) return pl;
          if (pl.tracks.some((t) => t.id === track.id)) return pl;
          return { ...pl, tracks: [...pl.tracks, track] };
        }),
      }));
    },
    [commitMutation]
  );

  const removeTrackFromPlaylist = useCallback(
    (playlistId: string, trackId: string) => {
      commitMutation((prev) => ({
        ...prev,
        playlists: prev.playlists.map((pl) => {
          if (pl.id !== playlistId) return pl;
          return { ...pl, tracks: pl.tracks.filter((t) => t.id !== trackId) };
        }),
      }));
    },
    [commitMutation]
  );

  const importYoutubePlaylist = useCallback(
    async (url: string): Promise<{ playlist: Playlist; elapsedMs: number } | null> => {
      const clean = url.trim();
      if (!clean) {
        setLibraryError('Vui lòng dán đường dẫn hoặc mã YouTube Playlist công khai.');
        return null;
      }

      setIsImporting(true);
      setLibraryError(null);
      try {
        const result = await apiService.importYoutubePlaylist(clean);
        if (result.tracks.length === 0) {
          throw new Error('Playlist trống hoặc đang ở chế độ riêng tư.');
        }

        const importedPlaylist: Playlist = {
          id: `pl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
          title: result.title,
          youtubePlaylistId: result.youtubePlaylistId,
          tracks: result.tracks,
          createdAt: Date.now(),
        };

        commitMutation((prev) => ({
          ...prev,
          playlists: [importedPlaylist, ...prev.playlists],
        }));

        return { playlist: importedPlaylist, elapsedMs: result.elapsedMs };
      } catch (err) {
        setLibraryError(
          err instanceof Error ? err.message : 'Không thể import YouTube Playlist.'
        );
        return null;
      } finally {
        setIsImporting(false);
      }
    },
    [commitMutation]
  );

  const upsertJoinedRoom = useCallback(
    (entry: {
      roomPin: string;
      hostName?: string | null;
      lastTrackTitle?: string | null;
      bumpTimestamp?: boolean;
    }) => {
      const pin = String(entry.roomPin || '')
        .replace(/\D/g, '')
        .slice(0, 6);
      if (pin.length !== 6 || pin === '000000') return;

      commitMutation((prev) => {
        const currentList = sanitizeJoinedRooms(prev.joinedRooms);
        const existing = currentList.find((r) => r.roomPin === pin);
        const nextHost =
          entry.hostName && entry.hostName.trim()
            ? entry.hostName.trim()
            : existing?.hostName ?? null;
        const nextTrack =
          entry.lastTrackTitle && entry.lastTrackTitle.trim()
            ? entry.lastTrackTitle.trim()
            : existing?.lastTrackTitle ?? null;

        // Avoid redundant broadcast if only metadata enrichment ran with identical values
        if (
          existing &&
          !entry.bumpTimestamp &&
          existing.hostName === nextHost &&
          existing.lastTrackTitle === nextTrack
        ) {
          return null;
        }

        const updatedItem: JoinedRoomHistoryItem = {
          roomPin: pin,
          hostName: nextHost,
          lastTrackTitle: nextTrack,
          lastJoinedAt:
            entry.bumpTimestamp || !existing ? Date.now() : existing.lastJoinedAt,
        };

        const nextList =
          entry.bumpTimestamp || !existing
            ? [updatedItem, ...currentList.filter((r) => r.roomPin !== pin)]
            : currentList.map((r) => (r.roomPin === pin ? updatedItem : r));

        return {
          ...prev,
          joinedRooms: nextList,
        };
      });
    },
    [commitMutation]
  );

  const removeJoinedRoom = useCallback(
    (roomPin: string) => {
      const pin = String(roomPin || '')
        .replace(/\D/g, '')
        .slice(0, 6);
      if (!pin) return;
      commitMutation((prev) => ({
        ...prev,
        joinedRooms: sanitizeJoinedRooms(prev.joinedRooms).filter(
          (r) => r.roomPin !== pin
        ),
      }));
    },
    [commitMutation]
  );

  const applySyncedLibrary = useCallback(
    (
      incoming: LibraryState,
      pushBackIfServerEmpty?: (localLib: LibraryState) => void
    ) => {
      const local = libraryRef.current;
      const incomingJoined = sanitizeJoinedRooms(incoming.joinedRooms);
      const localJoined = sanitizeJoinedRooms(local.joinedRooms);

      const incomingHasItems =
        incoming.likedTracks.length > 0 ||
        incoming.playlists.length > 0 ||
        incomingJoined.length > 0;
      const localHasItems =
        local.likedTracks.length > 0 ||
        local.playlists.length > 0 ||
        localJoined.length > 0;

      const serverUpdatedAt = Number(incoming.updatedAt) || 0;

      // Only push local data up if server room library has never been saved (updatedAt === 0)
      if (!incomingHasItems && localHasItems && serverUpdatedAt === 0) {
        pushBackIfServerEmpty?.(local);
        return;
      }

      if (serverUpdatedAt >= local.updatedAt || (incomingHasItems && local.updatedAt === 0)) {
        const normalized: LibraryState = {
          likedTracks: Array.isArray(incoming.likedTracks) ? incoming.likedTracks : [],
          playlists: Array.isArray(incoming.playlists) ? incoming.playlists : [],
          joinedRooms: incomingJoined,
          updatedAt: serverUpdatedAt || Date.now(),
        };
        libraryRef.current = normalized;
        setLibrary(normalized);
        storageService.saveLibrary(normalized).catch(() => {});
      }
    },
    []
  );

  const clearLibraryError = useCallback(() => {
    setLibraryError(null);
  }, []);

  return {
    likedTracks: library.likedTracks,
    playlists: library.playlists,
    joinedRooms: sanitizeJoinedRooms(library.joinedRooms),
    isImporting,
    libraryError,
    isLiked,
    toggleLike,
    createPlaylist,
    deletePlaylist,
    addTrackToPlaylist,
    removeTrackFromPlaylist,
    importYoutubePlaylist,
    upsertJoinedRoom,
    removeJoinedRoom,
    applySyncedLibrary,
    clearLibraryError,
  };
}
