import { Platform } from 'react-native';

/**
 * Zero-Bandwidth Official YouTube IFrame Player Engine for Desktop Web
 * - Uses a SINGLETON persistent `YT.Player` (`loadVideoById`) so backgrounded tabs in
 *   Chrome / Opera / Edge NEVER lose autoplay permission or AudioFocus between songs!
 * - Keeps a `200x200` off-screen viewport (`left: -9999px; opacity: 1`) + silent WebAudio
 *   keep-alive oscillator so Chromium/Opera Tab Snoozer never suspends background playback.
 * - Automatically signals `<250ms` fallback to `.m4a` proxy if a VEVO/label video disables embedding (101/150).
 */

export interface WebYtPlayerStatus {
  isLoaded: boolean;
  isBuffering: boolean;
  playing: boolean;
  currentTime: number;
  duration: number;
  didJustFinish: boolean;
}

interface YtIframePlayerInstance {
  loadVideoById: (
    videoIdOrOpts: string | { videoId: string; startSeconds?: number }
  ) => void;
  cueVideoById?: (
    videoIdOrOpts: string | { videoId: string; startSeconds?: number }
  ) => void;
  playVideo: () => void;
  pauseVideo: () => void;
  stopVideo?: () => void;
  seekTo: (seconds: number, allowSeekAhead: boolean) => void;
  setVolume: (volumePercent: number) => void;
  getCurrentTime: () => number;
  getDuration: () => number;
  getPlayerState: () => number;
  destroy: () => void;
}

interface YtGlobalNamespace {
  Player: new (
    elementId: string,
    config: {
      height: string;
      width: string;
      videoId: string;
      playerVars?: Record<string, string | number>;
      events?: {
        onReady?: () => void;
        onStateChange?: (ev: { data: number }) => void;
        onError?: (ev: { data: number }) => void;
      };
    }
  ) => YtIframePlayerInstance;
}

let ytApiLoadPromise: Promise<YtGlobalNamespace> | null = null;
let gestureUnlockInstalled = false;

// Persistent singleton player & event delegates so background tabs never recreate cross-origin iframes
let sharedPlayerInstance: YtIframePlayerInstance | null = null;
let sharedPlayerReady = false;
let sharedHostDiv: HTMLElement | null = null;
let activeStateListener: ((st: number) => void) | null = null;
let activeErrorListener: ((code: number) => void) | null = null;
let activeReadyListener: (() => void) | null = null;

// Silent WebAudio Keep-Alive prevents Opera / Chrome / Edge from snoozing background audio tabs between tracks
let keepAliveCtx: AudioContext | null = null;
let keepAliveOsc: OscillatorNode | null = null;

function setBackgroundAudioKeepAlive(active: boolean): void {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return;

    if (active) {
      if (!keepAliveCtx) {
        keepAliveCtx = new AudioCtx();
      }
      if (keepAliveCtx.state === 'suspended') {
        keepAliveCtx.resume().catch(() => {});
      }
      if (!keepAliveOsc && keepAliveCtx.state === 'running') {
        const osc = keepAliveCtx.createOscillator();
        const gain = keepAliveCtx.createGain();
        // Inaudible (-100 dB) signal keeps Chromium AudioService wake-lock alive across song transitions
        gain.gain.value = 0.00001;
        osc.frequency.value = 1;
        osc.connect(gain);
        gain.connect(keepAliveCtx.destination);
        osc.start();
        keepAliveOsc = osc;
      }
    } else if (keepAliveCtx && keepAliveCtx.state === 'running') {
      if (keepAliveOsc) {
        try {
          keepAliveOsc.stop();
          keepAliveOsc.disconnect();
        } catch {
          // Ignore
        }
        keepAliveOsc = null;
      }
      keepAliveCtx.suspend().catch(() => {});
    }
  } catch {
    // Ignore browsers without WebAudio
  }
}

export function unlockWebAudioAndIframe(): void {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (AudioCtx) {
      if (!keepAliveCtx) keepAliveCtx = new AudioCtx();
      if (keepAliveCtx.state === 'suspended') {
        keepAliveCtx.resume().catch(() => {});
      }
    }
    loadYoutubeIframeApi().catch(() => {});
  } catch {
    // Ignore
  }
}

export function installWebGestureUnlockHook(): void {
  if (
    Platform.OS !== 'web' ||
    typeof document === 'undefined' ||
    gestureUnlockInstalled
  ) {
    return;
  }
  gestureUnlockInstalled = true;
  const onFirstGesture = () => {
    unlockWebAudioAndIframe();
  };
  document.addEventListener('touchstart', onFirstGesture, {
    passive: true,
    once: true,
  });
  document.addEventListener('pointerdown', onFirstGesture, {
    passive: true,
    once: true,
  });
}

export function isDesktopWebBrowser(): boolean {
  if (
    Platform.OS !== 'web' ||
    typeof window === 'undefined' ||
    typeof navigator === 'undefined'
  ) {
    return false;
  }
  const ua = navigator.userAgent || '';
  const isMobileUa = /iPhone|iPad|iPod|Android|Mobile/i.test(ua);
  return !isMobileUa;
}

function loadYoutubeIframeApi(): Promise<YtGlobalNamespace> {
  if (ytApiLoadPromise) return ytApiLoadPromise;

  ytApiLoadPromise = new Promise<YtGlobalNamespace>((resolve, reject) => {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
      reject(new Error('DOM unavailable'));
      return;
    }

    const win = window as unknown as {
      YT?: YtGlobalNamespace;
      onYouTubeIframeAPIReady?: () => void;
    };

    if (win.YT && typeof win.YT.Player === 'function') {
      resolve(win.YT);
      return;
    }

    const timeout = setTimeout(() => {
      ytApiLoadPromise = null;
      reject(new Error('YouTube IFrame API load timeout'));
    }, 8000);

    const prevCallback = win.onYouTubeIframeAPIReady;
    win.onYouTubeIframeAPIReady = () => {
      if (prevCallback) prevCallback();
      clearTimeout(timeout);
      if (win.YT && typeof win.YT.Player === 'function') {
        resolve(win.YT);
      } else {
        ytApiLoadPromise = null;
        reject(new Error('YouTube IFrame API missing YT.Player'));
      }
    };

    const existingScript = document.querySelector(
      'script[src="https://www.youtube.com/iframe_api"]'
    );
    if (!existingScript) {
      const tag = document.createElement('script');
      tag.src = 'https://www.youtube.com/iframe_api';
      tag.async = true;
      tag.onerror = () => {
        clearTimeout(timeout);
        ytApiLoadPromise = null;
        reject(new Error('Failed to load YouTube IFrame script'));
      };
      document.head.appendChild(tag);
    }
  });

  return ytApiLoadPromise;
}

function resetSharedPlayerSingleton(): void {
  sharedPlayerReady = false;
  if (sharedPlayerInstance) {
    try {
      sharedPlayerInstance.destroy();
    } catch {
      // Ignore
    }
    sharedPlayerInstance = null;
  }
  if (sharedHostDiv && sharedHostDiv.parentNode) {
    sharedHostDiv.parentNode.removeChild(sharedHostDiv);
  }
  sharedHostDiv = null;
}

function setMobileInteractiveOverlay(visible: boolean): void {
  if (!sharedHostDiv || isDesktopWebBrowser()) return;
  if (visible) {
    sharedHostDiv.style.right = '16px';
    sharedHostDiv.style.bottom = '136px';
    sharedHostDiv.style.width = '240px';
    sharedHostDiv.style.height = '136px';
    sharedHostDiv.style.opacity = '1';
    sharedHostDiv.style.pointerEvents = 'auto';
    sharedHostDiv.style.zIndex = '9999';
    sharedHostDiv.style.borderRadius = '14px';
    sharedHostDiv.style.border = '2px solid #10E89A';
    sharedHostDiv.style.boxShadow = '0 12px 32px rgba(0,0,0,0.65)';
  } else {
    sharedHostDiv.style.right = '0px';
    sharedHostDiv.style.bottom = '0px';
    sharedHostDiv.style.width = '204px';
    sharedHostDiv.style.height = '204px';
    sharedHostDiv.style.opacity = '0.02';
    sharedHostDiv.style.pointerEvents = 'none';
    sharedHostDiv.style.zIndex = '0';
    sharedHostDiv.style.border = 'none';
    sharedHostDiv.style.boxShadow = 'none';
  }
}

export class WebYoutubeIframeController {
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private readyWatchdog: ReturnType<typeof setTimeout> | null = null;
  private autoplayCheckTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  private hasStartedTrack = false;
  private desiredVolume = 1;
  private desiredPlay = true;

  constructor(
    videoId: string,
    startSeconds: number,
    shouldPlay: boolean,
    initialVolume: number,
    onStatus: (status: WebYtPlayerStatus) => void,
    onFallbackToProxy: (reason: string) => void,
    onAutoplayBlocked?: () => void
  ) {
    this.desiredVolume = Math.min(
      1,
      Math.max(0, Number.isFinite(initialVolume) ? initialVolume : 1)
    );
    this.desiredPlay = shouldPlay;
    setBackgroundAudioKeepAlive(shouldPlay);

    // Only fallback on watchdog if the YT.Player script/singleton itself never became ready
    this.readyWatchdog = setTimeout(() => {
      if (!this.disposed && !this.hasStartedTrack && !sharedPlayerReady) {
        onFallbackToProxy('iframe_ready_timeout');
      }
    }, 10000);

    const bindListenersAndStartPolling = () => {
      if (this.disposed) return;

      activeStateListener = (st: number) => {
        if (this.disposed || !sharedPlayerInstance) return;
        if (st === 1) {
          setMobileInteractiveOverlay(false);
        }
        if (st === 1 || st === 2 || st === 3 || st === 5) {
          this.hasStartedTrack = true;
          if (this.readyWatchdog) {
            clearTimeout(this.readyWatchdog);
            this.readyWatchdog = null;
          }
        }
        const currentTime = Number(sharedPlayerInstance.getCurrentTime?.()) || 0;
        const duration = Number(sharedPlayerInstance.getDuration?.()) || 0;
        onStatus({
          isLoaded: st === 1 || st === 2 || st === 0 || duration > 0,
          isBuffering: st === 3,
          playing: st === 1,
          currentTime,
          duration,
          didJustFinish: st === 0,
        });
      };

      activeErrorListener = (code: number) => {
        if (this.disposed) return;
        if (this.readyWatchdog) {
          clearTimeout(this.readyWatchdog);
          this.readyWatchdog = null;
        }
        // Error 101 / 150 = owner disabled embed (VEVO etc.) -> seamless fallback to .m4a proxy!
        onFallbackToProxy(`yt_iframe_error_${code}`);
      };

      this.pollTimer = setInterval(() => {
        if (this.disposed || !sharedPlayerInstance || !sharedPlayerReady) return;
        try {
          const st = sharedPlayerInstance.getPlayerState();
          const currentTime = Number(sharedPlayerInstance.getCurrentTime()) || 0;
          const duration = Number(sharedPlayerInstance.getDuration()) || 0;
          if (st === 1 || st === 2 || duration > 0) {
            this.hasStartedTrack = true;
            if (this.readyWatchdog) {
              clearTimeout(this.readyWatchdog);
              this.readyWatchdog = null;
            }
          }
          onStatus({
            isLoaded: st === 1 || st === 2 || st === 5 || duration > 0,
            isBuffering: st === 3 || st === -1,
            playing: st === 1,
            currentTime,
            duration,
            didJustFinish: false,
          });
        } catch {
          // Ignore transient polling exceptions
        }
      }, 500);
    };

    const scheduleAutoplayGestureCheck = () => {
      if (!this.desiredPlay || !onAutoplayBlocked) return;
      if (this.autoplayCheckTimer) clearTimeout(this.autoplayCheckTimer);
      this.autoplayCheckTimer = setTimeout(() => {
        if (this.disposed || !this.desiredPlay || !sharedPlayerInstance) return;
        try {
          const st = sharedPlayerInstance.getPlayerState();
          // -1 (unstarted) or 5 (cued) after playVideo() means Mobile Safari/Chrome blocked remote autoplay until user taps
          if (st === -1 || st === 5) {
            setMobileInteractiveOverlay(true);
            onAutoplayBlocked();
          }
        } catch {
          // Ignore
        }
      }, 2200);
    };

    const loadOnReadySingleton = () => {
      if (this.disposed || !sharedPlayerInstance) return;
      this.hasStartedTrack = true;
      if (this.readyWatchdog) {
        clearTimeout(this.readyWatchdog);
        this.readyWatchdog = null;
      }
      try {
        sharedPlayerInstance.setVolume(Math.round(this.desiredVolume * 100));
        const safeStart = startSeconds > 0.8 ? startSeconds : 0;
        if (this.desiredPlay) {
          sharedPlayerInstance.loadVideoById({
            videoId,
            startSeconds: safeStart,
          });
          sharedPlayerInstance.playVideo();
          scheduleAutoplayGestureCheck();
        } else if (typeof sharedPlayerInstance.cueVideoById === 'function') {
          sharedPlayerInstance.cueVideoById({
            videoId,
            startSeconds: safeStart,
          });
        } else {
          sharedPlayerInstance.loadVideoById({
            videoId,
            startSeconds: safeStart,
          });
          sharedPlayerInstance.pauseVideo();
        }
      } catch {
        resetSharedPlayerSingleton();
        onFallbackToProxy('singleton_load_failed');
      }
    };

    // Fast path: Reuse existing live YT.Player singleton (works reliably in background tabs!)
    if (sharedPlayerInstance && sharedPlayerReady) {
      bindListenersAndStartPolling();
      loadOnReadySingleton();
      return;
    }

    loadYoutubeIframeApi()
      .then((YT) => {
        if (this.disposed || typeof document === 'undefined') return;

        if (sharedPlayerInstance && sharedPlayerReady) {
          bindListenersAndStartPolling();
          loadOnReadySingleton();
          return;
        }

        // If a previous mount attempt got stuck before ready, clean it up
        if (sharedPlayerInstance && !sharedPlayerReady) {
          resetSharedPlayerSingleton();
        }

        const elemId = `yb_yt_singleton_${Date.now()}`;
        const wrapper = document.createElement('div');
        const isDesktop = isDesktopWebBrowser();
        // Desktop: off-screen 204x204 opacity:1 prevents Chrome/Opera background tab throttling.
        // Mobile Safari/Chrome: in-viewport 200x200 opacity:0.02 zIndex:0 ensures iOS allows playsinline playback.
        wrapper.style.position = 'fixed';
        if (isDesktop) {
          wrapper.style.left = '-9999px';
          wrapper.style.top = '0px';
          wrapper.style.opacity = '1';
        } else {
          wrapper.style.right = '0px';
          wrapper.style.bottom = '0px';
          wrapper.style.opacity = '0.02';
          wrapper.style.zIndex = '0';
        }
        wrapper.style.width = '204px';
        wrapper.style.height = '204px';
        wrapper.style.pointerEvents = 'none';
        wrapper.style.overflow = 'hidden';

        const inner = document.createElement('div');
        inner.id = elemId;
        wrapper.appendChild(inner);
        document.body.appendChild(wrapper);
        sharedHostDiv = wrapper;

        const origin =
          typeof window !== 'undefined' && window.location?.origin
            ? window.location.origin
            : undefined;

        bindListenersAndStartPolling();

        activeReadyListener = () => {
          sharedPlayerReady = true;
          if (this.disposed || !sharedPlayerInstance) return;
          this.hasStartedTrack = true;
          if (this.readyWatchdog) {
            clearTimeout(this.readyWatchdog);
            this.readyWatchdog = null;
          }
          try {
            sharedPlayerInstance.setVolume(Math.round(this.desiredVolume * 100));
            if (startSeconds > 0.8) {
              sharedPlayerInstance.seekTo(startSeconds, true);
            }
            if (this.desiredPlay) {
              sharedPlayerInstance.playVideo();
              scheduleAutoplayGestureCheck();
            } else {
              sharedPlayerInstance.pauseVideo();
            }
          } catch {
            // Ignore
          }
        };

        sharedPlayerInstance = new YT.Player(elemId, {
          height: '200',
          width: '200',
          videoId,
          playerVars: {
            autoplay: shouldPlay ? 1 : 0,
            controls: 0,
            disablekb: 1,
            fs: 0,
            modestbranding: 1,
            playsinline: 1,
            rel: 0,
            start: startSeconds > 1 ? Math.floor(startSeconds) : 0,
            ...(origin ? { origin } : {}),
          },
          events: {
            onReady: () => activeReadyListener?.(),
            onStateChange: (ev) => activeStateListener?.(ev.data),
            onError: (ev) => activeErrorListener?.(ev.data),
          },
        });
      })
      .catch((err) => {
        if (!this.disposed) {
          onFallbackToProxy(
            err instanceof Error ? err.message : 'iframe_load_failed'
          );
        }
      });
  }

  play(): void {
    this.desiredPlay = true;
    setBackgroundAudioKeepAlive(true);
    try {
      sharedPlayerInstance?.playVideo();
    } catch {
      // Ignore
    }
  }

  pause(): void {
    this.desiredPlay = false;
    setBackgroundAudioKeepAlive(false);
    try {
      sharedPlayerInstance?.pauseVideo();
    } catch {
      // Ignore
    }
  }

  async seekTo(seconds: number): Promise<void> {
    try {
      sharedPlayerInstance?.seekTo(Math.max(0, seconds), true);
    } catch {
      // Ignore
    }
  }

  setVolume(vol: number): void {
    const clamped = Math.min(1, Math.max(0, Number.isFinite(vol) ? vol : 1));
    this.desiredVolume = clamped;
    try {
      sharedPlayerInstance?.setVolume(Math.round(clamped * 100));
    } catch {
      // Ignore
    }
  }

  destroy(): void {
    this.disposed = true;
    setMobileInteractiveOverlay(false);
    if (this.readyWatchdog) {
      clearTimeout(this.readyWatchdog);
      this.readyWatchdog = null;
    }
    if (this.autoplayCheckTimer) {
      clearTimeout(this.autoplayCheckTimer);
      this.autoplayCheckTimer = null;
    }
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    activeStateListener = null;
    activeErrorListener = null;
    activeReadyListener = null;
    setBackgroundAudioKeepAlive(false);
    // Keep `sharedPlayerInstance` alive in paused state so subsequent tracks in background tabs reuse it!
    try {
      sharedPlayerInstance?.pauseVideo();
    } catch {
      // Ignore
    }
  }
}
