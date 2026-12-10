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
  ActiveRoomSummary,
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
  deviceIdentity: DeviceIdentity;
  deviceRole: DeviceRole;
  activeSpeakerDevice: ConnectedDevice | null;
  activeSpeakerLabel: string;
  connectedDevices: ConnectedDevice[];
  activeLanRooms: ActiveRoomSummary[];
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
  joinRoom: (code: string) => Promise<void>;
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
  ) => void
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
  const [deviceIdentity, setDeviceIdentity] = useState<DeviceIdentity>({
    deviceId: 'init',
    deviceName: 'YoutubeBox',
  });
  const [deviceRole, setDeviceRoleState] = useState<DeviceRole>('player');
  const [connectedDevices, setConnectedDevices] = useState<ConnectedDevice[]>([]);
  const [activeLanRooms, setActiveLanRooms] = useState<ActiveRoomSummary[]>([]);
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
  const [wsEpoch, setWsEpoch] = useState<number>(0);

  // Active Speaker engine refs (AudioPlaylist on iOS/Android for Dynamic Island Next/Prev + AudioPlayer on Web)
  const playerRef = useRef<AudioPlayer | null>(null);
  const nativePlaylistRef = useRef<AudioPlaylist | null>(null);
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

  const wsRef = useRef<WebSocket | null>(null);
  const loadGenRef = useRef<number>(0);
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
  onLibraryReceivedRef.current = onLibraryReceived;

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
        // Ignore listener removal errors
      }
      statusSubRef.current = null;
    }

    if (trackChangedSubRef.current) {
      try {
        trackChangedSubRef.current.remove();
      } catch {
        // Ignore listener removal errors
      }
      trackChangedSubRef.current = null;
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
        // Ignore already destroyed playlist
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
        // Ignore already released player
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
      setIsBuffering(true);
      setPlayerError(null);

      unloadRemoteMirrorPlayer();
      unloadLocalPlayer();
      await ensureBackgroundAudioSession();

      try {
        const streamUrl = await apiService.getStreamProxyUrl(track.id, forceRefresh);
        if (gen !== loadGenRef.current) return;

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

        // 1. NATIVE (iOS Dynamic Island / Lock Screen & Android MediaSession):
        // Use AudioPlaylist [prevSentinel, activeTrack, nextSentinel] at index 1 so MPRemoteCommandCenter
        // enables |<< Previous Track, Play/Pause, >>| Next Track, AND the Lock Screen Scrub Bar!
        if (Platform.OS !== 'web') {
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

          // Activate AVAudioSession & periodic time observer BEFORE registering MPNowPlayingInfoCenter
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
          let pendingInitialSeekSec = startMs > 800 ? startMs / 1000 : 0;
          let lastTickMs = Math.max(0, startMs);

          if (!forceRefresh) {
            nativeLoadTimeoutRef.current = setTimeout(() => {
              if (gen === loadGenRef.current && !hasLoadedSlotOne) {
                loadLocalAudio(track, startMs, shouldPlay, true).catch(() => {});
              }
            }, 15000);
          }

          const statusSub = playlist.addListener(
            'playlistStatusUpdate',
            (status: AudioPlaylistStatus) => {
              if (gen !== loadGenRef.current) return;
              if (status.currentIndex !== 1) return;

              if (status.isLoaded && !hasLoadedSlotOne) {
                hasLoadedSlotOne = true;
                if (nativeLoadTimeoutRef.current) {
                  clearTimeout(nativeLoadTimeoutRef.current);
                  nativeLoadTimeoutRef.current = null;
                }
                // Refresh Lock Screen metadata once AVPlayerItem is readyToPlay so duration & artwork latch
                try {
                  playlist.updateLockScreenMetadata(lockMetadata);
                } catch {
                  // Ignore metadata update error
                }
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
                hasLoadedSlotOne && Date.now() >= localProgrammaticUntilRef.current;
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
                  // Restart current song cleanly at 0:00 on slot 1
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
                    // Ignore metadata refresh error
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

        // 2. WEB BROWSER ENGINE (HTML5 Audio + MediaSession API)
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

              if (!forceRefresh && !retriedOnError) {
                retriedOnError = true;
                loadLocalAudio(track, startMs, shouldPlay, true).catch(() => {});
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
            apiService.prewarmStream(refreshedQueue[1].id).catch(() => {});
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
      recordBackStack: boolean = true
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
          apiService.prewarmStream(targetQueue[idx + 1].id).catch(() => {});
        }
      } else if (isAutoplayRef.current) {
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

    const activePlayable = nativePlaylistRef.current ?? playerRef.current;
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
          // Ignore volume mutation errors
        }
      }
      if (playerRef.current) {
        try {
          playerRef.current.volume = clamped;
        } catch {
          // Ignore volume mutation errors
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
        apiService.prewarmStream(track.id).catch(() => {});
        pushPlayerSnapshot({ queue: nextQueue });
        return;
      }

      const exists = queueRef.current.some((t) => t.id === track.id);
      const nextQueue = exists ? queueRef.current : [...queueRef.current, track];
      setQueue(nextQueue);
      queueRef.current = nextQueue;
      apiService.prewarmStream(track.id).catch(() => {});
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

  // NATIVE DYNAMIC ISLAND & LOCK SCREEN REMOTE MIRROR ENGINE:
  // Keeps Dynamic Island & Lock Screen live with artwork, scrub bar, Play/Pause, |<<, >>|
  // even when iPhone 15 Pro Max is acting as a Remote controlling Desktop/Web speaker!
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
        // Ignore non-critical metadata refresh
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
      // Call play() once to activate AVAudioSession & register periodic/seek time observer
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
        // Ignore lock screen registration failure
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
              // Ignore metadata update error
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

          // 1. User tapped Play or Pause on Dynamic Island / Lock Screen / AirPods while in Remote mode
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

          // 2. User scrubbed the Lock Screen / Dynamic Island progress bar while in Remote mode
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

          // Return mirror playlist back to slot 1 so consecutive Next/Prev taps keep working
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
      const isPlaylist = Boolean(playlistQueue && playlistQueue.length > 0);
      const nextMode: QueueMode = isPlaylist ? 'playlist' : 'radio';
      const initialQueue: Track[] = isPlaylist && playlistQueue ? playlistQueue : [track];

      if (!isPlaylist) {
        manualPinnedRef.current = [];
      }

      if (deviceRoleRef.current === 'remote') {
        setCurrentTrack(track);
        currentTrackRef.current = track;
        setQueueMode(nextMode);
        queueModeRef.current = nextMode;
        setQueue(initialQueue);
        queueRef.current = initialQueue;
        setPositionMs(0);
        positionMsRef.current = 0;
        const dur = Math.max(0, (track.durationSeconds || 0) * 1000);
        setDurationMs(dur);
        durationMsRef.current = dur;
        setIsPlaying(true);
        isPlayingRef.current = true;
        remoteAnchorRef.current = { positionMs: 0, at: Date.now() };
        sendRemoteCommand({
          action: 'PLAY_TRACK',
          track,
          queue: isPlaylist ? playlistQueue : undefined,
          mode: nextMode,
        });
        return;
      }
      await executePlayTrackLocal(track, playlistQueue, nextMode, true);
    },
    [executePlayTrackLocal, sendRemoteCommand]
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
      if (deviceRoleRef.current === 'remote') {
        sendRemoteCommand({ action: 'QUEUE_ADD', track });
        showRemoteToast(`Đã thêm "${track.title}" vào hàng đợi máy phát`);
        return;
      }
      executeQueueAddLocal(track);
      showRemoteToast(`Đã thêm "${track.title}" vào danh sách chờ`);
    },
    [executeQueueAddLocal, sendRemoteCommand, showRemoteToast]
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

  useEffect(() => {
    let mounted = true;
    ensureBackgroundAudioSession().catch(() => {});

    (async () => {
      const [identity, savedCode, savedRole, health, rooms, ytStatus] = await Promise.all([
        storageService.getOrCreateIdentity(),
        storageService.getOrCreateRoomCode(),
        storageService.getDeviceRole(),
        apiService.checkHealth(),
        apiService.getActiveRooms(),
        apiService.getYoutubeAuthStatus(),
      ]);

      if (!mounted) return;
      setDeviceIdentity(identity);
      identityRef.current = identity;
      setRoomCode(savedCode);
      roomCodeRef.current = savedCode;
      setDeviceRoleState(savedRole);
      deviceRoleRef.current = savedRole;
      setServerHealth(health);
      setActiveLanRooms(rooms);
      setYoutubeAuth(ytStatus);
      setWsEpoch((n) => n + 1);
    })();

    return () => {
      mounted = false;
      loadGenRef.current += 1;
      unloadRemoteMirrorPlayer();
      unloadLocalPlayer();
    };
  }, [unloadLocalPlayer, unloadRemoteMirrorPlayer]);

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
            true
          ).catch(() => {});
          break;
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
      if (disposed) return;
      setWsStatus('connecting');

      const baseUrl = await apiService.resolveBaseUrl();
      if (disposed) return;
      const wsUrl = httpToWsUrl(baseUrl);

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
          if (msg.library) {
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

          unloadRemoteMirrorPlayer();
          setDeviceRoleState('player');
          deviceRoleRef.current = 'player';
          storageService.saveDeviceRole('player').catch(() => {});
          showRemoteToast('Thiết bị này đã trở thành Loa chính');

          const trackToPlay = incomingSnap?.currentTrack ?? currentTrackRef.current;
          const startPos = incomingSnap?.positionMs ?? positionMsRef.current;
          const shouldResume =
            incomingSnap !== undefined ? Boolean(incomingSnap.isPlaying) : true;

          if (trackToPlay) {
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
          if (deviceRoleRef.current === 'remote') {
            applyRemoteSnapshot(msg.playback as PlaybackSnapshot);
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

        if (msg.type === 'library_synced' && msg.library) {
          onLibraryReceivedRef.current?.(msg.library as LibraryState, () => {});
          return;
        }

        if (msg.type === 'youtube_auth_updated' && msg.auth) {
          const nextAuth = msg.auth as YoutubeAuthStatus;
          setYoutubeAuth(nextAuth);
          if (nextAuth.loggedIn && nextAuth.account) {
            showRemoteToast(`Đã kết nối YouTube: ${nextAuth.account.name}`);
          }
        }
      };

      sock.onerror = () => {
        if (!disposed) setWsStatus('error');
      };

      sock.onclose = () => {
        if (rttInterval) clearInterval(rttInterval);
        if (disposed) return;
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
          // Ignore close errors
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
        if (!sent || deviceRoleRef.current !== 'player') {
          await setDeviceRole('player');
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
    [sendWsJson, setDeviceRole, unloadLocalPlayer]
  );

  const joinRoom = useCallback(async (rawCode: string) => {
    const clean = await storageService.saveRoomCode(rawCode);
    setRoomCode(clean);
    roomCodeRef.current = clean;
    setWsEpoch((n) => n + 1);
  }, []);

  const regenerateRoom = useCallback(async () => {
    const randomSix = String(Math.floor(100000 + Math.random() * 900000));
    await joinRoom(randomSix);
  }, [joinRoom]);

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

  const refreshDiscovery = useCallback(async () => {
    const [health, rooms] = await Promise.all([
      apiService.checkHealth(true),
      apiService.getActiveRooms(),
    ]);
    setServerHealth(health);
    setActiveLanRooms(rooms);
  }, []);

  const updateServerUrl = useCallback(async (customUrl: string | null) => {
    const health = await apiService.setCustomServerUrl(customUrl);
    setServerHealth(health);
    const rooms = await apiService.getActiveRooms();
    setActiveLanRooms(rooms);
    setWsEpoch((n) => n + 1);
  }, []);

  const startYoutubeLogin = useCallback(async (): Promise<YoutubeAuthStatus> => {
    const status = await apiService.startYoutubeDeviceLogin();
    setYoutubeAuth(status);
    return status;
  }, []);

  const logoutYoutube = useCallback(async (): Promise<void> => {
    const status = await apiService.logoutYoutubeAccount();
    setYoutubeAuth(status);
    showRemoteToast('Đã ngắt kết nối tài khoản YouTube');
  }, [showRemoteToast]);

  const refreshYoutubeAuth = useCallback(async (): Promise<YoutubeAuthStatus> => {
    const status = await apiService.getYoutubeAuthStatus();
    setYoutubeAuth(status);
    return status;
  }, []);

  const broadcastLibrary = useCallback(
    (library: LibraryState) => {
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
    deviceIdentity,
    deviceRole,
    activeSpeakerDevice,
    activeSpeakerLabel,
    connectedDevices,
    activeLanRooms,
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
    joinRoom,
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
