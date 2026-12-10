import { Platform } from 'react-native';

/**
 * Zero-Bandwidth Official YouTube IFrame Player Engine for Desktop Web
 * - Streams directly from YouTube to the user's browser (0 bytes Server bandwidth, 0 VPS IP blocks!)
 * - Continues playing when browser tab is backgrounded or minimized on Desktop
 * - Automatically signals `<250ms` fallback to `.m4a` proxy if a VEVO/label video disables embedding (101/150)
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
  playVideo: () => void;
  pauseVideo: () => void;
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
let mountCounter = 0;

export function isDesktopWebBrowser(): boolean {
  if (Platform.OS !== 'web' || typeof window === 'undefined' || typeof navigator === 'undefined') {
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
    }, 7000);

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

export class WebYoutubeIframeController {
  private instance: YtIframePlayerInstance | null = null;
  private hostDiv: HTMLElement | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private readyWatchdog: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  private isReady = false;
  private desiredVolume = 1;
  private desiredPlay = true;

  constructor(
    videoId: string,
    startSeconds: number,
    shouldPlay: boolean,
    initialVolume: number,
    onStatus: (status: WebYtPlayerStatus) => void,
    onFallbackToProxy: (reason: string) => void
  ) {
    this.desiredVolume = Math.min(1, Math.max(0, Number.isFinite(initialVolume) ? initialVolume : 1));
    this.desiredPlay = shouldPlay;

    this.readyWatchdog = setTimeout(() => {
      if (!this.disposed && !this.isReady) {
        onFallbackToProxy('iframe_ready_timeout');
      }
    }, 6500);

    loadYoutubeIframeApi()
      .then((YT) => {
        if (this.disposed || typeof document === 'undefined') return;

        const elemId = `yb_yt_iframe_${++mountCounter}_${Date.now()}`;
        const wrapper = document.createElement('div');
        wrapper.style.position = 'fixed';
        wrapper.style.right = '0px';
        wrapper.style.bottom = '0px';
        wrapper.style.width = '2px';
        wrapper.style.height = '2px';
        wrapper.style.opacity = '0.001';
        wrapper.style.pointerEvents = 'none';
        wrapper.style.overflow = 'hidden';
        wrapper.style.zIndex = '-1';

        const inner = document.createElement('div');
        inner.id = elemId;
        wrapper.appendChild(inner);
        document.body.appendChild(wrapper);
        this.hostDiv = wrapper;

        const origin =
          typeof window !== 'undefined' && window.location?.origin
            ? window.location.origin
            : undefined;

        this.instance = new YT.Player(elemId, {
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
            onReady: () => {
              if (this.disposed || !this.instance) return;
              this.isReady = true;
              if (this.readyWatchdog) {
                clearTimeout(this.readyWatchdog);
                this.readyWatchdog = null;
              }
              try {
                this.instance.setVolume(Math.round(this.desiredVolume * 100));
                if (startSeconds > 0.8) {
                  this.instance.seekTo(startSeconds, true);
                }
                if (this.desiredPlay) {
                  this.instance.playVideo();
                } else {
                  this.instance.pauseVideo();
                }
              } catch {
                // Ignore transient player ready call errors
              }

              this.pollTimer = setInterval(() => {
                if (this.disposed || !this.instance) return;
                try {
                  const st = this.instance.getPlayerState();
                  // YT.PlayerState: -1 unstarted, 0 ended, 1 playing, 2 paused, 3 buffering, 5 cued
                  const currentTime = Number(this.instance.getCurrentTime()) || 0;
                  const duration = Number(this.instance.getDuration()) || 0;
                  onStatus({
                    isLoaded: st === 1 || st === 2 || st === 5 || duration > 0,
                    isBuffering: st === 3 || st === -1,
                    playing: st === 1,
                    currentTime,
                    duration,
                    didJustFinish: false,
                  });
                } catch {
                  // Ignore polling exceptions
                }
              }, 400);
            },
            onStateChange: (ev) => {
              if (this.disposed || !this.instance) return;
              const st = ev.data;
              const currentTime = Number(this.instance.getCurrentTime?.()) || 0;
              const duration = Number(this.instance.getDuration?.()) || 0;
              onStatus({
                isLoaded: st === 1 || st === 2 || st === 0 || duration > 0,
                isBuffering: st === 3,
                playing: st === 1,
                currentTime,
                duration,
                didJustFinish: st === 0,
              });
            },
            onError: (ev) => {
              if (this.disposed) return;
              // Error 101 / 150 = owner disabled embed (VEVO etc.) -> seamless fallback to .m4a proxy!
              onFallbackToProxy(`yt_iframe_error_${ev.data}`);
            },
          },
        });
      })
      .catch((err) => {
        if (!this.disposed) {
          onFallbackToProxy(err instanceof Error ? err.message : 'iframe_load_failed');
        }
      });
  }

  play(): void {
    this.desiredPlay = true;
    try {
      this.instance?.playVideo();
    } catch {
      // Ignore
    }
  }

  pause(): void {
    this.desiredPlay = false;
    try {
      this.instance?.pauseVideo();
    } catch {
      // Ignore
    }
  }

  async seekTo(seconds: number): Promise<void> {
    try {
      this.instance?.seekTo(Math.max(0, seconds), true);
    } catch {
      // Ignore
    }
  }

  setVolume(vol: number): void {
    const clamped = Math.min(1, Math.max(0, Number.isFinite(vol) ? vol : 1));
    this.desiredVolume = clamped;
    try {
      this.instance?.setVolume(Math.round(clamped * 100));
    } catch {
      // Ignore
    }
  }

  destroy(): void {
    this.disposed = true;
    if (this.readyWatchdog) {
      clearTimeout(this.readyWatchdog);
      this.readyWatchdog = null;
    }
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.instance) {
      try {
        this.instance.destroy();
      } catch {
        // Ignore
      }
      this.instance = null;
    }
    if (this.hostDiv && this.hostDiv.parentNode) {
      this.hostDiv.parentNode.removeChild(this.hostDiv);
      this.hostDiv = null;
    }
  }
}
