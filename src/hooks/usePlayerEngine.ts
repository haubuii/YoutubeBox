import { useState, useEffect, useRef, useCallback } from 'react';
import { Platform } from 'react-native';
import {
  AudioPlayer,
  AudioPlaylist,
  AudioPlaylistStatus,
  AudioStatus,
  createAudioPlayer,
  createAudioPlaylist,
  requestNotificationPermissionsAsync,
  setAudioModeAsync,
  setIsAudioActiveAsync,
} from 'expo-audio';
import {
  ConnectedDevice,
  DeviceRole,
  LibraryState,
  PlaybackSnapshot,
  QueueMode,
  RemoteCommand,
  RepeatMode,
  ServerHealthStatus,
  Track,
  WsConnectionStatus,
  YoutubeAuthStatus,
} from '../types/music.types';
import { apiService, httpToWsUrl } from '../services/apiService';
import { directYoutubeClient } from '../services/directYoutubeClient';
import {
  installWebGestureUnlockHook,
  isDesktopWebBrowser,
  unlockWebAudioAndIframe,
  WebYoutubeIframeController,
} from '../services/webYoutubeIframePlayer';
import { DeviceIdentity, storageService } from '../services/storageService';

const PLAYER_PULSE_INTERVAL_MS = 3000;
let androidNotificationRequested = false;

async function ensureBackgroundAudioSession(): Promise<void> {
  try {
    await setAudioModeAsync({
      playsInSilentMode: true,
      shouldPlayInBackground: true,
      interruptionMode: 'doNotMixPersistent',
      allowsRecording: false,
      shouldRouteThroughEarpiece: false,
    });
    if (Platform.OS !== 'web') {
      await setIsAudioActiveAsync(true);
    }
    if (Platform.OS === 'android' && !androidNotificationRequested) {
      androidNotificationRequested = true;
      requestNotificationPermissionsAsync().catch(() => {});
    }
  } catch {
    // Web browsers ignore native audio session flags safely
  }
}

function registerBrowserMediaSession(
  track: Track,
  handlers: {
    onPlay: () => void;
    onPause: () => void;
    onPrev: () => void;
    onNext: () => void;
    onSeek: (sec: number) => void;
  }
): void {
  if (Platform.OS !== 'web' || typeof navigator === 'undefined') return;
  const ms = (navigator as unknown as {
    mediaSession?: {
      metadata?: unknown;
      setActionHandler?: (
        action: string,
        fn: ((details?: { seekTime?: number }) => void) | null
      ) => void;
    };
  }).mediaSession;
  if (!ms) return;

  try {
    const MediaMetadataCtor = (
      window as unknown as {
        MediaMetadata?: new (init: {
          title: string;
          artist: string;
          album: string;
          artwork: Array<{ src: string; sizes?: string; type?: string }>;
        }) => unknown;
      }
    ).MediaMetadata;

    if (MediaMetadataCtor) {
      ms.metadata = new MediaMetadataCtor({
        title: track.title,
        artist: track.artist,
        album: 'YoutubeBox',
        artwork: [
          {
            src: apiService.getLockScreenArtworkUrl(track),
            sizes: '480x360',
            type: 'image/jpeg',
          },
        ],
      });
    }

    ms.setActionHandler?.('play', () => handlers.onPlay());
    ms.setActionHandler?.('pause', () => handlers.onPause());
    ms.setActionHandler?.('previoustrack', () => handlers.onPrev());
    ms.setActionHandler?.('nexttrack', () => handlers.onNext());
    ms.setActionHandler?.('seekto', (details) => {
      if (details && typeof details.seekTime === 'number') {
        handlers.onSeek(details.seekTime);
      }
    });
  } catch {
    // Ignore partial browser MediaSession support
  }
}

function prewarmNextTrack(videoId: string): void {
  if (!videoId) return;
  if (Platform.OS !== 'web') {
    directYoutubeClient.prewarmOnDevice(videoId);
  } else if (!isDesktopWebBrowser()) {
    apiService.prewarmStream(videoId).catch(() => {});
  }
}

export interface UsePlayerEngineResult {
  currentTrack: Track | null;
  queue: Track[];
  queueMode: QueueMode;
  isRefreshingQueue: boolean;
  isPlaying: boolean;
  isBuffering: boolean;
  positionMs: number;
  durationMs: number;
  volume: number;
  repeatMode: RepeatMode;
  isShuffle: boolean;
  isAutoplay: boolean;
  playerError: string | null;

  roomCode: string;
  displayRoomPin: string;
  isPersonalRoom: boolean;
  isGuestSession: boolean;
  hostAccountName: string | null;
  deviceIdentity: DeviceIdentity;
  deviceRole: DeviceRole;
  activeSpeakerDevice: ConnectedDevice | null;
  activeSpeakerLabel: string;
  connectedDevices: ConnectedDevice[];
  wsStatus: WsConnectionStatus;
  wsRttMs: number | null;
  serverHealth: ServerHealthStatus | null;
  youtubeAuth: YoutubeAuthStatus;
  lastRemoteToast: string | null;

  playTrack: (track: Track, playlistQueue?: Track[]) => Promise<void>;
  playFromQueue: (track: Track) => Promise<void>;
  addToQueue: (track: Track) => void;
  removeFromQueue: (trackId: string) => void;
  togglePlayPause: () => Promise<void>;
  seekTo: (targetMs: number) => Promise<void>;
  nextTrack: () => Promise<void>;
  previousTrack: () => Promise<void>;
  setVolume: (nextVolume: number) => Promise<void>;
  toggleShuffle: () => void;
  cycleRepeatMode: () => void;
  toggleAutoplay: () => void;
  dismissError: () => void;

  setDeviceRole: (role: DeviceRole) => Promise<void>;
  selectOutputDevice: (targetDeviceId: string) => Promise<void>;
  removeConnectedDevice: (targetDeviceId: string, deviceName?: string) => void;
  isRefreshingDiscovery: boolean;
  joinRoom: (code: string) => Promise<void>;
  leaveGuestRoom: () => Promise<void>;
  regenerateRoom: () => Promise<void>;
  renameDevice: (name: string) => Promise<void>;
  refreshDiscovery: () => Promise<void>;
  updateServerUrl: (customUrl: string | null) => Promise<void>;
  startYoutubeLogin: () => Promise<YoutubeAuthStatus>;
  logoutYoutube: () => Promise<void>;
  refreshYoutubeAuth: () => Promise<YoutubeAuthStatus>;
  broadcastLibrary: (library: LibraryState) => void;
}

export function usePlayerEngine(
  onLibraryReceived?: (
    incoming: LibraryState,
    pushBackIfEmpty: (localLib: LibraryState) => void
  ) => void,
  onRecordJoinedRoom?: (entry: {
    roomPin: string;
    hostName?: string | null;
    lastTrackTitle?: string | null;
    bumpTimestamp?: boolean;
  }) => void
): UsePlayerEngineResult {
  const [currentTrack, setCurrentTrack] = useState<Track | null>(null);
  const [queue, setQueue] = useState<Track[]>([]);
  const [queueMode, setQueueMode] = useState<QueueMode>('radio');
  const [isRefreshingQueue, setIsRefreshingQueue] = useState<boolean>(false);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [isBuffering, setIsBuffering] = useState<boolean>(false);
  const [positionMs, setPositionMs] = useState<number>(0);
  const [durationMs, setDurationMs] = useState<number>(0);
  const [volume, setVolumeState] = useState<number>(1);
  const [repeatMode, setRepeatMode] = useState<RepeatMode>('off');
  const [isShuffle, setIsShuffle] = useState<boolean>(false);
  const [isAutoplay, setIsAutoplay] = useState<boolean>(true);
  const [playerError, setPlayerError] = useState<string | null>(null);

  const [roomCode, setRoomCode] = useState<string>('------');
  const [displayRoomPin, setDisplayRoomPin] = useState<string>('------');
  const [isPersonalRoom, setIsPersonalRoom] = useState<boolean>(false);
  const [isGuestSession, setIsGuestSession] = useState<boolean>(false);
  const [hostAccountName, setHostAccountName] = useState<string | null>(null);
  const [guestRoomOverride, setGuestRoomOverride] = useState<string | null>(null);

  const [deviceIdentity, setDeviceIdentity] = useState<DeviceIdentity>({
    deviceId: 'init',
    deviceName: 'YoutubeBox',
  });
  const [deviceRole, setDeviceRoleState] = useState<DeviceRole>('player');
  const [connectedDevices, setConnectedDevices] = useState<ConnectedDevice[]>([]);
  const [wsStatus, setWsStatus] = useState<WsConnectionStatus>('disconnected');
  const [wsRttMs, setWsRttMs] = useState<number | null>(null);
  const [serverHealth, setServerHealth] = useState<ServerHealthStatus | null>(null);
  const [youtubeAuth, setYoutubeAuth] = useState<YoutubeAuthStatus>({
    loggedIn: false,
    status: 'signed_out',
    account: null,
    pendingAuth: null,
    error: null,
  });
  const [lastRemoteToast, setLastRemoteToast] = useState<string | null>(null);
  const [isRefreshingDiscovery, setIsRefreshingDiscovery] = useState<boolean>(false);
  const [wsEpoch, setWsEpoch] = useState<number>(0);

  // Active Speaker engine refs (Native AudioPlaylist + Desktop Web YouTube IFrame + Web AudioPlayer fallback)
  const playerRef = useRef<AudioPlayer | null>(null);
  const nativePlaylistRef = useRef<AudioPlaylist | null>(null);
  const webYtIframeRef = useRef<WebYoutubeIframeController | null>(null);
  const statusSubRef = useRef<{ remove: () => void } | null>(null);
  const trackChangedSubRef = useRef<{ remove: () => void } | null>(null);
  const nativeLoadTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const localProgrammaticUntilRef = useRef<number>(0);

  // Silent Remote Mirror refs (keeps Dynamic Island & Lock Screen active when iPhone controls PC)
  const mirrorPlaylistRef = useRef<AudioPlaylist | null>(null);
  const mirrorStatusSubRef = useRef<{ remove: () => void } | null>(null);
  const mirrorTrackSubRef = useRef<{ remove: () => void } | null>(null);
  const mirrorTrackKeyRef = useRef<string>('');
  const mirrorGenRef = useRef<number>(0);
  const mirrorProgrammaticUntilRef = useRef<number>(0);
  const mirrorExpectedPlayingRef = useRef<boolean>(false);
  const mirrorLastTimeMsRef = useRef<number>(0);
  const mirrorDurationMsRef = useRef<number>(0);
  const mirrorProbedHealthRef = useRef<boolean>(false);

  const authSessionIdRef = useRef<string>('');
  const guestOverrideRef = useRef<string | null>(null);
  const isGuestSessionRef = useRef<boolean>(false);
  const youtubeAuthRef = useRef<YoutubeAuthStatus>(youtubeAuth);

  const wsRef = useRef<WebSocket | null>(null);
  const loadGenRef = useRef<number>(0);
  const loadingTrackIdRef = useRef<string | null>(null);
  const lastPulseAtRef = useRef<number>(0);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const remoteAnchorRef = useRef<{ positionMs: number; at: number }>({
    positionMs: 0,
    at: Date.now(),
  });

  const currentTrackRef = useRef<Track | null>(null);
  const queueRef = useRef<Track[]>([]);
  const queueModeRef = useRef<QueueMode>('radio');
  const manualPinnedRef = useRef<Track[]>([]);
  const radioBackStackRef = useRef<Track[]>([]);
  const radioFetchGenRef = useRef<number>(0);
  const isPlayingRef = useRef<boolean>(false);
  const positionMsRef = useRef<number>(0);
  const durationMsRef = useRef<number>(0);
  const volumeRef = useRef<number>(1);
  const repeatModeRef = useRef<RepeatMode>('off');
  const isShuffleRef = useRef<boolean>(false);
  const isAutoplayRef = useRef<boolean>(true);
  const playedHistoryRef = useRef<string[]>([]);
  const deviceRoleRef = useRef<DeviceRole>('player');
  const roomCodeRef = useRef<string>(roomCode);
  const identityRef = useRef<DeviceIdentity>(deviceIdentity);
  const onLibraryReceivedRef = useRef(onLibraryReceived);
  const onRecordJoinedRoomRef = useRef(onRecordJoinedRoom);
  const manualVisitedPinRef = useRef<string | null>(null);
  const kickedPausedRef = useRef<boolean>(false);

  currentTrackRef.current = currentTrack;
  queueRef.current = queue;
  queueModeRef.current = queueMode;
  isPlayingRef.current = isPlaying;
  positionMsRef.current = positionMs;
  durationMsRef.current = durationMs;
  volumeRef.current = volume;
  repeatModeRef.current = repeatMode;
  isShuffleRef.current = isShuffle;
  isAutoplayRef.current = isAutoplay;
  deviceRoleRef.current = deviceRole;
  roomCodeRef.current = roomCode;
  identityRef.current = deviceIdentity;
  guestOverrideRef.current = guestRoomOverride;
  isGuestSessionRef.current = isGuestSession;
  youtubeAuthRef.current = youtubeAuth;
  onLibraryReceivedRef.current = onLibraryReceived;
  onRecordJoinedRoomRef.current = onRecordJoinedRoom;

  const activeSpeakerDevice =
    connectedDevices.find((d) => d.role === 'player') ?? null;

  const activeSpeakerLabel =
    deviceRole === 'player'
      ? 'Thiết bị này'
      : activeSpeakerDevice
      ? activeSpeakerDevice.deviceName
      : 'Chưa chọn Loa';

  const activeSpeakerLabelRef = useRef<string>(activeSpeakerLabel);
  activeSpeakerLabelRef.current = activeSpeakerLabel;

  const getCurrentActorName = useCallback((): string => {
    return youtubeAuthRef.current.account?.name || identityRef.current.deviceName;
  }, []);

  const showRemoteToast = useCallback((message: string) => {
    setLastRemoteToast(message);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => {
      setLastRemoteToast(null);
    }, 2400);
  }, []);

  const sendWsJson = useCallback((payload: Record<string, unknown>): boolean => {
    const sock = wsRef.current;
    if (sock && sock.readyState === WebSocket.OPEN) {
      sock.send(JSON.stringify(payload));
      return true;
    }
    return false;
  }, []);

  const pushPlayerSnapshot = useCallback(
    (overrides: Partial<PlaybackSnapshot> = {}) => {
      if (deviceRoleRef.current !== 'player') return;
      const snapshot: PlaybackSnapshot = {
        currentTrack:
          overrides.currentTrack !== undefined
            ? overrides.currentTrack
            : currentTrackRef.current,
        queue: overrides.queue !== undefined ? overrides.queue : queueRef.current,
        queueMode:
          overrides.queueMode !== undefined
            ? overrides.queueMode
            : queueModeRef.current,
        isPlaying:
          overrides.isPlaying !== undefined ? overrides.isPlaying : isPlayingRef.current,
        positionMs:
          overrides.positionMs !== undefined ? overrides.positionMs : positionMsRef.current,
        durationMs:
          overrides.durationMs !== undefined ? overrides.durationMs : durationMsRef.current,
        volume: overrides.volume !== undefined ? overrides.volume : volumeRef.current,
        repeatMode:
          overrides.repeatMode !== undefined ? overrides.repeatMode : repeatModeRef.current,
        isShuffle:
          overrides.isShuffle !== undefined ? overrides.isShuffle : isShuffleRef.current,
        isAutoplay:
          overrides.isAutoplay !== undefined
            ? overrides.isAutoplay
            : isAutoplayRef.current,
        updatedAt: Date.now(),
      };
      sendWsJson({ type: 'player_state', playback: snapshot });
    },
    [sendWsJson]
  );

  const sendRemoteCommand = useCallback(
    (command: RemoteCommand) => {
      sendWsJson({ type: 'remote_command', command });
    },
    [sendWsJson]
  );

  const unloadRemoteMirrorPlayer = useCallback(() => {
    mirrorGenRef.current += 1;
    mirrorTrackKeyRef.current = '';

    if (mirrorStatusSubRef.current) {
      try {
        mirrorStatusSubRef.current.remove();
      } catch {
        // Ignore listener removal errors
      }
      mirrorStatusSubRef.current = null;
    }

    if (mirrorTrackSubRef.current) {
      try {
        mirrorTrackSubRef.current.remove();
      } catch {
        // Ignore listener removal errors
      }
      mirrorTrackSubRef.current = null;
    }

    const activeMirror = mirrorPlaylistRef.current;
    mirrorPlaylistRef.current = null;
    if (activeMirror) {
      try {
        activeMirror.pause();
        activeMirror.clearLockScreenControls();
        activeMirror.destroy();
      } catch {
        // Ignore already released playlist
      }
    }
  }, []);

  const syncRemoteMirrorPlayback = useCallback(
    (targetPlaying: boolean, targetPositionMs: number, forceSeek: boolean = false) => {
      if (Platform.OS === 'web') return;
      const mirror = mirrorPlaylistRef.current;
      if (!mirror) return;

      mirrorExpectedPlayingRef.current = targetPlaying;
      const safeMs = Math.max(0, Number.isFinite(targetPositionMs) ? targetPositionMs : 0);
      const driftMs = Math.abs(safeMs - mirrorLastTimeMsRef.current);

      if (forceSeek || driftMs > 3500) {
        mirrorProgrammaticUntilRef.current = Date.now() + 950;
        mirrorLastTimeMsRef.current = safeMs;
        mirror.seekTo(safeMs / 1000).catch(() => {});
      }

      try {
        if (mirror.playing !== targetPlaying) {
          mirrorProgrammaticUntilRef.current = Date.now() + 950;
          if (targetPlaying) {
            mirror.play();
          } else {
            mirror.pause();
          }
        }
      } catch {
        // Ignore transient native mirror state mutation errors
      }
    },
    []
  );

  const unloadLocalPlayer = useCallback((preserveLockScreen: boolean = false) => {
    if (nativeLoadTimeoutRef.current) {
      clearTimeout(nativeLoadTimeoutRef.current);
      nativeLoadTimeoutRef.current = null;
    }

    if (statusSubRef.current) {
      try {
        statusSubRef.current.remove();
      } catch {
        // Ignore
      }
      statusSubRef.current = null;
    }

    if (trackChangedSubRef.current) {
      try {
        trackChangedSubRef.current.remove();
      } catch {
        // Ignore
      }
      trackChangedSubRef.current = null;
    }

    const activeYtIframe = webYtIframeRef.current;
    webYtIframeRef.current = null;
    loadingTrackIdRef.current = null;
    if (activeYtIframe) {
      activeYtIframe.destroy();
    }

    const activePlaylist = nativePlaylistRef.current;
    nativePlaylistRef.current = null;
    if (activePlaylist) {
      try {
        activePlaylist.pause();
        if (!preserveLockScreen) {
          activePlaylist.clearLockScreenControls();
        }
        activePlaylist.destroy();
      } catch {
        // Ignore
      }
    }

    const activePlayer = playerRef.current;
    playerRef.current = null;
    if (activePlayer) {
      try {
        activePlayer.pause();
        if (!preserveLockScreen) {
          activePlayer.clearLockScreenControls();
        }
        activePlayer.remove();
      } catch {
        // Ignore
      }
    }
  }, []);

  const onTrackEndedRef = useRef<() => void>(() => {});
  const onLockScreenNextRef = useRef<() => void>(() => {});
  const onLockScreenPrevRef = useRef<(fromSlotZero: boolean) => void>(() => {});

  const loadLocalAudio = useCallback(
    async (
      track: Track,
      startMs: number = 0,
      shouldPlay: boolean = true,
      forceRefresh: boolean = false
    ): Promise<void> => {
      const gen = ++loadGenRef.current;
      loadingTrackIdRef.current = track.id;
      setIsBuffering(true);
      setPlayerError(null);

      unloadRemoteMirrorPlayer();
      unloadLocalPlayer();
      loadingTrackIdRef.current = track.id;
      await ensureBackgroundAudioSession();

      const metaDurationMs = Math.max(0, (track.durationSeconds || 0) * 1000);
      if (metaDurationMs > 0) {
        setDurationMs(metaDurationMs);
      }

      const lockMetadata = {
        title: track.title,
        artist: track.artist,
        albumTitle: 'YoutubeBox',
        artworkUrl: apiService.getLockScreenArtworkUrl(track),
      };

      try {
        // =========================================================================
        // 1. NATIVE iOS / ANDROID: Direct On-Device InnerTube (0 Server Bandwidth!)
        //    + Automatic Seamless Fallback to Server `.m4a` Proxy
        // =========================================================================
        if (Platform.OS !== 'web') {
          let streamUrl = await directYoutubeClient.resolveOnDeviceAudioUrl(
            track.id,
            forceRefresh
          );
          if (!streamUrl) {
            streamUrl = await apiService.getStreamProxyUrl(track.id, forceRefresh);
          }
          if (gen !== loadGenRef.current) return;

          // If 3-slot AudioPlaylist stalled or failed on first attempt (`forceRefresh === true`),
          // fall back to direct single-item AudioPlayer (which also surfaces native AVPlayer errors!)
          if (forceRefresh) {
            apiService.reportClientDiag('ios_fallback_single_start', {
              videoId: track.id,
            });
            const singlePlayer = createAudioPlayer(
              { uri: streamUrl },
              {
                updateInterval: 400,
                keepAudioSessionActive: true,
              }
            );
            singlePlayer.volume = volumeRef.current;
            let pendingSeekSec = startMs > 800 ? startMs / 1000 : 0;
            let reportedSinglePlaying = false;

            const sub = singlePlayer.addListener(
              'playbackStatusUpdate',
              (status: AudioStatus) => {
                if (gen !== loadGenRef.current) return;
                if (status.error) {
                  apiService.reportClientDiag('ios_single_error', {
                    videoId: track.id,
                    error: String(status.error),
                  });
                  setIsBuffering(false);
                  setIsPlaying(false);
                  isPlayingRef.current = false;
                  setPlayerError(`Lỗi phát âm thanh trên iOS: ${String(status.error)}`);
                  return;
                }
                if (status.isLoaded && pendingSeekSec > 0) {
                  const s = pendingSeekSec;
                  pendingSeekSec = 0;
                  singlePlayer.seekTo(s).catch(() => {});
                }
                setIsBuffering(!status.isLoaded || Boolean(status.isBuffering));
                const nowPlaying = Boolean(status.playing);
                setIsPlaying(nowPlaying);
                isPlayingRef.current = nowPlaying;

                const currentMs = Math.max(0, Math.round((status.currentTime || 0) * 1000));
                setPositionMs(currentMs);
                positionMsRef.current = currentMs;

                if (nowPlaying && currentMs > 50 && !reportedSinglePlaying) {
                  reportedSinglePlaying = true;
                  apiService.reportClientDiag('ios_single_playing', {
                    videoId: track.id,
                    currentMs,
                  });
                }

                const reportedDurMs = Math.round((status.duration || 0) * 1000);
                if (reportedDurMs > 0 && Number.isFinite(reportedDurMs)) {
                  setDurationMs(reportedDurMs);
                  durationMsRef.current = reportedDurMs;
                }

                if (
                  nowPlaying &&
                  Date.now() - lastPulseAtRef.current >= PLAYER_PULSE_INTERVAL_MS
                ) {
                  lastPulseAtRef.current = Date.now();
                  pushPlayerSnapshot({
                    currentTrack: track,
                    isPlaying: true,
                    positionMs: currentMs,
                  });
                }

                if (status.didJustFinish && !status.loop) {
                  onTrackEndedRef.current();
                }
              }
            );

            playerRef.current = singlePlayer;
            statusSubRef.current = sub;
            if (shouldPlay) {
              singlePlayer.play();
            } else {
              setIsBuffering(false);
            }
            setIsPlaying(shouldPlay);
            isPlayingRef.current = shouldPlay;
            try {
              singlePlayer.setActiveForLockScreen(true, lockMetadata, {
                isLiveStream: false,
                showSeekForward: true,
                showSeekBackward: true,
              });
            } catch {
              // Ignore
            }
            return;
          }

          const canUseWavSentinel = apiService.supportsRemoteMirror();
          const prevSentinelUrl = canUseWavSentinel
            ? await apiService.getSilentMirrorWavUrl(`prev-${track.id}`, 12)
            : streamUrl;
          const nextSentinelUrl = canUseWavSentinel
            ? await apiService.getSilentMirrorWavUrl(`next-${track.id}`, 12)
            : streamUrl;

          if (gen !== loadGenRef.current) return;

          const playlist = createAudioPlaylist({
            sources: [
              { uri: prevSentinelUrl, name: 'Previous' },
              { uri: streamUrl, name: track.title },
              { uri: nextSentinelUrl, name: 'Next' },
            ],
            updateInterval: 400,
            loop: 'none',
          });

          playlist.volume = volumeRef.current;
          localProgrammaticUntilRef.current = Date.now() + 950;
          playlist.skipTo(1);

          playlist.play();
          if (!shouldPlay) {
            playlist.pause();
            setIsBuffering(false);
          }
          setIsPlaying(shouldPlay);
          isPlayingRef.current = shouldPlay;

          try {
            playlist.setActiveForLockScreen(true, lockMetadata, {
              isLiveStream: false,
              showNextTrack: true,
              showPreviousTrack: true,
              showSeekForward: false,
              showSeekBackward: false,
            });
          } catch {
            // Non-critical lock screen metadata registration
          }

          let hasLoadedSlotOne = false;
          let hasStartedSlotOne = false;
          let pendingInitialSeekSec = startMs > 800 ? startMs / 1000 : 0;
          let lastTickMs = Math.max(0, startMs);

          if (!forceRefresh) {
            nativeLoadTimeoutRef.current = setTimeout(() => {
              if (gen === loadGenRef.current && !hasStartedSlotOne) {
                apiService.reportClientDiag('ios_playlist_stall_timeout', {
                  videoId: track.id,
                  hasLoadedSlotOne,
                });
                loadLocalAudio(track, startMs, shouldPlay, true).catch(() => {});
              }
            }, 6000);
          }

          const statusSub = playlist.addListener(
            'playlistStatusUpdate',
            (status: AudioPlaylistStatus) => {
              if (gen !== loadGenRef.current) return;
              if (status.currentIndex !== 1) return;

              if (status.isLoaded && !hasLoadedSlotOne) {
                hasLoadedSlotOne = true;
                try {
                  playlist.updateLockScreenMetadata(lockMetadata);
                } catch {
                  // Ignore metadata update error
                }
              }

              const actuallyStarted = !shouldPlay
                ? Boolean(status.isLoaded)
                : Boolean(status.playing) && (status.currentTime || 0) > 0.05;

              if (actuallyStarted && !hasStartedSlotOne) {
                hasStartedSlotOne = true;
                if (nativeLoadTimeoutRef.current) {
                  clearTimeout(nativeLoadTimeoutRef.current);
                  nativeLoadTimeoutRef.current = null;
                }
                apiService.reportClientDiag('ios_playlist_playing', {
                  videoId: track.id,
                  durationSec: Math.round(status.duration || 0),
                });
              }

              if (status.isLoaded && pendingInitialSeekSec > 0) {
                const targetSec = pendingInitialSeekSec;
                pendingInitialSeekSec = 0;
                localProgrammaticUntilRef.current = Date.now() + 900;
                playlist.seekTo(targetSec).catch(() => {});
              }

              setIsBuffering(!status.isLoaded || Boolean(status.isBuffering));

              const nowPlaying = Boolean(status.playing);
              const prevPlaying = isPlayingRef.current;
              setIsPlaying(nowPlaying);
              isPlayingRef.current = nowPlaying;

              const currentMs = Math.max(0, Math.round((status.currentTime || 0) * 1000));
              const prevTickMs = lastTickMs;
              lastTickMs = currentMs;
              setPositionMs(currentMs);
              positionMsRef.current = currentMs;

              const reportedDurMs = Math.round((status.duration || 0) * 1000);
              if (reportedDurMs > 0 && Number.isFinite(reportedDurMs)) {
                setDurationMs(reportedDurMs);
                durationMsRef.current = reportedDurMs;
              }

              const outsideProgrammaticWindow =
                hasStartedSlotOne && Date.now() >= localProgrammaticUntilRef.current;
              const externalPlayToggled =
                outsideProgrammaticWindow && nowPlaying !== prevPlaying;
              const externalLockScrubbed =
                outsideProgrammaticWindow && Math.abs(currentMs - prevTickMs) > 3200;

              if (
                externalPlayToggled ||
                externalLockScrubbed ||
                (nowPlaying &&
                  Date.now() - lastPulseAtRef.current >= PLAYER_PULSE_INTERVAL_MS)
              ) {
                lastPulseAtRef.current = Date.now();
                pushPlayerSnapshot({
                  currentTrack: track,
                  isPlaying: nowPlaying,
                  positionMs: currentMs,
                });
              }
            }
          );

          const trackSub = playlist.addListener(
            'trackChanged',
            ({ currentIndex }: { previousIndex: number; currentIndex: number }) => {
              if (gen !== loadGenRef.current) return;
              if (currentIndex === 1) return;

              // If AVQueuePlayer auto-skipped Slot 1 to Slot 2 before Slot 1 ever started playing,
              // immediately fall back to single-item AudioPlayer instead of swallowing the failure!
              if (currentIndex === 2 && !hasStartedSlotOne) {
                if (nativeLoadTimeoutRef.current) {
                  clearTimeout(nativeLoadTimeoutRef.current);
                  nativeLoadTimeoutRef.current = null;
                }
                apiService.reportClientDiag('ios_playlist_slot1_skipped', {
                  videoId: track.id,
                });
                loadLocalAudio(track, startMs, shouldPlay, true).catch(() => {});
                return;
              }

              if (Date.now() < localProgrammaticUntilRef.current) return;

              if (currentIndex === 2) {
                const knownDur = durationMsRef.current || metaDurationMs;
                const finishedNaturally =
                  knownDur > 0 && lastTickMs >= Math.max(0, knownDur - 2400);
                if (finishedNaturally) {
                  onTrackEndedRef.current();
                } else {
                  onLockScreenNextRef.current();
                }
                return;
              }

              if (currentIndex === 0) {
                if (lastTickMs > 4000) {
                  localProgrammaticUntilRef.current = Date.now() + 950;
                  lastTickMs = 0;
                  setPositionMs(0);
                  positionMsRef.current = 0;
                  playlist.skipTo(1);
                  if (isPlayingRef.current) {
                    playlist.play();
                  }
                  try {
                    playlist.updateLockScreenMetadata(lockMetadata);
                  } catch {
                    // Ignore
                  }
                  pushPlayerSnapshot({
                    currentTrack: track,
                    positionMs: 0,
                    isPlaying: isPlayingRef.current,
                  });
                } else {
                  onLockScreenPrevRef.current(true);
                }
              }
            }
          );

          nativePlaylistRef.current = playlist;
          statusSubRef.current = statusSub;
          trackChangedSubRef.current = trackSub;
          return;
        }

        // =========================================================================
        // 2. ALL WEB BROWSERS (Desktop & Mobile Safari/Chrome):
        //    Official YouTube IFrame Engine (0 Server Bandwidth, 0 Edge 502 blocks!)
        //    + Seamless Auto-Fallback to `.m4a` Proxy on VEVO/150 Embed Restriction
        // =========================================================================
        if (!forceRefresh) {
          const ytController = new WebYoutubeIframeController(
            track.id,
            startMs > 800 ? startMs / 1000 : 0,
            shouldPlay,
            volumeRef.current,
            (status) => {
              if (gen !== loadGenRef.current) return;

              setIsBuffering(!status.isLoaded || status.isBuffering);
              setIsPlaying(status.playing);
              isPlayingRef.current = status.playing;
              if (status.playing) {
                setPlayerError(null);
              }

              const currentMs = Math.max(0, Math.round(status.currentTime * 1000));
              setPositionMs(currentMs);
              positionMsRef.current = currentMs;

              const reportedDurMs = Math.round(status.duration * 1000);
              if (reportedDurMs > 0 && Number.isFinite(reportedDurMs)) {
                setDurationMs(reportedDurMs);
                durationMsRef.current = reportedDurMs;
              }

              if (
                status.playing &&
                Date.now() - lastPulseAtRef.current >= PLAYER_PULSE_INTERVAL_MS
              ) {
                lastPulseAtRef.current = Date.now();
                pushPlayerSnapshot({
                  currentTrack: track,
                  isPlaying: true,
                  positionMs: currentMs,
                });
              }

              if (status.didJustFinish) {
                onTrackEndedRef.current();
              }
            },
            (_reason) => {
              // Seamless fallback to `.m4a` proxy stream (e.g. VEVO embed error 101/150)
              if (gen !== loadGenRef.current) return;
              loadLocalAudio(track, positionMsRef.current || startMs, shouldPlay, true).catch(
                () => {}
              );
            },
            () => {
              if (gen !== loadGenRef.current) return;
              setIsBuffering(false);
              setIsPlaying(false);
              isPlayingRef.current = false;
              setPlayerError(
                'Trình duyệt chặn tự phát âm thanh từ xa: Hãy chạm nút Play (▶) trên màn hình thiết bị này 1 lần để bật loa.'
              );
            }
          );

          webYtIframeRef.current = ytController;
          setIsPlaying(shouldPlay);
          isPlayingRef.current = shouldPlay;

          registerBrowserMediaSession(track, {
            onPlay: () => {
              ytController.play();
              setIsPlaying(true);
              isPlayingRef.current = true;
              pushPlayerSnapshot({ isPlaying: true });
            },
            onPause: () => {
              ytController.pause();
              setIsPlaying(false);
              isPlayingRef.current = false;
              pushPlayerSnapshot({ isPlaying: false });
            },
            onPrev: () => onLockScreenPrevRef.current(false),
            onNext: () => onLockScreenNextRef.current(),
            onSeek: (sec) => {
              const ms = Math.max(0, Math.round(sec * 1000));
              ytController.seekTo(sec);
              setPositionMs(ms);
              positionMsRef.current = ms;
              pushPlayerSnapshot({ positionMs: ms });
            },
          });
          return;
        }

        // =========================================================================
        // 3. MOBILE WEB & EMBED-RESTRICTED DESKTOP FALLBACK (`.m4a` HTML5 Audio)
        // =========================================================================
        const streamUrl = await apiService.getStreamProxyUrl(track.id, false);
        if (gen !== loadGenRef.current) return;

        const player = createAudioPlayer(
          { uri: streamUrl },
          {
            updateInterval: 400,
            keepAudioSessionActive: true,
          }
        );

        player.volume = volumeRef.current;

        let retriedOnError = false;
        let pendingInitialSeekSec = startMs > 800 ? startMs / 1000 : 0;

        const subscription = player.addListener(
          'playbackStatusUpdate',
          (status: AudioStatus) => {
            if (gen !== loadGenRef.current) return;

            if (status.error) {
              const errMsg = String(status.error);
              const isAutoplayBlocked =
                errMsg.toLowerCase().includes("didn't interact") ||
                errMsg.toLowerCase().includes('notallowederror') ||
                errMsg.toLowerCase().includes('user agent');

              if (isAutoplayBlocked) {
                setIsBuffering(false);
                setIsPlaying(false);
                setPlayerError(
                  'Trình duyệt chặn tự phát âm thanh: Hãy bấm nút Play (▶) trên màn hình Web này 1 lần để cấp quyền Loa chính.'
                );
                return;
              }

              if (!retriedOnError) {
                retriedOnError = true;
                apiService
                  .getStreamProxyUrl(track.id, true)
                  .then((freshUrl) => {
                    if (gen === loadGenRef.current && playerRef.current === player) {
                      player.replace({ uri: freshUrl });
                      if (shouldPlay) player.play();
                    }
                  })
                  .catch(() => {});
                return;
              }
              setIsBuffering(false);
              setIsPlaying(false);
              setPlayerError(`Lỗi luồng âm thanh: ${errMsg}`);
              return;
            }

            if (status.isLoaded && pendingInitialSeekSec > 0) {
              const targetSec = pendingInitialSeekSec;
              pendingInitialSeekSec = 0;
              player.seekTo(targetSec).catch(() => {});
            }

            setIsBuffering(!status.isLoaded || Boolean(status.isBuffering));
            setIsPlaying(Boolean(status.playing));
            isPlayingRef.current = Boolean(status.playing);

            const currentMs = Math.max(0, Math.round((status.currentTime || 0) * 1000));
            setPositionMs(currentMs);
            positionMsRef.current = currentMs;

            const reportedDurMs = Math.round((status.duration || 0) * 1000);
            if (reportedDurMs > 0 && Number.isFinite(reportedDurMs)) {
              setDurationMs(reportedDurMs);
              durationMsRef.current = reportedDurMs;
            }

            if (
              status.playing &&
              Date.now() - lastPulseAtRef.current >= PLAYER_PULSE_INTERVAL_MS
            ) {
              lastPulseAtRef.current = Date.now();
              pushPlayerSnapshot({
                currentTrack: track,
                isPlaying: true,
                positionMs: currentMs,
              });
            }

            if (status.didJustFinish && !status.loop) {
              onTrackEndedRef.current();
            }
          }
        );

        playerRef.current = player;
        statusSubRef.current = subscription;

        if (shouldPlay) {
          player.play();
        } else {
          setIsBuffering(false);
        }
        setIsPlaying(shouldPlay);

        try {
          player.setActiveForLockScreen(true, lockMetadata, {
            isLiveStream: false,
            showSeekForward: true,
            showSeekBackward: true,
          });
        } catch {
          // Ignore unsupported browser MediaSession options
        }
      } catch (err) {
        if (gen !== loadGenRef.current) return;
        if (!forceRefresh) {
          return loadLocalAudio(track, startMs, shouldPlay, true);
        }
        setIsBuffering(false);
        setIsPlaying(false);
        const msg = err instanceof Error ? err.message : 'Lỗi kết nối luồng nhạc';
        setPlayerError(`Không thể phát "${track.title}" (${msg}).`);
      }
    },
    [pushPlayerSnapshot, unloadLocalPlayer, unloadRemoteMirrorPlayer]
  );

  const refreshRadioRecommendations = useCallback(
    (seedTrack: Track) => {
      const radioGen = ++radioFetchGenRef.current;
      setIsRefreshingQueue(true);

      apiService
        .getRadioTracks(seedTrack.id, playedHistoryRef.current, 15)
        .then((radioTracks) => {
          if (radioGen !== radioFetchGenRef.current) return;
          if (currentTrackRef.current?.id !== seedTrack.id) return;
          if (queueModeRef.current !== 'radio') return;

          const pinned = manualPinnedRef.current.filter((p) => p.id !== seedTrack.id);
          const takenIds = new Set([seedTrack.id, ...pinned.map((p) => p.id)]);
          const freshSimilar = radioTracks.filter((r) => !takenIds.has(r.id));
          const refreshedQueue = [seedTrack, ...pinned, ...freshSimilar];

          setQueue(refreshedQueue);
          queueRef.current = refreshedQueue;
          if (refreshedQueue[1]) {
            prewarmNextTrack(refreshedQueue[1].id);
          }
          pushPlayerSnapshot({
            queue: refreshedQueue,
            queueMode: 'radio',
          });
        })
        .catch(() => {})
        .finally(() => {
          if (radioGen === radioFetchGenRef.current) {
            setIsRefreshingQueue(false);
          }
        });
    },
    [pushPlayerSnapshot]
  );

  const executePlayTrackLocal = useCallback(
    async (
      track: Track,
      playlistQueue?: Track[],
      modeOverride?: QueueMode,
      recordBackStack: boolean = true,
      skipRadioFetch: boolean = false
    ) => {
      const effectiveMode: QueueMode = modeOverride
        ? modeOverride
        : playlistQueue && playlistQueue.length > 0
        ? 'playlist'
        : 'radio';

      const prevActive = currentTrackRef.current;
      if (recordBackStack && prevActive && prevActive.id !== track.id) {
        radioBackStackRef.current = [
          ...radioBackStackRef.current.filter((t) => t.id !== prevActive.id).slice(-25),
          prevActive,
        ];
      }

      if (!playedHistoryRef.current.includes(track.id)) {
        playedHistoryRef.current = [...playedHistoryRef.current.slice(-40), track.id];
      }

      manualPinnedRef.current = manualPinnedRef.current.filter((t) => t.id !== track.id);

      let targetQueue: Track[];
      if (effectiveMode === 'playlist') {
        radioFetchGenRef.current += 1;
        setIsRefreshingQueue(false);
        targetQueue =
          playlistQueue && playlistQueue.length > 0
            ? playlistQueue
            : queueRef.current.some((t) => t.id === track.id)
            ? queueRef.current
            : [track];
      } else {
        targetQueue = [track, ...manualPinnedRef.current];
      }

      setQueueMode(effectiveMode);
      queueModeRef.current = effectiveMode;
      setQueue(targetQueue);
      queueRef.current = targetQueue;
      setCurrentTrack(track);
      currentTrackRef.current = track;
      setPositionMs(0);
      positionMsRef.current = 0;
      const dur = Math.max(0, (track.durationSeconds || 0) * 1000);
      setDurationMs(dur);
      durationMsRef.current = dur;
      setIsPlaying(true);
      isPlayingRef.current = true;

      if (effectiveMode === 'playlist') {
        const idx = targetQueue.findIndex((t) => t.id === track.id);
        if (idx >= 0 && idx + 1 < targetQueue.length) {
          prewarmNextTrack(targetQueue[idx + 1].id);
        }
      } else if (isAutoplayRef.current && !skipRadioFetch) {
        refreshRadioRecommendations(track);
      }

      pushPlayerSnapshot({
        currentTrack: track,
        queue: targetQueue,
        queueMode: effectiveMode,
        isPlaying: true,
        positionMs: 0,
        durationMs: dur,
      });

      await loadLocalAudio(track, 0, true, false);
    },
    [loadLocalAudio, pushPlayerSnapshot, refreshRadioRecommendations]
  );

  const executeTogglePlayLocal = useCallback(async () => {
    const active = currentTrackRef.current;
    if (!active) return;

    const nextPlay = !isPlayingRef.current;
    setIsPlaying(nextPlay);
    isPlayingRef.current = nextPlay;

    const activePlayable =
      nativePlaylistRef.current ?? webYtIframeRef.current ?? playerRef.current;
    if (activePlayable) {
      try {
        localProgrammaticUntilRef.current = Date.now() + 850;
        if (nextPlay) activePlayable.play();
        else activePlayable.pause();
      } catch {
        await loadLocalAudio(active, positionMsRef.current, nextPlay, false);
      }
    } else {
      await loadLocalAudio(active, positionMsRef.current, nextPlay, false);
    }

    pushPlayerSnapshot({ isPlaying: nextPlay });
  }, [loadLocalAudio, pushPlayerSnapshot]);

  const executeSeekLocal = useCallback(
    async (targetMs: number) => {
      if (!Number.isFinite(targetMs)) return;
      const clamped = Math.max(
        0,
        durationMsRef.current > 0 ? Math.min(targetMs, durationMsRef.current) : targetMs
      );
      setPositionMs(clamped);
      positionMsRef.current = clamped;
      localProgrammaticUntilRef.current = Date.now() + 850;

      if (nativePlaylistRef.current) {
        await nativePlaylistRef.current.seekTo(clamped / 1000).catch(() => {});
      } else if (webYtIframeRef.current) {
        await webYtIframeRef.current.seekTo(clamped / 1000).catch(() => {});
      } else if (playerRef.current) {
        await playerRef.current.seekTo(clamped / 1000).catch(() => {});
      }
      pushPlayerSnapshot({ positionMs: clamped });
    },
    [pushPlayerSnapshot]
  );

  const executeNextLocal = useCallback(async () => {
    const list = queueRef.current;
    const active = currentTrackRef.current;
    if (!active) return;

    if (queueModeRef.current === 'radio') {
      const candidates = list.filter((t) => t.id !== active.id);
      if (candidates.length > 0 && (isAutoplayRef.current || manualPinnedRef.current.length > 0)) {
        const picked =
          isShuffleRef.current && candidates.length > 1
            ? candidates[Math.floor(Math.random() * candidates.length)]
            : candidates[0];
        await executePlayTrackLocal(picked, undefined, 'radio', true);
        return;
      }

      if (isAutoplayRef.current) {
        try {
          setIsBuffering(true);
          const similar = await apiService.getRadioTracks(
            active.id,
            playedHistoryRef.current,
            15
          );
          if (similar.length > 0) {
            const nextSong = similar[0];
            showRemoteToast(`Đề xuất tiếp theo: "${nextSong.title}"`);
            await executePlayTrackLocal(nextSong, undefined, 'radio', true);
            return;
          }
        } catch {
          // Fall through
        } finally {
          setIsBuffering(false);
        }
      }

      setIsPlaying(false);
      isPlayingRef.current = false;
      pushPlayerSnapshot({ isPlaying: false, positionMs: 0 });
      return;
    }

    if (isShuffleRef.current && list.length > 1) {
      const pool = list.filter((t) => t.id !== active.id);
      const picked = pool[Math.floor(Math.random() * pool.length)];
      if (picked) {
        await executePlayTrackLocal(picked, list, 'playlist', true);
        return;
      }
    }

    const idx = list.findIndex((t) => t.id === active.id);
    if (idx >= 0 && idx + 1 < list.length) {
      await executePlayTrackLocal(list[idx + 1], list, 'playlist', true);
    } else if (repeatModeRef.current === 'all' && list.length > 0) {
      await executePlayTrackLocal(list[0], list, 'playlist', true);
    } else if (isAutoplayRef.current) {
      try {
        setIsBuffering(true);
        const similar = await apiService.getRadioTracks(
          active.id,
          playedHistoryRef.current,
          15
        );
        if (similar.length > 0) {
          const nextSong = similar[0];
          showRemoteToast(`Hết playlist • Tự phát tiếp "${nextSong.title}"`);
          await executePlayTrackLocal(nextSong, undefined, 'radio', true);
          return;
        }
      } catch {
        // Fall through
      } finally {
        setIsBuffering(false);
      }
      setIsPlaying(false);
      isPlayingRef.current = false;
      pushPlayerSnapshot({ isPlaying: false, positionMs: 0 });
    } else {
      setIsPlaying(false);
      isPlayingRef.current = false;
      pushPlayerSnapshot({ isPlaying: false, positionMs: 0 });
    }
  }, [executePlayTrackLocal, pushPlayerSnapshot, showRemoteToast]);

  const executePrevLocal = useCallback(
    async (fromLockScreenSlotZero: boolean = false) => {
      const list = queueRef.current;
      const active = currentTrackRef.current;
      if (!active) return;

      const restartCurrentAtZero = async () => {
        if (fromLockScreenSlotZero && nativePlaylistRef.current) {
          localProgrammaticUntilRef.current = Date.now() + 950;
          setPositionMs(0);
          positionMsRef.current = 0;
          nativePlaylistRef.current.skipTo(1);
          if (isPlayingRef.current) {
            nativePlaylistRef.current.play();
          }
          pushPlayerSnapshot({ positionMs: 0, isPlaying: isPlayingRef.current });
          return;
        }
        await executeSeekLocal(0);
      };

      if (!fromLockScreenSlotZero && positionMsRef.current > 4000) {
        await restartCurrentAtZero();
        return;
      }

      if (queueModeRef.current === 'radio') {
        const stack = radioBackStackRef.current;
        if (stack.length > 0) {
          const previousSong = stack[stack.length - 1];
          radioBackStackRef.current = stack.slice(0, -1);
          await executePlayTrackLocal(previousSong, undefined, 'radio', false);
        } else {
          await restartCurrentAtZero();
        }
        return;
      }

      if (list.length === 0) {
        await restartCurrentAtZero();
        return;
      }
      const idx = list.findIndex((t) => t.id === active.id);
      const prevIdx = idx > 0 ? idx - 1 : list.length - 1;
      await executePlayTrackLocal(list[prevIdx], list, 'playlist', false);
    },
    [executePlayTrackLocal, executeSeekLocal, pushPlayerSnapshot]
  );

  const executeVolumeLocal = useCallback(
    async (nextVol: number) => {
      const safeVol = Number.isFinite(nextVol) ? nextVol : 1;
      const clamped = Math.min(1, Math.max(0, safeVol));
      setVolumeState(clamped);
      volumeRef.current = clamped;

      if (nativePlaylistRef.current) {
        try {
          nativePlaylistRef.current.volume = clamped;
        } catch {
          // Ignore
        }
      }
      if (webYtIframeRef.current) {
        webYtIframeRef.current.setVolume(clamped);
      }
      if (playerRef.current) {
        try {
          playerRef.current.volume = clamped;
        } catch {
          // Ignore
        }
      }
      pushPlayerSnapshot({ volume: clamped });
    },
    [pushPlayerSnapshot]
  );

  const executeQueueAddLocal = useCallback(
    (track: Track) => {
      if (queueModeRef.current === 'radio') {
        if (!manualPinnedRef.current.some((t) => t.id === track.id)) {
          manualPinnedRef.current = [...manualPinnedRef.current, track];
        }
        const active = currentTrackRef.current;
        const rest = queueRef.current.filter(
          (t) =>
            t.id !== active?.id &&
            !manualPinnedRef.current.some((p) => p.id === t.id)
        );
        const nextQueue = active
          ? [active, ...manualPinnedRef.current, ...rest]
          : [...manualPinnedRef.current, ...rest];
        setQueue(nextQueue);
        queueRef.current = nextQueue;
        prewarmNextTrack(track.id);
        pushPlayerSnapshot({ queue: nextQueue });
        return;
      }

      const exists = queueRef.current.some((t) => t.id === track.id);
      const nextQueue = exists ? queueRef.current : [...queueRef.current, track];
      setQueue(nextQueue);
      queueRef.current = nextQueue;
      prewarmNextTrack(track.id);
      pushPlayerSnapshot({ queue: nextQueue });
    },
    [pushPlayerSnapshot]
  );

  onTrackEndedRef.current = () => {
    if (repeatModeRef.current === 'one' && currentTrackRef.current) {
      executePlayTrackLocal(
        currentTrackRef.current,
        queueModeRef.current === 'playlist' ? queueRef.current : undefined,
        queueModeRef.current,
        false
      ).catch(() => {});
      return;
    }
    executeNextLocal().catch(() => {});
  };

  onLockScreenNextRef.current = () => {
    executeNextLocal().catch(() => {});
  };

  onLockScreenPrevRef.current = (fromSlotZero: boolean) => {
    executePrevLocal(fromSlotZero).catch(() => {});
  };

  // NATIVE DYNAMIC ISLAND & LOCK SCREEN REMOTE MIRROR ENGINE
  useEffect(() => {
    if (Platform.OS === 'web') return;

    if (deviceRole !== 'remote' || !currentTrack) {
      if (mirrorPlaylistRef.current) {
        unloadRemoteMirrorPlayer();
      }
      return;
    }

    const track = currentTrack;
    const speakerLabel = activeSpeakerLabel;
    const durationSec = Math.max(
      15,
      track.durationSeconds || Math.round(durationMsRef.current / 1000) || 240
    );
    const desiredKey = `${track.id}:${durationSec}`;
    const mirrorMetadata = {
      title: track.title,
      artist: `${track.artist} • 🔊 ${speakerLabel}`,
      albumTitle: 'YoutubeBox Connect',
      artworkUrl: apiService.getLockScreenArtworkUrl(track),
    };

    if (mirrorPlaylistRef.current && mirrorTrackKeyRef.current === desiredKey) {
      try {
        mirrorPlaylistRef.current.updateLockScreenMetadata(mirrorMetadata);
      } catch {
        // Ignore
      }
      return;
    }

    let cancelled = false;
    const mirrorGen = ++mirrorGenRef.current;

    (async () => {
      if (!apiService.supportsRemoteMirror() && !mirrorProbedHealthRef.current) {
        mirrorProbedHealthRef.current = true;
        await apiService.checkHealth(true).catch(() => {});
      }

      if (cancelled || mirrorGen !== mirrorGenRef.current) return;
      if (!apiService.supportsRemoteMirror() || deviceRoleRef.current !== 'remote') {
        return;
      }

      unloadLocalPlayer(true);
      unloadRemoteMirrorPlayer();
      const activeGen = ++mirrorGenRef.current;

      await ensureBackgroundAudioSession();
      if (cancelled || activeGen !== mirrorGenRef.current) return;
      if (deviceRoleRef.current !== 'remote') return;

      const [prevWavUrl, silentTrackWavUrl, nextWavUrl] = await Promise.all([
        apiService.getSilentMirrorWavUrl(`rprev-${track.id}`, 12),
        apiService.getSilentMirrorWavUrl(`rmain-${track.id}`, durationSec),
        apiService.getSilentMirrorWavUrl(`rnext-${track.id}`, 12),
      ]);

      if (cancelled || activeGen !== mirrorGenRef.current) return;
      if (deviceRoleRef.current !== 'remote') return;

      const mirror = createAudioPlaylist({
        sources: [
          { uri: prevWavUrl, name: 'Previous' },
          { uri: silentTrackWavUrl, name: track.title },
          { uri: nextWavUrl, name: 'Next' },
        ],
        updateInterval: 450,
        loop: 'none',
      });

      mirror.volume = 0.01;
      mirrorTrackKeyRef.current = desiredKey;
      mirrorDurationMsRef.current = durationSec * 1000;
      mirrorExpectedPlayingRef.current = isPlayingRef.current;
      mirrorLastTimeMsRef.current = positionMsRef.current;
      mirrorProgrammaticUntilRef.current = Date.now() + 1200;

      mirror.skipTo(1);
      mirror.play();
      if (!isPlayingRef.current) {
        mirror.pause();
      }

      try {
        mirror.setActiveForLockScreen(true, mirrorMetadata, {
          isLiveStream: false,
          showNextTrack: true,
          showPreviousTrack: true,
          showSeekForward: false,
          showSeekBackward: false,
        });
      } catch {
        // Ignore
      }

      let mirrorLoadedOnce = false;

      const statusSub = mirror.addListener(
        'playlistStatusUpdate',
        (status: AudioPlaylistStatus) => {
          if (activeGen !== mirrorGenRef.current) return;
          if (deviceRoleRef.current !== 'remote') return;
          if (status.currentIndex !== 1) return;

          if (status.isLoaded && !mirrorLoadedOnce) {
            mirrorLoadedOnce = true;
            mirrorProgrammaticUntilRef.current = Date.now() + 1000;
            const startSec = Math.max(0, positionMsRef.current / 1000);
            if (startSec > 0.5) {
              mirror.seekTo(startSec).catch(() => {});
            }
            if (isPlayingRef.current) {
              mirror.play();
            } else {
              mirror.pause();
            }
            try {
              mirror.updateLockScreenMetadata({
                title: track.title,
                artist: `${track.artist} • 🔊 ${activeSpeakerLabelRef.current}`,
                albumTitle: 'YoutubeBox Connect',
                artworkUrl: apiService.getLockScreenArtworkUrl(track),
              });
            } catch {
              // Ignore
            }
            return;
          }

          if (!mirrorLoadedOnce) return;

          const currentMs = Math.max(0, Math.round((status.currentTime || 0) * 1000));
          const prevMirrorMs = mirrorLastTimeMsRef.current;
          mirrorLastTimeMsRef.current = currentMs;

          if (Date.now() < mirrorProgrammaticUntilRef.current) {
            return;
          }

          const nowPlaying = Boolean(status.playing);
          if (nowPlaying !== mirrorExpectedPlayingRef.current) {
            mirrorExpectedPlayingRef.current = nowPlaying;
            mirrorProgrammaticUntilRef.current = Date.now() + 900;
            if (nowPlaying !== isPlayingRef.current) {
              setIsPlaying(nowPlaying);
              isPlayingRef.current = nowPlaying;
              remoteAnchorRef.current = {
                positionMs: positionMsRef.current,
                at: Date.now(),
              };
              sendRemoteCommand({ action: 'TOGGLE_PLAY' });
            }
            return;
          }

          if (Math.abs(currentMs - prevMirrorMs) > 3200) {
            mirrorProgrammaticUntilRef.current = Date.now() + 950;
            setPositionMs(currentMs);
            positionMsRef.current = currentMs;
            remoteAnchorRef.current = { positionMs: currentMs, at: Date.now() };
            sendRemoteCommand({ action: 'SEEK', positionMs: currentMs });
          }
        }
      );

      const trackSub = mirror.addListener(
        'trackChanged',
        ({ currentIndex }: { previousIndex: number; currentIndex: number }) => {
          if (activeGen !== mirrorGenRef.current) return;
          if (deviceRoleRef.current !== 'remote') return;
          if (currentIndex === 1) return;
          if (Date.now() < mirrorProgrammaticUntilRef.current) return;

          const reachedNaturalEnd =
            currentIndex === 2 &&
            mirrorDurationMsRef.current > 0 &&
            mirrorLastTimeMsRef.current >= mirrorDurationMsRef.current - 2000;

          mirrorProgrammaticUntilRef.current = Date.now() + 1000;
          mirror.skipTo(1);
          if (isPlayingRef.current) {
            mirror.play();
          } else {
            mirror.pause();
          }

          if (currentIndex === 2 && !reachedNaturalEnd) {
            sendRemoteCommand({ action: 'NEXT' });
          } else if (currentIndex === 0) {
            sendRemoteCommand({ action: 'PREV' });
          }
        }
      );

      mirrorPlaylistRef.current = mirror;
      mirrorStatusSubRef.current = statusSub;
      mirrorTrackSubRef.current = trackSub;
    })().catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [
    activeSpeakerLabel,
    currentTrack,
    deviceRole,
    sendRemoteCommand,
    serverHealth?.online,
    unloadLocalPlayer,
    unloadRemoteMirrorPlayer,
  ]);

  const playTrack = useCallback(
    async (track: Track, playlistQueue?: Track[]) => {
      const actor = getCurrentActorName();
      const stampedTrack: Track = { ...track, addedBy: track.addedBy || actor };
      const isPlaylist = Boolean(playlistQueue && playlistQueue.length > 0);
      const nextMode: QueueMode = isPlaylist ? 'playlist' : 'radio';
      const stampedPlaylist =
        isPlaylist && playlistQueue
          ? playlistQueue.map((t) => ({ ...t, addedBy: t.addedBy || actor }))
          : undefined;
      const initialQueue: Track[] = stampedPlaylist ?? [stampedTrack];

      if (!isPlaylist) {
        manualPinnedRef.current = [];
      }

      if (deviceRoleRef.current === 'remote') {
        const guestSeedsOwnRadio =
          !isPlaylist &&
          isGuestSessionRef.current &&
          youtubeAuthRef.current.loggedIn &&
          isAutoplayRef.current;

        setCurrentTrack(stampedTrack);
        currentTrackRef.current = stampedTrack;
        setQueueMode(nextMode);
        queueModeRef.current = nextMode;
        setQueue(initialQueue);
        queueRef.current = initialQueue;
        setPositionMs(0);
        positionMsRef.current = 0;
        const dur = Math.max(0, (stampedTrack.durationSeconds || 0) * 1000);
        setDurationMs(dur);
        durationMsRef.current = dur;
        setIsPlaying(true);
        isPlayingRef.current = true;
        remoteAnchorRef.current = { positionMs: 0, at: Date.now() };

        sendRemoteCommand({
          action: 'PLAY_TRACK',
          track: stampedTrack,
          queue: stampedPlaylist,
          mode: nextMode,
          skipHostRadioFetch: guestSeedsOwnRadio,
        });

        // If Guest is logged into their own Google account, seed the room's Up Next Radio
        // from Guest's personalized session while keeping <15ms instant audio start!
        if (guestSeedsOwnRadio) {
          setIsRefreshingQueue(true);
          apiService
            .getRadioTracks(stampedTrack.id, [], 15)
            .then((guestRadio) => {
              if (currentTrackRef.current?.id !== stampedTrack.id) return;
              const tagged = guestRadio.map((r) => ({
                ...r,
                addedBy: `Gợi ý theo ${actor}`,
              }));
              const merged = [
                stampedTrack,
                ...tagged.filter((r) => r.id !== stampedTrack.id),
              ];
              setQueue(merged);
              queueRef.current = merged;
              sendRemoteCommand({
                action: 'SYNC_RADIO_QUEUE',
                seedTrackId: stampedTrack.id,
                tracks: tagged,
              });
            })
            .catch(() => {})
            .finally(() => {
              setIsRefreshingQueue(false);
            });
        }
        return;
      }

      await executePlayTrackLocal(stampedTrack, stampedPlaylist, nextMode, true, false);
    },
    [executePlayTrackLocal, getCurrentActorName, sendRemoteCommand]
  );

  const playFromQueue = useCallback(
    async (track: Track) => {
      if (queueModeRef.current === 'playlist') {
        await playTrack(track, queueRef.current);
      } else {
        await playTrack(track);
      }
    },
    [playTrack]
  );

  const removeFromQueue = useCallback(
    (trackId: string) => {
      manualPinnedRef.current = manualPinnedRef.current.filter((t) => t.id !== trackId);
      const nextQueue = queueRef.current.filter((t) => t.id !== trackId);
      setQueue(nextQueue);
      queueRef.current = nextQueue;
      if (deviceRoleRef.current === 'player') {
        pushPlayerSnapshot({ queue: nextQueue });
      }
    },
    [pushPlayerSnapshot]
  );

  const addToQueue = useCallback(
    (track: Track) => {
      const stamped: Track = {
        ...track,
        addedBy: track.addedBy || getCurrentActorName(),
      };
      if (deviceRoleRef.current === 'remote') {
        sendRemoteCommand({ action: 'QUEUE_ADD', track: stamped });
        showRemoteToast(`Đã thêm "${stamped.title}" vào hàng đợi phòng`);
        return;
      }
      executeQueueAddLocal(stamped);
      showRemoteToast(`Đã thêm "${stamped.title}" vào danh sách chờ`);
    },
    [executeQueueAddLocal, getCurrentActorName, sendRemoteCommand, showRemoteToast]
  );

  const togglePlayPause = useCallback(async () => {
    if (deviceRoleRef.current === 'remote') {
      const next = !isPlayingRef.current;
      setIsPlaying(next);
      isPlayingRef.current = next;
      remoteAnchorRef.current = { positionMs: positionMsRef.current, at: Date.now() };
      syncRemoteMirrorPlayback(next, positionMsRef.current, false);
      sendRemoteCommand({ action: 'TOGGLE_PLAY' });
      return;
    }
    await executeTogglePlayLocal();
  }, [executeTogglePlayLocal, sendRemoteCommand, syncRemoteMirrorPlayback]);

  const seekTo = useCallback(
    async (targetMs: number) => {
      if (!Number.isFinite(targetMs)) return;
      const clamped = Math.max(
        0,
        durationMsRef.current > 0 ? Math.min(targetMs, durationMsRef.current) : targetMs
      );
      if (deviceRoleRef.current === 'remote') {
        setPositionMs(clamped);
        positionMsRef.current = clamped;
        remoteAnchorRef.current = { positionMs: clamped, at: Date.now() };
        syncRemoteMirrorPlayback(isPlayingRef.current, clamped, true);
        sendRemoteCommand({ action: 'SEEK', positionMs: clamped });
        return;
      }
      await executeSeekLocal(clamped);
    },
    [executeSeekLocal, sendRemoteCommand, syncRemoteMirrorPlayback]
  );

  const nextTrack = useCallback(async () => {
    if (deviceRoleRef.current === 'remote') {
      sendRemoteCommand({ action: 'NEXT' });
      return;
    }
    await executeNextLocal();
  }, [executeNextLocal, sendRemoteCommand]);

  const previousTrack = useCallback(async () => {
    if (deviceRoleRef.current === 'remote') {
      sendRemoteCommand({ action: 'PREV' });
      return;
    }
    await executePrevLocal(false);
  }, [executePrevLocal, sendRemoteCommand]);

  const setVolume = useCallback(
    async (nextVol: number) => {
      if (!Number.isFinite(nextVol)) return;
      const clamped = Math.min(1, Math.max(0, nextVol));
      setVolumeState(clamped);
      if (deviceRoleRef.current === 'remote') {
        sendRemoteCommand({ action: 'SET_VOLUME', volume: clamped });
        return;
      }
      await executeVolumeLocal(clamped);
    },
    [executeVolumeLocal, sendRemoteCommand]
  );

  const toggleShuffle = useCallback(() => {
    if (deviceRoleRef.current === 'remote') {
      setIsShuffle((prev) => !prev);
      sendRemoteCommand({ action: 'TOGGLE_SHUFFLE' });
      return;
    }
    const next = !isShuffleRef.current;
    setIsShuffle(next);
    isShuffleRef.current = next;
    pushPlayerSnapshot({ isShuffle: next });
  }, [pushPlayerSnapshot, sendRemoteCommand]);

  const cycleRepeatMode = useCallback(() => {
    if (deviceRoleRef.current === 'remote') {
      setRepeatMode((prev) => (prev === 'off' ? 'all' : prev === 'all' ? 'one' : 'off'));
      sendRemoteCommand({ action: 'CYCLE_REPEAT' });
      return;
    }
    const next: RepeatMode =
      repeatModeRef.current === 'off'
        ? 'all'
        : repeatModeRef.current === 'all'
        ? 'one'
        : 'off';
    setRepeatMode(next);
    repeatModeRef.current = next;
    pushPlayerSnapshot({ repeatMode: next });
  }, [pushPlayerSnapshot, sendRemoteCommand]);

  const toggleAutoplay = useCallback(() => {
    if (deviceRoleRef.current === 'remote') {
      setIsAutoplay((prev) => !prev);
      sendRemoteCommand({ action: 'TOGGLE_AUTOPLAY' });
      return;
    }
    const next = !isAutoplayRef.current;
    setIsAutoplay(next);
    isAutoplayRef.current = next;
    pushPlayerSnapshot({ isAutoplay: next });
    showRemoteToast(
      next
        ? 'Đã bật Tự động phát bài tương tự (YouTube Autoplay)'
        : 'Đã tắt Tự động phát bài tương tự'
    );
  }, [pushPlayerSnapshot, sendRemoteCommand, showRemoteToast]);

  // Initial Hydrate: Identity, Auth Session, Personal Google Room vs Guest Override
  useEffect(() => {
    let mounted = true;
    installWebGestureUnlockHook();
    ensureBackgroundAudioSession().catch(() => {});

    (async () => {
      const sessionId = await storageService.getOrCreateAuthSessionId();
      authSessionIdRef.current = sessionId;

      const [, identity, savedCode, savedRole, health, ytStatus] =
        await Promise.all([
          storageService.clearLegacyGuestOverride(),
          storageService.getOrCreateIdentity(),
          storageService.getOrCreateRoomCode(),
          storageService.getDeviceRole(),
          apiService.checkHealth(),
          apiService.getYoutubeAuthStatus(),
        ]);

      if (!mounted) return;
      setDeviceIdentity(identity);
      identityRef.current = identity;
      setGuestRoomOverride(null);
      guestOverrideRef.current = null;
      manualVisitedPinRef.current = null;

      // Signed-in Google Account ALWAYS enters its single main Personal Account Room first on App / Web open!
      let targetRoom = savedCode;
      if (ytStatus.loggedIn && ytStatus.account?.personalRoomId) {
        targetRoom = ytStatus.account.personalRoomId;
        await storageService.saveRoomCode(targetRoom);
      } else if (targetRoom.startsWith('acct_')) {
        const freshSix = String(Math.floor(100000 + Math.random() * 900000));
        targetRoom = await storageService.saveRoomCode(freshSix);
      }

      const initialPin =
        (ytStatus.loggedIn && ytStatus.account?.guestPin) ||
        (/^\d{6}$/.test(targetRoom) ? targetRoom : '------');

      setRoomCode(targetRoom);
      roomCodeRef.current = targetRoom;
      setDisplayRoomPin(initialPin);
      setIsPersonalRoom(targetRoom.startsWith('acct_'));
      setIsGuestSession(false);
      isGuestSessionRef.current = false;
      setDeviceRoleState(savedRole);
      deviceRoleRef.current = savedRole;
      setServerHealth(health);
      setYoutubeAuth(ytStatus);
      youtubeAuthRef.current = ytStatus;
      setWsEpoch((n) => n + 1);
    })();

    return () => {
      mounted = false;
      loadGenRef.current += 1;
      unloadRemoteMirrorPlayer();
      unloadLocalPlayer();
    };
  }, [unloadLocalPlayer, unloadRemoteMirrorPlayer]);

  // Background poll when Google Device Code OAuth is pending (completes login even if modal was closed)
  useEffect(() => {
    if (youtubeAuth.status !== 'pending') return;
    const timer = setInterval(() => {
      apiService
        .getYoutubeAuthStatus()
        .then((next) => {
          setYoutubeAuth(next);
          youtubeAuthRef.current = next;
          if (next.loggedIn && next.account) {
            showRemoteToast(
              `Đã kết nối Google: ${next.account.name} • Tự động ghép phòng thiết bị`
            );
          }
        })
        .catch(() => {});
    }, 4500);
    return () => clearInterval(timer);
  }, [youtubeAuth.status, showRemoteToast]);

  // Auto-switch into Personal Google Account Room whenever user signs in (unless currently in a Guest Room!)
  useEffect(() => {
    const personalId = youtubeAuth.loggedIn ? youtubeAuth.account?.personalRoomId : null;
    if (
      personalId &&
      !guestOverrideRef.current &&
      roomCodeRef.current !== '------' &&
      roomCodeRef.current !== personalId
    ) {
      storageService.saveRoomCode(personalId).catch(() => {});
      setRoomCode(personalId);
      roomCodeRef.current = personalId;
      if (youtubeAuth.account?.guestPin) {
        setDisplayRoomPin(youtubeAuth.account.guestPin);
      }
      setIsPersonalRoom(true);
      setIsGuestSession(false);
      setWsEpoch((n) => n + 1);
    }
  }, [youtubeAuth]);

  useEffect(() => {
    if (deviceRole !== 'remote' || !isPlaying || !currentTrack) return;

    remoteAnchorRef.current = {
      positionMs: positionMsRef.current,
      at: Date.now(),
    };

    const timer = setInterval(() => {
      const elapsed = Date.now() - remoteAnchorRef.current.at;
      const next = remoteAnchorRef.current.positionMs + elapsed;
      const cap = durationMsRef.current;
      const clamped = cap > 0 ? Math.min(cap, next) : next;
      setPositionMs(clamped);
      positionMsRef.current = clamped;
    }, 250);

    return () => clearInterval(timer);
  }, [deviceRole, isPlaying, currentTrack]);

  useEffect(() => {
    if (roomCode === '------' || wsEpoch === 0) return;

    let disposed = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let rttInterval: ReturnType<typeof setInterval> | null = null;

    const applyRemoteSnapshot = (snap: PlaybackSnapshot) => {
      if (!snap) return;
      if (snap.currentTrack) {
        setCurrentTrack(snap.currentTrack);
        currentTrackRef.current = snap.currentTrack;
      }
      if (Array.isArray(snap.queue) && snap.queue.length > 0) {
        setQueue(snap.queue);
        queueRef.current = snap.queue;
      }
      if (snap.queueMode === 'playlist' || snap.queueMode === 'radio') {
        setQueueMode(snap.queueMode);
        queueModeRef.current = snap.queueMode;
      }
      const nextPlaying = Boolean(snap.isPlaying);
      const nextPosMs = snap.positionMs || 0;
      setIsPlaying(nextPlaying);
      isPlayingRef.current = nextPlaying;
      setPositionMs(nextPosMs);
      positionMsRef.current = nextPosMs;

      const dur =
        snap.durationMs > 0
          ? snap.durationMs
          : Math.max(0, (snap.currentTrack?.durationSeconds ?? 0) * 1000);
      if (dur > 0) {
        setDurationMs(dur);
        durationMsRef.current = dur;
      }
      if (typeof snap.volume === 'number' && Number.isFinite(snap.volume)) {
        setVolumeState(Math.min(1, Math.max(0, snap.volume)));
      }
      if (snap.repeatMode) setRepeatMode(snap.repeatMode);
      if (typeof snap.isShuffle === 'boolean') setIsShuffle(snap.isShuffle);
      if (typeof snap.isAutoplay === 'boolean') setIsAutoplay(snap.isAutoplay);
      remoteAnchorRef.current = { positionMs: nextPosMs, at: Date.now() };

      if (deviceRoleRef.current === 'remote') {
        syncRemoteMirrorPlayback(nextPlaying, nextPosMs, false);
      }
    };

    const handleCommandOnPlayer = (cmd: RemoteCommand, fromName: string) => {
      if (deviceRoleRef.current !== 'player') return;

      switch (cmd.action) {
        case 'PLAY_TRACK':
          showRemoteToast(`${fromName} phát "${cmd.track.title}"`);
          executePlayTrackLocal(
            cmd.track,
            cmd.mode === 'playlist' ? cmd.queue : undefined,
            cmd.mode ?? (cmd.queue && cmd.queue.length > 0 ? 'playlist' : 'radio'),
            true,
            Boolean(cmd.skipHostRadioFetch)
          ).catch(() => {});
          break;
        case 'SYNC_RADIO_QUEUE': {
          if (
            currentTrackRef.current?.id === cmd.seedTrackId &&
            queueModeRef.current === 'radio' &&
            Array.isArray(cmd.tracks)
          ) {
            const active = currentTrackRef.current;
            const pinned = manualPinnedRef.current.filter((p) => p.id !== active.id);
            const taken = new Set([active.id, ...pinned.map((p) => p.id)]);
            const rest = cmd.tracks.filter((t) => !taken.has(t.id));
            const merged = [active, ...pinned, ...rest];
            setQueue(merged);
            queueRef.current = merged;
            if (merged[1]) {
              prewarmNextTrack(merged[1].id);
            }
            pushPlayerSnapshot({ queue: merged, queueMode: 'radio' });
          }
          break;
        }
        case 'QUEUE_ADD':
          showRemoteToast(`${fromName} thêm "${cmd.track.title}" vào chờ`);
          executeQueueAddLocal(cmd.track);
          break;
        case 'TOGGLE_PLAY':
          executeTogglePlayLocal().catch(() => {});
          break;
        case 'SEEK':
          executeSeekLocal(cmd.positionMs).catch(() => {});
          break;
        case 'NEXT':
          executeNextLocal().catch(() => {});
          break;
        case 'PREV':
          executePrevLocal(false).catch(() => {});
          break;
        case 'SET_VOLUME':
          executeVolumeLocal(cmd.volume).catch(() => {});
          break;
        case 'TOGGLE_SHUFFLE': {
          const next = !isShuffleRef.current;
          setIsShuffle(next);
          isShuffleRef.current = next;
          pushPlayerSnapshot({ isShuffle: next });
          break;
        }
        case 'CYCLE_REPEAT': {
          const next: RepeatMode =
            repeatModeRef.current === 'off'
              ? 'all'
              : repeatModeRef.current === 'all'
              ? 'one'
              : 'off';
          setRepeatMode(next);
          repeatModeRef.current = next;
          pushPlayerSnapshot({ repeatMode: next });
          break;
        }
        case 'TOGGLE_AUTOPLAY': {
          const next = !isAutoplayRef.current;
          setIsAutoplay(next);
          isAutoplayRef.current = next;
          pushPlayerSnapshot({ isAutoplay: next });
          break;
        }
        case 'CLAIM_SPEAKER': {
          if (cmd.claimantId && cmd.claimantId !== identityRef.current.deviceId) {
            loadGenRef.current += 1;
            setIsBuffering(false);
            remoteAnchorRef.current = {
              positionMs: positionMsRef.current,
              at: Date.now(),
            };
            unloadLocalPlayer(Platform.OS !== 'web');
            setDeviceRoleState('remote');
            deviceRoleRef.current = 'remote';
            storageService.saveDeviceRole('remote').catch(() => {});
            sendWsJson({ type: 'update_device', role: 'remote' });
            showRemoteToast(
              `Đã chuyển Loa chính sang "${cmd.claimantName || fromName}" • Máy này là Remote`
            );
          }
          break;
        }
      }
    };

    const connect = async () => {
      if (disposed || kickedPausedRef.current) return;
      setWsStatus('connecting');

      const [baseUrl, sessionId] = await Promise.all([
        apiService.resolveBaseUrl(),
        storageService.getOrCreateAuthSessionId(),
      ]);
      authSessionIdRef.current = sessionId;
      if (disposed) return;
      const isGuestVisit = Boolean(guestOverrideRef.current);
      const wsUrl = httpToWsUrl(
        baseUrl,
        sessionId,
        roomCodeRef.current,
        isGuestVisit
      );

      let sock: WebSocket;
      try {
        sock = new WebSocket(wsUrl);
      } catch {
        setWsStatus('error');
        reconnectTimer = setTimeout(connect, 3000);
        return;
      }

      wsRef.current = sock;

      sock.onopen = () => {
        if (disposed) {
          sock.close();
          return;
        }
        setWsStatus('connected');

        sock.send(
          JSON.stringify({
            type: 'join_room',
            roomCode: roomCodeRef.current,
            isGuestJoin: Boolean(guestOverrideRef.current),
            sessionId: authSessionIdRef.current,
            deviceId: identityRef.current.deviceId,
            deviceName: identityRef.current.deviceName,
            role: deviceRoleRef.current,
            platform: Platform.OS,
          })
        );

        sock.send(JSON.stringify({ type: 'ping', clientSentAt: Date.now() }));
        rttInterval = setInterval(() => {
          if (sock.readyState === WebSocket.OPEN) {
            sock.send(JSON.stringify({ type: 'ping', clientSentAt: Date.now() }));
          }
        }, 6000);

        if (deviceRoleRef.current === 'player' && currentTrackRef.current) {
          pushPlayerSnapshot();
        }
      };

      sock.onmessage = (event) => {
        if (disposed) return;
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(String(event.data));
        } catch {
          return;
        }

        if (msg.type === 'pong' && typeof msg.clientSentAt === 'number') {
          setWsRttMs(Math.max(1, Date.now() - msg.clientSentAt));
          return;
        }

        if (msg.type === 'room_welcome') {
          if (typeof msg.displayPin === 'string' && msg.displayPin) {
            setDisplayRoomPin(msg.displayPin);
          }
          const guestFlag = Boolean(msg.isGuestSession) || Boolean(guestOverrideRef.current);
          setIsPersonalRoom(Boolean(msg.isPersonalRoom));
          setIsGuestSession(guestFlag);
          isGuestSessionRef.current = guestFlag;
          setHostAccountName(
            typeof msg.hostAccountName === 'string' ? msg.hostAccountName : null
          );

          if (msg.assignedRole === 'remote' && deviceRoleRef.current === 'player') {
            loadGenRef.current += 1;
            setIsBuffering(false);
            unloadLocalPlayer(Platform.OS !== 'web');
            setDeviceRoleState('remote');
            deviceRoleRef.current = 'remote';
            storageService.saveDeviceRole('remote').catch(() => {});
            const hostLabel =
              typeof msg.activePlayerName === 'string' && msg.activePlayerName
                ? msg.activePlayerName
                : 'thiết bị khác';
            showRemoteToast(`"${hostLabel}" đang làm Loa chính • Tự động chuyển sang Remote`);
          }

          if (Array.isArray(msg.devices)) {
            setConnectedDevices(msg.devices as ConnectedDevice[]);
          }
          const incomingPlayback = msg.playback as PlaybackSnapshot | undefined;
          const visitedPin = guestOverrideRef.current || manualVisitedPinRef.current;
          const ownPin = youtubeAuthRef.current.account?.guestPin || null;
          if (visitedPin && visitedPin !== ownPin) {
            const resolvedHost =
              (typeof msg.hostAccountName === 'string' && msg.hostAccountName) ||
              (typeof msg.activePlayerName === 'string' && msg.activePlayerName) ||
              null;
            onRecordJoinedRoomRef.current?.({
              roomPin: visitedPin,
              hostName: resolvedHost,
              lastTrackTitle: incomingPlayback?.currentTrack?.title ?? null,
              bumpTimestamp: false,
            });
          }
          if (
            incomingPlayback &&
            incomingPlayback.currentTrack &&
            (deviceRoleRef.current === 'remote' || !currentTrackRef.current)
          ) {
            applyRemoteSnapshot(incomingPlayback);
            if (deviceRoleRef.current === 'player') {
              setIsPlaying(false);
              isPlayingRef.current = false;
            }
          }
          // Only sync local library when in user's own room (never overwrite Guest's private library!)
          if (msg.library && !guestFlag) {
            onLibraryReceivedRef.current?.(msg.library as LibraryState, (localLib) => {
              sendWsJson({ type: 'library_sync', library: localLib });
            });
          }
          return;
        }

        if (msg.type === 'role_forced' && msg.role === 'remote') {
          loadGenRef.current += 1;
          setIsBuffering(false);
          remoteAnchorRef.current = {
            positionMs: positionMsRef.current,
            at: Date.now(),
          };
          unloadLocalPlayer(Platform.OS !== 'web');
          setDeviceRoleState('remote');
          deviceRoleRef.current = 'remote';
          storageService.saveDeviceRole('remote').catch(() => {});
          const takeoverName = String(msg.byDeviceName || 'Thiết bị khác');
          showRemoteToast(`Đang phát trên "${takeoverName}"`);
          return;
        }

        if (msg.type === 'role_assigned') {
          const assigned = msg.role === 'player' ? 'player' : 'remote';
          const incomingSnap = msg.playback as PlaybackSnapshot | undefined;
          if (incomingSnap) {
            applyRemoteSnapshot(incomingSnap);
          }

          if (assigned === 'remote') {
            loadGenRef.current += 1;
            setIsBuffering(false);
            unloadLocalPlayer(Platform.OS !== 'web');
            setDeviceRoleState('remote');
            deviceRoleRef.current = 'remote';
            storageService.saveDeviceRole('remote').catch(() => {});
            const activeName = String(msg.activePlayerName || 'Thiết bị khác');
            showRemoteToast(`Đang phát trên "${activeName}"`);
            return;
          }

          const wasAlreadyPlayer = deviceRoleRef.current === 'player';
          unloadRemoteMirrorPlayer();
          setDeviceRoleState('player');
          deviceRoleRef.current = 'player';
          storageService.saveDeviceRole('player').catch(() => {});
          if (!wasAlreadyPlayer) {
            showRemoteToast('Thiết bị này đã trở thành Loa chính');
          }

          const trackToPlay = incomingSnap?.currentTrack ?? currentTrackRef.current;
          const startPos = incomingSnap?.positionMs ?? positionMsRef.current;
          const shouldResume = Boolean(trackToPlay);
          const alreadyLoadedLocally =
            wasAlreadyPlayer &&
            trackToPlay &&
            (loadingTrackIdRef.current === trackToPlay.id ||
              (currentTrackRef.current?.id === trackToPlay.id &&
                Boolean(
                  nativePlaylistRef.current ??
                    webYtIframeRef.current ??
                    playerRef.current
                )));

          if (trackToPlay && !alreadyLoadedLocally) {
            loadLocalAudio(trackToPlay, startPos, shouldResume, false)
              .then(() => {
                pushPlayerSnapshot({ isPlaying: shouldResume, positionMs: startPos });
              })
              .catch(() => {});
          }
          return;
        }

        if (msg.type === 'devices_updated' && Array.isArray(msg.devices)) {
          setConnectedDevices(msg.devices as ConnectedDevice[]);
          return;
        }

        if (msg.type === 'playback_synced' && msg.playback) {
          const syncedSnap = msg.playback as PlaybackSnapshot;
          if (deviceRoleRef.current === 'remote') {
            applyRemoteSnapshot(syncedSnap);
          }
          const visitedPin = guestOverrideRef.current || manualVisitedPinRef.current;
          const ownPin = youtubeAuthRef.current.account?.guestPin || null;
          if (visitedPin && visitedPin !== ownPin && syncedSnap.currentTrack?.title) {
            onRecordJoinedRoomRef.current?.({
              roomPin: visitedPin,
              lastTrackTitle: syncedSnap.currentTrack.title,
              bumpTimestamp: false,
            });
          }
          return;
        }

        if (msg.type === 'execute_command' && msg.command) {
          handleCommandOnPlayer(
            msg.command as RemoteCommand,
            String(msg.fromDeviceName || 'Remote')
          );
          return;
        }

        if (msg.type === 'library_synced' && msg.library && !isGuestSessionRef.current) {
          onLibraryReceivedRef.current?.(msg.library as LibraryState, () => {});
          return;
        }

        if (msg.type === 'kicked_from_room') {
          kickedPausedRef.current = true;
          loadGenRef.current += 1;
          setIsBuffering(false);
          setIsPlaying(false);
          isPlayingRef.current = false;
          unloadLocalPlayer();
          unloadRemoteMirrorPlayer();
          setConnectedDevices([]);
          setWsStatus('disconnected');
          try {
            sock.close();
          } catch {
            // Ignore
          }
          const actor =
            typeof msg.byDeviceName === 'string' && msg.byDeviceName
              ? msg.byDeviceName
              : 'thiết bị khác';
          showRemoteToast(
            `Thiết bị này đã được gỡ khỏi phòng bởi "${actor}" (Bấm ↻ để kết nối lại)`
          );
          return;
        }

        if (msg.type === 'youtube_auth_updated' && msg.auth) {
          const nextAuth = msg.auth as YoutubeAuthStatus;
          setYoutubeAuth(nextAuth);
          youtubeAuthRef.current = nextAuth;
          if (nextAuth.loggedIn && nextAuth.account) {
            showRemoteToast(
              `Đã kết nối Google: ${nextAuth.account.name} • Tự động ghép phòng thiết bị`
            );
          }
        }
      };

      sock.onerror = () => {
        if (!disposed) setWsStatus('error');
      };

      sock.onclose = () => {
        if (rttInterval) clearInterval(rttInterval);
        if (disposed || kickedPausedRef.current) return;
        setWsStatus('disconnected');
        reconnectTimer = setTimeout(connect, 2500);
      };
    };

    connect();

    return () => {
      disposed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (rttInterval) clearInterval(rttInterval);
      if (wsRef.current) {
        try {
          wsRef.current.close();
        } catch {
          // Ignore
        }
        wsRef.current = null;
      }
    };
  }, [
    executeNextLocal,
    executePlayTrackLocal,
    executePrevLocal,
    executeQueueAddLocal,
    executeSeekLocal,
    executeTogglePlayLocal,
    executeVolumeLocal,
    loadLocalAudio,
    pushPlayerSnapshot,
    roomCode,
    sendWsJson,
    showRemoteToast,
    syncRemoteMirrorPlayback,
    unloadLocalPlayer,
    unloadRemoteMirrorPlayer,
    wsEpoch,
  ]);

  const setDeviceRole = useCallback(
    async (nextRole: DeviceRole) => {
      if (nextRole === deviceRoleRef.current) return;

      if (nextRole === 'player') {
        sendRemoteCommand({
          action: 'CLAIM_SPEAKER',
          claimantId: identityRef.current.deviceId,
          claimantName: identityRef.current.deviceName,
        });
      }

      setDeviceRoleState(nextRole);
      deviceRoleRef.current = nextRole;
      await storageService.saveDeviceRole(nextRole);

      sendWsJson({ type: 'update_device', role: nextRole });

      if (nextRole === 'remote') {
        loadGenRef.current += 1;
        setIsBuffering(false);
        remoteAnchorRef.current = { positionMs: positionMsRef.current, at: Date.now() };
        unloadLocalPlayer(Platform.OS !== 'web');
      } else {
        unloadRemoteMirrorPlayer();
        if (currentTrackRef.current) {
          await loadLocalAudio(
            currentTrackRef.current,
            positionMsRef.current,
            isPlayingRef.current || true,
            false
          );
          pushPlayerSnapshot({ isPlaying: true });
        }
      }
    },
    [
      loadLocalAudio,
      pushPlayerSnapshot,
      sendRemoteCommand,
      sendWsJson,
      unloadLocalPlayer,
      unloadRemoteMirrorPlayer,
    ]
  );

  const selectOutputDevice = useCallback(
    async (targetDeviceId: string) => {
      if (!targetDeviceId) return;

      setConnectedDevices((prev) =>
        prev.map((d) => ({
          ...d,
          role: d.deviceId === targetDeviceId ? 'player' : 'remote',
        }))
      );

      const sent = sendWsJson({
        type: 'set_active_player',
        targetDeviceId,
      });

      if (targetDeviceId === identityRef.current.deviceId) {
        // Unlock WebAudio / YouTube IFrame synchronously inside user's tap gesture on Mobile Web!
        unlockWebAudioAndIframe();
        if (!sent || deviceRoleRef.current !== 'player') {
          await setDeviceRole('player');
        } else if (currentTrackRef.current && !isPlayingRef.current) {
          await loadLocalAudio(
            currentTrackRef.current,
            positionMsRef.current,
            true,
            false
          );
          pushPlayerSnapshot({ isPlaying: true });
        }
      } else if (deviceRoleRef.current === 'player') {
        loadGenRef.current += 1;
        setIsBuffering(false);
        remoteAnchorRef.current = { positionMs: positionMsRef.current, at: Date.now() };
        unloadLocalPlayer(Platform.OS !== 'web');
        setDeviceRoleState('remote');
        deviceRoleRef.current = 'remote';
        await storageService.saveDeviceRole('remote');
      }
    },
    [loadLocalAudio, pushPlayerSnapshot, sendWsJson, setDeviceRole, unloadLocalPlayer]
  );

  const leaveGuestRoom = useCallback(async () => {
    setGuestRoomOverride(null);
    guestOverrideRef.current = null;
    manualVisitedPinRef.current = null;
    setIsGuestSession(false);
    isGuestSessionRef.current = false;

    const personalId = youtubeAuthRef.current.loggedIn
      ? youtubeAuthRef.current.account?.personalRoomId
      : null;

    if (personalId) {
      await storageService.saveRoomCode(personalId);
      setRoomCode(personalId);
      roomCodeRef.current = personalId;
      setDisplayRoomPin(youtubeAuthRef.current.account?.guestPin || '------');
      setIsPersonalRoom(true);
      showRemoteToast(
        `Đã quay về phòng chính của ${youtubeAuthRef.current.account?.name || 'bạn'}`
      );
    } else {
      const randomSix = String(Math.floor(100000 + Math.random() * 900000));
      const clean = await storageService.saveRoomCode(randomSix);
      setRoomCode(clean);
      roomCodeRef.current = clean;
      setDisplayRoomPin(clean);
      setIsPersonalRoom(false);
      showRemoteToast('Đã rời phòng khách');
    }
    setWsEpoch((n) => n + 1);
  }, [showRemoteToast]);

  const joinRoom = useCallback(
    async (rawCode: string) => {
      const digits = rawCode.replace(/\D/g, '').slice(0, 6);
      if (digits.length !== 6) return;

      // If user entered their own Personal Account PIN, return straight to their own Personal Room!
      if (
        youtubeAuthRef.current.loggedIn &&
        youtubeAuthRef.current.account?.guestPin === digits &&
        youtubeAuthRef.current.account?.personalRoomId
      ) {
        await leaveGuestRoom();
        return;
      }

      manualVisitedPinRef.current = digits;
      onRecordJoinedRoomRef.current?.({
        roomPin: digits,
        bumpTimestamp: true,
      });

      if (youtubeAuthRef.current.loggedIn) {
        // Session-only guest override: never overwrite persistent account room so reopening app/web enters main room first!
        setGuestRoomOverride(digits);
        guestOverrideRef.current = digits;
        setIsGuestSession(true);
        isGuestSessionRef.current = true;
        setRoomCode(digits);
        roomCodeRef.current = digits;
        setDisplayRoomPin(digits);
        setWsEpoch((n) => n + 1);
        return;
      }

      const clean = await storageService.saveRoomCode(digits);
      setRoomCode(clean);
      roomCodeRef.current = clean;
      setDisplayRoomPin(clean);
      setWsEpoch((n) => n + 1);
    },
    [leaveGuestRoom]
  );

  const regenerateRoom = useCallback(async () => {
    if (youtubeAuthRef.current.loggedIn && guestOverrideRef.current) {
      await leaveGuestRoom();
      return;
    }
    if (youtubeAuthRef.current.loggedIn && youtubeAuthRef.current.account?.personalRoomId) {
      showRemoteToast('Mỗi tài khoản Google có 1 phòng cố định riêng');
      return;
    }
    manualVisitedPinRef.current = null;
    const randomSix = String(Math.floor(100000 + Math.random() * 900000));
    const clean = await storageService.saveRoomCode(randomSix);
    setRoomCode(clean);
    roomCodeRef.current = clean;
    setDisplayRoomPin(clean);
    setWsEpoch((n) => n + 1);
  }, [leaveGuestRoom, showRemoteToast]);

  const renameDevice = useCallback(
    async (newName: string) => {
      const clean = newName.trim().slice(0, 36);
      if (!clean) return;
      const updated: DeviceIdentity = {
        ...identityRef.current,
        deviceName: clean,
      };
      setDeviceIdentity(updated);
      identityRef.current = updated;
      await storageService.saveIdentity(updated);
      sendWsJson({ type: 'update_device', deviceName: clean });
    },
    [sendWsJson]
  );

  const removeConnectedDevice = useCallback(
    (targetDeviceId: string, deviceName?: string) => {
      if (!targetDeviceId) return;
      if (targetDeviceId === identityRef.current.deviceId) {
        showRemoteToast('Không thể xóa thiết bị bạn đang trực tiếp sử dụng');
        return;
      }
      setConnectedDevices((prev) =>
        prev.filter((d) => d.deviceId !== targetDeviceId)
      );
      sendWsJson({
        type: 'remove_device',
        targetDeviceId,
      });
      showRemoteToast(
        `Đã xóa thiết bị "${deviceName || targetDeviceId}" khỏi phòng`
      );
    },
    [sendWsJson, showRemoteToast]
  );

  const refreshDiscovery = useCallback(async () => {
    setIsRefreshingDiscovery(true);
    try {
      const wasKicked = kickedPausedRef.current;
      kickedPausedRef.current = false;

      const wsOpen =
        wsRef.current && wsRef.current.readyState === WebSocket.OPEN;
      if (wasKicked || !wsOpen) {
        setWsEpoch((n) => n + 1);
      } else {
        sendWsJson({ type: 'refresh_devices' });
        sendWsJson({ type: 'ping', clientSentAt: Date.now() });
      }

      const [health, auth] = await Promise.all([
        apiService.checkHealth(true),
        apiService.getYoutubeAuthStatus().catch(() => null),
      ]);
      setServerHealth(health);
      if (auth) {
        setYoutubeAuth(auth);
        youtubeAuthRef.current = auth;
      }
      showRemoteToast('Đã làm mới danh sách thiết bị & trạng thái phòng');
    } finally {
      setIsRefreshingDiscovery(false);
    }
  }, [sendWsJson, showRemoteToast]);

  const updateServerUrl = useCallback(async (customUrl: string | null) => {
    const health = await apiService.setCustomServerUrl(customUrl);
    setServerHealth(health);
    setWsEpoch((n) => n + 1);
  }, []);

  const startYoutubeLogin = useCallback(async (): Promise<YoutubeAuthStatus> => {
    const status = await apiService.startYoutubeDeviceLogin();
    setYoutubeAuth(status);
    youtubeAuthRef.current = status;
    return status;
  }, []);

  const logoutYoutube = useCallback(async (): Promise<void> => {
    const status = await apiService.logoutYoutubeAccount();
    setYoutubeAuth(status);
    youtubeAuthRef.current = status;
    await storageService.clearLegacyGuestOverride();
    setGuestRoomOverride(null);
    guestOverrideRef.current = null;
    manualVisitedPinRef.current = null;
    setIsGuestSession(false);
    isGuestSessionRef.current = false;

    const freshSix = String(Math.floor(100000 + Math.random() * 900000));
    const clean = await storageService.saveRoomCode(freshSix);
    setRoomCode(clean);
    roomCodeRef.current = clean;
    setDisplayRoomPin(clean);
    setIsPersonalRoom(false);
    setWsEpoch((n) => n + 1);
    showRemoteToast('Đã ngắt kết nối tài khoản Google');
  }, [showRemoteToast]);

  const refreshYoutubeAuth = useCallback(async (): Promise<YoutubeAuthStatus> => {
    const status = await apiService.getYoutubeAuthStatus();
    setYoutubeAuth(status);
    youtubeAuthRef.current = status;
    return status;
  }, []);

  const broadcastLibrary = useCallback(
    (library: LibraryState) => {
      if (isGuestSessionRef.current) {
        // Save directly to user's own Personal Account Room (never overwrite Host's room!)
        const ownPersonalRoom = youtubeAuthRef.current.loggedIn
          ? youtubeAuthRef.current.account?.personalRoomId
          : null;
        if (ownPersonalRoom) {
          apiService.pushLibraryFallback(ownPersonalRoom, library).catch(() => {});
        }
        return;
      }
      const sent = sendWsJson({ type: 'library_sync', library });
      if (!sent && roomCodeRef.current !== '------') {
        apiService.pushLibraryFallback(roomCodeRef.current, library).catch(() => {});
      }
    },
    [sendWsJson]
  );

  const dismissError = useCallback(() => {
    setPlayerError(null);
  }, []);

  return {
    currentTrack,
    queue,
    queueMode,
    isRefreshingQueue,
    isPlaying,
    isBuffering,
    positionMs,
    durationMs,
    volume,
    repeatMode,
    isShuffle,
    isAutoplay,
    playerError,
    roomCode,
    displayRoomPin,
    isPersonalRoom,
    isGuestSession,
    hostAccountName,
    deviceIdentity,
    deviceRole,
    activeSpeakerDevice,
    activeSpeakerLabel,
    connectedDevices,
    wsStatus,
    wsRttMs,
    serverHealth,
    youtubeAuth,
    lastRemoteToast,
    playTrack,
    playFromQueue,
    addToQueue,
    removeFromQueue,
    togglePlayPause,
    seekTo,
    nextTrack,
    previousTrack,
    setVolume,
    toggleShuffle,
    cycleRepeatMode,
    toggleAutoplay,
    dismissError,
    setDeviceRole,
    selectOutputDevice,
    removeConnectedDevice,
    isRefreshingDiscovery,
    joinRoom,
    leaveGuestRoom,
    regenerateRoom,
    renameDevice,
    refreshDiscovery,
    updateServerUrl,
    startYoutubeLogin,
    logoutYoutube,
    refreshYoutubeAuth,
    broadcastLibrary,
  };
}
