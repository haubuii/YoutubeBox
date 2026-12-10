export interface Track {
  id: string;
  title: string;
  artist: string;
  thumbnailUrl: string;
  durationSeconds: number;
  addedBy?: string;
}

export interface Playlist {
  id: string;
  title: string;
  youtubePlaylistId: string | null;
  tracks: Track[];
  createdAt: number;
}

export interface JoinedRoomHistoryItem {
  roomPin: string;
  hostName: string | null;
  lastTrackTitle: string | null;
  lastJoinedAt: number;
}

export interface LibraryState {
  likedTracks: Track[];
  playlists: Playlist[];
  joinedRooms?: JoinedRoomHistoryItem[];
  updatedAt: number;
}

export type DeviceRole = 'player' | 'remote';

export type RepeatMode = 'off' | 'all' | 'one';

export type QueueMode = 'playlist' | 'radio';

export type WsConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

export type AppTab = 'discover' | 'library' | 'remote';

export interface ConnectedDevice {
  deviceId: string;
  deviceName: string;
  role: DeviceRole;
  platform: string;
  connectedAt: number;
  accountName?: string | null;
  isGuest?: boolean;
}

export interface ActiveRoomSummary {
  roomCode: string;
  deviceCount: number;
  playerCount: number;
  primaryPlayerName: string;
  currentTrack: Track | null;
  isPlaying: boolean;
}

export interface PlaybackSnapshot {
  currentTrack: Track | null;
  queue: Track[];
  queueMode?: QueueMode;
  isPlaying: boolean;
  positionMs: number;
  durationMs: number;
  volume: number;
  repeatMode: RepeatMode;
  isShuffle: boolean;
  isAutoplay?: boolean;
  updatedAt: number;
}

export interface YoutubeAccountProfile {
  id?: string;
  name: string;
  handle: string | null;
  photoUrl: string | null;
  personalRoomId?: string;
  guestPin?: string;
}

export interface YoutubePendingDeviceAuth {
  userCode: string;
  verificationUrl: string;
  intervalSec: number;
  expiresAt: number;
}

export interface YoutubeAuthStatus {
  loggedIn: boolean;
  status: 'signed_out' | 'pending' | 'signed_in';
  account: YoutubeAccountProfile | null;
  pendingAuth: YoutubePendingDeviceAuth | null;
  error: string | null;
}

export interface RecommendationSection {
  id: string;
  title: string;
  tracks: Track[];
}

export interface GoogleYoutubePlaylist {
  id: string;
  browseId: string;
  title: string;
  subtitle: string;
  trackCountText: string;
  thumbnailUrl: string;
}

export type RemoteCommand =
  | {
      action: 'PLAY_TRACK';
      track: Track;
      queue?: Track[];
      initialRadioQueue?: Track[];
      mode?: QueueMode;
      skipHostRadioFetch?: boolean;
    }
  | {
      action: 'SYNC_RADIO_QUEUE';
      seedTrackId: string;
      tracks: Track[];
    }
  | { action: 'QUEUE_ADD'; track: Track }
  | { action: 'TOGGLE_PLAY' }
  | { action: 'SEEK'; positionMs: number }
  | { action: 'NEXT' }
  | { action: 'PREV' }
  | { action: 'SET_VOLUME'; volume: number }
  | { action: 'TOGGLE_SHUFFLE' }
  | { action: 'CYCLE_REPEAT' }
  | { action: 'TOGGLE_AUTOPLAY' }
  | { action: 'CLAIM_SPEAKER'; claimantId: string; claimantName: string };

export interface ServerHealthStatus {
  online: boolean;
  baseUrl: string;
  wsUrl: string;
  engine: string | null;
  latencyMs: number | null;
  lanUrls?: string[];
}
