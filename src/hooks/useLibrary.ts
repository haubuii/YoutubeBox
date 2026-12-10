import { useState, useEffect, useCallback, useRef } from 'react';
import { LibraryState, Playlist, Track } from '../types/music.types';
import { storageService } from '../services/storageService';
import { apiService } from '../services/apiService';

export interface UseLibraryResult {
  likedTracks: Track[];
  playlists: Playlist[];
  isImporting: boolean;
  libraryError: string | null;
  isLiked: (trackId: string) => boolean;
  toggleLike: (track: Track) => void;
  createPlaylist: (title: string) => Playlist | null;
  deletePlaylist: (playlistId: string) => void;
  addTrackToPlaylist: (playlistId: string, track: Track) => void;
  removeTrackFromPlaylist: (playlistId: string, trackId: string) => void;
  importYoutubePlaylist: (url: string) => Promise<{ playlist: Playlist; elapsedMs: number } | null>;
  applySyncedLibrary: (incoming: LibraryState, pushBackIfServerEmpty?: (lib: LibraryState) => void) => void;
  clearLibraryError: () => void;
}

export function useLibrary(
  onMutateBroadcast?: (nextLibrary: LibraryState) => void
): UseLibraryResult {
  const [library, setLibrary] = useState<LibraryState>({
    likedTracks: [],
    playlists: [],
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
      setLibrary(saved);
      libraryRef.current = saved;
    });
  }, []);

  const commitMutation = useCallback((producer: (prev: LibraryState) => LibraryState) => {
    const next = producer(libraryRef.current);
    const stamped: LibraryState = {
      ...next,
      updatedAt: Date.now(),
    };
    libraryRef.current = stamped;
    setLibrary(stamped);
    storageService.saveLibrary(stamped).catch(() => {});
    onMutateRef.current?.(stamped);
  }, []);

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

  const applySyncedLibrary = useCallback(
    (
      incoming: LibraryState,
      pushBackIfServerEmpty?: (localLib: LibraryState) => void
    ) => {
      const local = libraryRef.current;
      const incomingHasItems =
        incoming.likedTracks.length > 0 || incoming.playlists.length > 0;
      const localHasItems = local.likedTracks.length > 0 || local.playlists.length > 0;

      if (!incomingHasItems && localHasItems) {
        pushBackIfServerEmpty?.(local);
        return;
      }

      if (incomingHasItems || incoming.updatedAt > local.updatedAt) {
        const normalized: LibraryState = {
          likedTracks: Array.isArray(incoming.likedTracks) ? incoming.likedTracks : [],
          playlists: Array.isArray(incoming.playlists) ? incoming.playlists : [],
          updatedAt: Number(incoming.updatedAt) || Date.now(),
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
    isImporting,
    libraryError,
    isLiked,
    toggleLike,
    createPlaylist,
    deletePlaylist,
    addTrackToPlaylist,
    removeTrackFromPlaylist,
    importYoutubePlaylist,
    applySyncedLibrary,
    clearLibraryError,
  };
}
