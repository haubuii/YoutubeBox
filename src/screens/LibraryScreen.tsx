import React, { useState, useEffect, useCallback } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import {
  DeviceRole,
  GoogleYoutubePlaylist,
  Playlist,
  Track,
  YoutubeAuthStatus,
} from '../types/music.types';
import { apiService } from '../services/apiService';
import { glassTheme } from '../theme/glassTheme';
import { GlassPanel } from '../components/GlassPanel';
import { TrackItem } from '../components/TrackItem';
import { YoutubeAccountModal } from '../components/YoutubeAccountModal';

interface LibraryScreenProps {
  likedTracks: Track[];
  playlists: Playlist[];
  currentTrack: Track | null;
  isPlaying: boolean;
  deviceRole: DeviceRole;
  youtubeAuth: YoutubeAuthStatus;
  isImporting: boolean;
  libraryError: string | null;
  isLiked: (trackId: string) => boolean;
  onPlayTrack: (track: Track, queue: Track[]) => void;
  onQueueAdd: (track: Track) => void;
  onToggleLike: (track: Track) => void;
  onCreatePlaylist: (title: string) => Playlist | null;
  onDeletePlaylist: (playlistId: string) => void;
  onRemoveTrackFromPlaylist: (playlistId: string, trackId: string) => void;
  onImportYoutubePlaylist: (
    url: string
  ) => Promise<{ playlist: Playlist; elapsedMs: number } | null>;
  onClearError: () => void;
  onStartYoutubeLogin: () => Promise<YoutubeAuthStatus>;
  onRefreshYoutubeAuth: () => Promise<YoutubeAuthStatus>;
  onLogoutYoutube: () => Promise<void>;
}

export const LibraryScreen: React.FC<LibraryScreenProps> = ({
  likedTracks,
  playlists,
  currentTrack,
  isPlaying,
  deviceRole,
  youtubeAuth,
  isImporting,
  libraryError,
  isLiked,
  onPlayTrack,
  onQueueAdd,
  onToggleLike,
  onCreatePlaylist,
  onDeletePlaylist,
  onRemoveTrackFromPlaylist,
  onImportYoutubePlaylist,
  onClearError,
  onStartYoutubeLogin,
  onRefreshYoutubeAuth,
  onLogoutYoutube,
}) => {
  const [selectedView, setSelectedView] = useState<'overview' | 'liked' | string>('overview');
  const [activeGooglePl, setActiveGooglePl] = useState<GoogleYoutubePlaylist | null>(null);
  const [googlePlTracks, setGooglePlTracks] = useState<Track[]>([]);
  const [isLoadingGoogleTracks, setIsLoadingGoogleTracks] = useState<boolean>(false);

  const [googlePlaylists, setGooglePlaylists] = useState<GoogleYoutubePlaylist[]>([]);
  const [isLoadingGoogleList, setIsLoadingGoogleList] = useState<boolean>(false);
  const [isAccountModalOpen, setIsAccountModalOpen] = useState<boolean>(false);

  const [newPlaylistTitle, setNewPlaylistTitle] = useState<string>('');
  const [youtubeUrl, setYoutubeUrl] = useState<string>('');
  const [importSuccessMsg, setImportSuccessMsg] = useState<string | null>(null);

  const accentColor =
    deviceRole === 'remote' ? glassTheme.accent.cyan : glassTheme.accent.emerald;

  const fetchGooglePlaylists = useCallback(async () => {
    if (!youtubeAuth.loggedIn) {
      setGooglePlaylists([]);
      return;
    }
    setIsLoadingGoogleList(true);
    try {
      const list = await apiService.getGoogleAccountPlaylists();
      setGooglePlaylists(list);
    } catch {
      // Ignore transient load failures
    } finally {
      setIsLoadingGoogleList(false);
    }
  }, [youtubeAuth.loggedIn]);

  useEffect(() => {
    fetchGooglePlaylists();
  }, [fetchGooglePlaylists]);

  const openGooglePlaylist = useCallback(async (gpl: GoogleYoutubePlaylist) => {
    setActiveGooglePl(gpl);
    setGooglePlTracks([]);
    setIsLoadingGoogleTracks(true);
    try {
      const tracks = await apiService.getGooglePlaylistTracks(gpl.browseId);
      setGooglePlTracks(tracks);
    } catch {
      setGooglePlTracks([]);
    } finally {
      setIsLoadingGoogleTracks(false);
    }
  }, []);

  // DETAIL VIEW 1: Google Account YouTube Playlist
  if (activeGooglePl) {
    return (
      <View style={styles.screen}>
        <View style={styles.detailHeader}>
          <Pressable
            onPress={() => {
              setActiveGooglePl(null);
              setGooglePlTracks([]);
            }}
            style={styles.backBtn}
          >
            <Ionicons name="arrow-back" size={20} color={glassTheme.text.primary} />
            <Text style={styles.backText}>Thư viện</Text>
          </Pressable>

          <View style={styles.ytSourceTag}>
            <Ionicons name="logo-youtube" size={14} color={glassTheme.accent.rose} />
            <Text style={styles.ytSourceTagText}>YouTube Account</Text>
          </View>
        </View>

        <GlassPanel
          highlightColor={deviceRole === 'remote' ? 'cyan' : 'emerald'}
          style={styles.heroCard}
        >
          <View style={styles.heroTextCol}>
            <Text numberOfLines={2} style={styles.heroTitle}>
              {activeGooglePl.title}
            </Text>
            <Text style={styles.heroSub}>
              {isLoadingGoogleTracks
                ? 'Đang tải toàn bộ bài hát từ YouTube...'
                : `${googlePlTracks.length} bài hát • ${activeGooglePl.subtitle}`}
            </Text>
          </View>
          {googlePlTracks.length > 0 && (
            <Pressable
              onPress={() => onPlayTrack(googlePlTracks[0], googlePlTracks)}
              style={[styles.playAllBtn, { backgroundColor: accentColor }]}
            >
              <Ionicons name="play" size={16} color={glassTheme.text.inverse} />
              <Text style={styles.playAllText}>Phát tất cả</Text>
            </Pressable>
          )}
        </GlassPanel>

        {isLoadingGoogleTracks ? (
          <View style={styles.loadingBox}>
            <ActivityIndicator size="large" color={accentColor} />
            <Text style={styles.loadingText}>
              Đang đồng bộ danh sách bài hát từ tài khoản YouTube...
            </Text>
          </View>
        ) : (
          <FlatList
            data={googlePlTracks}
            keyExtractor={(item) => item.id}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
            contentContainerStyle={styles.listContent}
            renderItem={({ item }) => (
              <TrackItem
                track={item}
                isActive={currentTrack?.id === item.id}
                isPlaying={isPlaying}
                isLiked={isLiked(item.id)}
                deviceRole={deviceRole}
                onPlay={() => onPlayTrack(item, googlePlTracks)}
                onToggleLike={() => onToggleLike(item)}
                onQueueAdd={() => onQueueAdd(item)}
              />
            )}
            ListEmptyComponent={
              <View style={styles.emptyBox}>
                <Text style={styles.emptyText}>
                  Không có bài hát khả dụng trong playlist này.
                </Text>
              </View>
            }
          />
        )}
      </View>
    );
  }

  // DETAIL VIEW 2: Local Playlist or Liked Songs
  const activeLocalPlaylist =
    selectedView !== 'overview' && selectedView !== 'liked'
      ? playlists.find((p) => p.id === selectedView) ?? null
      : null;

  if (selectedView === 'liked' || activeLocalPlaylist) {
    const viewTitle =
      selectedView === 'liked'
        ? 'Bài hát yêu thích'
        : activeLocalPlaylist?.title ?? 'Playlist';
    const viewTracks =
      selectedView === 'liked' ? likedTracks : activeLocalPlaylist?.tracks ?? [];

    return (
      <View style={styles.screen}>
        <View style={styles.detailHeader}>
          <Pressable
            onPress={() => setSelectedView('overview')}
            style={styles.backBtn}
          >
            <Ionicons name="arrow-back" size={20} color={glassTheme.text.primary} />
            <Text style={styles.backText}>Thư viện</Text>
          </Pressable>

          {activeLocalPlaylist && (
            <Pressable
              onPress={() => {
                onDeletePlaylist(activeLocalPlaylist.id);
                setSelectedView('overview');
              }}
              style={styles.deletePlBtn}
            >
              <Ionicons name="trash-outline" size={16} color={glassTheme.accent.rose} />
              <Text style={styles.deletePlText}>Xóa playlist</Text>
            </Pressable>
          )}
        </View>

        <GlassPanel
          highlightColor={deviceRole === 'remote' ? 'cyan' : 'emerald'}
          style={styles.heroCard}
        >
          <View style={styles.heroTextCol}>
            <Text style={styles.heroTitle}>{viewTitle}</Text>
            <Text style={styles.heroSub}>
              {viewTracks.length} bài hát • Lưu Local-First & đồng bộ phòng WebSocket
            </Text>
          </View>
          {viewTracks.length > 0 && (
            <Pressable
              onPress={() => onPlayTrack(viewTracks[0], viewTracks)}
              style={[styles.playAllBtn, { backgroundColor: accentColor }]}
            >
              <Ionicons name="play" size={16} color={glassTheme.text.inverse} />
              <Text style={styles.playAllText}>Phát tất cả</Text>
            </Pressable>
          )}
        </GlassPanel>

        <FlatList
          data={viewTracks}
          keyExtractor={(item) => item.id}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          contentContainerStyle={styles.listContent}
          renderItem={({ item }) => (
            <TrackItem
              track={item}
              isActive={currentTrack?.id === item.id}
              isPlaying={isPlaying}
              isLiked={isLiked(item.id)}
              deviceRole={deviceRole}
              onPlay={() => onPlayTrack(item, viewTracks)}
              onToggleLike={() => onToggleLike(item)}
              onQueueAdd={() => onQueueAdd(item)}
              onRemove={
                activeLocalPlaylist
                  ? () => onRemoveTrackFromPlaylist(activeLocalPlaylist.id, item.id)
                  : undefined
              }
            />
          )}
          ListEmptyComponent={
            <View style={styles.emptyBox}>
              <Text style={styles.emptyText}>Chưa có bài hát nào trong danh sách này.</Text>
            </View>
          }
        />
      </View>
    );
  }

  // OVERVIEW
  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={styles.scrollContent}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
    >
      <View style={styles.overviewHeader}>
        <View style={styles.overviewTitleCol}>
          <Text style={styles.heading}>Thư viện</Text>
          <Text style={styles.subheading}>
            Đồng bộ trực tiếp Playlist YouTube cá nhân & thư viện trên máy
          </Text>
        </View>
        {youtubeAuth.loggedIn && (
          <Pressable onPress={fetchGooglePlaylists} hitSlop={8} style={styles.refreshBtn}>
            <Ionicons name="refresh" size={18} color={glassTheme.text.primary} />
          </Pressable>
        )}
      </View>

      {libraryError && (
        <GlassPanel style={styles.errorBanner}>
          <Text style={styles.errorText}>{libraryError}</Text>
          <Pressable onPress={onClearError}>
            <Ionicons name="close" size={18} color={glassTheme.accent.rose} />
          </Pressable>
        </GlassPanel>
      )}

      {importSuccessMsg && (
        <GlassPanel highlightColor="emerald" style={styles.successBanner}>
          <Ionicons name="checkmark-circle" size={17} color={glassTheme.accent.emerald} />
          <Text style={styles.successText}>{importSuccessMsg}</Text>
        </GlassPanel>
      )}

      {/* Pinned App Liked Songs Card */}
      <Pressable onPress={() => setSelectedView('liked')}>
        <GlassPanel
          highlightColor={deviceRole === 'remote' ? 'cyan' : 'emerald'}
          style={styles.likedHero}
        >
          <View style={styles.likedIconBox}>
            <Ionicons name="heart" size={24} color={glassTheme.accent.rose} />
          </View>
          <View style={styles.likedInfo}>
            <Text style={styles.likedTitle}>Bài hát yêu thích (Trên App)</Text>
            <Text style={styles.likedCount}>{likedTracks.length} bài đã thả tim</Text>
          </View>
          {likedTracks.length > 0 && (
            <Pressable
              onPress={(e) => {
                e.stopPropagation();
                onPlayTrack(likedTracks[0], likedTracks);
              }}
              style={[styles.roundPlayBtn, { backgroundColor: accentColor }]}
            >
              <Ionicons name="play" size={18} color={glassTheme.text.inverse} />
            </Pressable>
          )}
        </GlassPanel>
      </Pressable>

      {/* SECTION 1: GOOGLE ACCOUNT YOUTUBE PLAYLISTS (PUBLIC, UNLISTED & PRIVATE!) */}
      <View style={styles.groupHeaderRow}>
        <View style={styles.groupTitleLeft}>
          <Ionicons name="logo-youtube" size={18} color={glassTheme.accent.rose} />
          <Text style={styles.listHeading}>
            Playlist YouTube của {youtubeAuth.account?.name ?? 'bạn'}
            {youtubeAuth.loggedIn ? ` (${googlePlaylists.length})` : ''}
          </Text>
        </View>
      </View>

      {!youtubeAuth.loggedIn ? (
        <Pressable onPress={() => setIsAccountModalOpen(true)}>
          <GlassPanel style={styles.connectCard}>
            <Ionicons name="logo-youtube" size={24} color={glassTheme.accent.rose} />
            <View style={styles.connectTextCol}>
              <Text style={styles.connectTitle}>
                Kết nối Google để lấy toàn bộ Playlist YouTube
              </Text>
              <Text style={styles.connectDesc}>
                Tự động hiển thị mọi Playlist Công khai, Không công khai và Riêng tư trên tài khoản của bạn
              </Text>
            </View>
            <Ionicons name="chevron-forward" size={18} color={glassTheme.text.secondary} />
          </GlassPanel>
        </Pressable>
      ) : isLoadingGoogleList && googlePlaylists.length === 0 ? (
        <GlassPanel style={styles.emptyCard}>
          <ActivityIndicator size="small" color={accentColor} />
          <Text style={[styles.emptyText, { marginTop: 8 }]}>
            Đang lấy danh sách Playlist từ tài khoản YouTube...
          </Text>
        </GlassPanel>
      ) : googlePlaylists.length === 0 ? (
        <GlassPanel style={styles.emptyCard}>
          <Text style={styles.emptyText}>
            Tài khoản YouTube này hiện chưa có Playlist nào.
          </Text>
        </GlassPanel>
      ) : (
        googlePlaylists.map((gpl) => (
          <Pressable key={gpl.browseId} onPress={() => openGooglePlaylist(gpl)}>
            <GlassPanel style={styles.playlistRow}>
              {gpl.thumbnailUrl ? (
                <Image source={{ uri: gpl.thumbnailUrl }} style={styles.googleThumb} />
              ) : (
                <View style={styles.playlistIcon}>
                  <Ionicons name="logo-youtube" size={19} color={glassTheme.accent.rose} />
                </View>
              )}
              <View style={styles.playlistMeta}>
                <Text numberOfLines={1} style={styles.playlistName}>
                  {gpl.title}
                </Text>
                <Text numberOfLines={1} style={styles.playlistSub}>
                  {gpl.trackCountText} • {gpl.subtitle}
                </Text>
              </View>
              <Ionicons
                name="chevron-forward"
                size={18}
                color={glassTheme.text.muted}
              />
            </GlassPanel>
          </Pressable>
        ))
      )}

      {/* SECTION 2: LOCAL & LINK-IMPORTED PLAYLISTS */}
      <Text style={[styles.listHeading, { marginTop: 14, marginBottom: 10 }]}>
        Playlist tạo trên ứng dụng ({playlists.length})
      </Text>

      <GlassPanel style={styles.sectionCard}>
        <View style={styles.sectionHeader}>
          <Ionicons name="add-circle-outline" size={18} color={accentColor} />
          <Text style={styles.sectionTitle}>Tạo playlist mới trên máy</Text>
        </View>
        <View style={styles.inputRow}>
          <TextInput
            value={newPlaylistTitle}
            onChangeText={setNewPlaylistTitle}
            onSubmitEditing={() => {
              if (onCreatePlaylist(newPlaylistTitle)) setNewPlaylistTitle('');
            }}
            placeholder="Tên playlist (VD: Nhạc chạy bộ, Chill đêm...)"
            placeholderTextColor={glassTheme.text.muted}
            style={styles.input}
          />
          <Pressable
            onPress={() => {
              if (onCreatePlaylist(newPlaylistTitle)) setNewPlaylistTitle('');
            }}
            style={[styles.actionBtn, { backgroundColor: accentColor }]}
          >
            <Text style={styles.actionBtnText}>Tạo</Text>
          </Pressable>
        </View>
      </GlassPanel>

      <GlassPanel style={styles.sectionCard}>
        <View style={styles.sectionHeader}>
          <Ionicons name="link-outline" size={18} color={glassTheme.text.secondary} />
          <Text style={styles.sectionTitle}>Import thêm bằng link YouTube bất kỳ</Text>
        </View>
        <View style={styles.inputRow}>
          <TextInput
            value={youtubeUrl}
            onChangeText={setYoutubeUrl}
            placeholder="Dán link youtube.com/playlist?list=..."
            placeholderTextColor={glassTheme.text.muted}
            style={styles.input}
          />
          <Pressable
            disabled={isImporting}
            onPress={async () => {
              setImportSuccessMsg(null);
              const res = await onImportYoutubePlaylist(youtubeUrl);
              if (res) {
                setYoutubeUrl('');
                setImportSuccessMsg(
                  `Đã import "${res.playlist.title}" (${res.playlist.tracks.length} bài)`
                );
              }
            }}
            style={[styles.actionBtn, { backgroundColor: accentColor }]}
          >
            {isImporting ? (
              <ActivityIndicator size="small" color={glassTheme.text.inverse} />
            ) : (
              <Text style={styles.actionBtnText}>Import</Text>
            )}
          </Pressable>
        </View>
      </GlassPanel>

      {playlists.map((pl) => (
        <Pressable key={pl.id} onPress={() => setSelectedView(pl.id)}>
          <GlassPanel style={styles.playlistRow}>
            <View style={styles.playlistIcon}>
              <Ionicons name="musical-notes" size={19} color={accentColor} />
            </View>
            <View style={styles.playlistMeta}>
              <Text numberOfLines={1} style={styles.playlistName}>
                {pl.title}
              </Text>
              <Text style={styles.playlistSub}>
                {pl.tracks.length} bài hát
                {pl.youtubePlaylistId ? ' • YouTube Link' : ''}
              </Text>
            </View>
            <Ionicons
              name="chevron-forward"
              size={18}
              color={glassTheme.text.muted}
            />
          </GlassPanel>
        </Pressable>
      ))}

      <YoutubeAccountModal
        visible={isAccountModalOpen}
        youtubeAuth={youtubeAuth}
        onClose={() => setIsAccountModalOpen(false)}
        onStartLogin={onStartYoutubeLogin}
        onRefreshStatus={onRefreshYoutubeAuth}
        onLogout={onLogoutYoutube}
      />
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    paddingHorizontal: 16,
    paddingTop: 8,
  },
  scrollContent: {
    paddingBottom: 24,
  },
  overviewHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
    gap: 10,
  },
  overviewTitleCol: {
    flex: 1,
  },
  heading: {
    color: glassTheme.text.primary,
    fontSize: 23,
    fontWeight: '800',
    letterSpacing: -0.4,
  },
  subheading: {
    color: glassTheme.text.secondary,
    fontSize: 12.5,
    marginTop: 2,
  },
  refreshBtn: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: glassTheme.glass.surface,
    borderWidth: 1,
    borderColor: glassTheme.glass.borderStrong,
    alignItems: 'center',
    justifyContent: 'center',
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 11,
    marginBottom: 10,
    backgroundColor: glassTheme.accent.roseSoft,
    borderColor: 'rgba(251, 113, 133, 0.35)',
  },
  errorText: {
    flex: 1,
    color: glassTheme.accent.rose,
    fontSize: 12.5,
    marginRight: 8,
  },
  successBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 11,
    marginBottom: 10,
  },
  successText: {
    flex: 1,
    color: glassTheme.accent.emerald,
    fontSize: 12.5,
    fontWeight: '600',
  },
  likedHero: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 14,
    marginBottom: 14,
  },
  likedIconBox: {
    width: 46,
    height: 46,
    borderRadius: 14,
    backgroundColor: glassTheme.accent.roseSoft,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 13,
  },
  likedInfo: {
    flex: 1,
  },
  likedTitle: {
    color: glassTheme.text.primary,
    fontSize: 15.5,
    fontWeight: '800',
  },
  likedCount: {
    color: glassTheme.text.secondary,
    fontSize: 12,
    marginTop: 2,
  },
  roundPlayBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  groupHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 10,
  },
  groupTitleLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  listHeading: {
    color: glassTheme.text.primary,
    fontSize: 15.5,
    fontWeight: '800',
  },
  connectCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 14,
    marginBottom: 12,
    borderColor: 'rgba(251, 113, 133, 0.30)',
  },
  connectTextCol: {
    flex: 1,
  },
  connectTitle: {
    color: glassTheme.text.primary,
    fontSize: 13.5,
    fontWeight: '800',
    marginBottom: 2,
  },
  connectDesc: {
    color: glassTheme.text.secondary,
    fontSize: 11.5,
    lineHeight: 16,
  },
  sectionCard: {
    padding: 13,
    marginBottom: 10,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    marginBottom: 9,
  },
  sectionTitle: {
    color: glassTheme.text.primary,
    fontSize: 13.5,
    fontWeight: '700',
  },
  inputRow: {
    flexDirection: 'row',
    gap: 8,
  },
  input: {
    flex: 1,
    color: glassTheme.text.primary,
    backgroundColor: 'rgba(255,255,255,0.05)',
    borderWidth: 1,
    borderColor: glassTheme.glass.border,
    borderRadius: 11,
    paddingHorizontal: 11,
    paddingVertical: 8,
    fontSize: 13,
  },
  actionBtn: {
    paddingHorizontal: 14,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: 68,
  },
  actionBtnText: {
    color: glassTheme.text.inverse,
    fontSize: 13,
    fontWeight: '800',
  },
  emptyCard: {
    padding: 20,
    alignItems: 'center',
    marginBottom: 10,
  },
  emptyBox: {
    paddingVertical: 40,
    alignItems: 'center',
  },
  emptyText: {
    color: glassTheme.text.muted,
    fontSize: 13,
    textAlign: 'center',
  },
  loadingBox: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  loadingText: {
    color: glassTheme.text.secondary,
    fontSize: 13,
    textAlign: 'center',
  },
  playlistRow: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 11,
    marginBottom: 8,
  },
  googleThumb: {
    width: 48,
    height: 48,
    borderRadius: 10,
    backgroundColor: '#111827',
    marginRight: 12,
  },
  playlistIcon: {
    width: 46,
    height: 46,
    borderRadius: 11,
    backgroundColor: 'rgba(255,255,255,0.06)',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
  },
  playlistMeta: {
    flex: 1,
    marginRight: 8,
  },
  playlistName: {
    color: glassTheme.text.primary,
    fontSize: 14.5,
    fontWeight: '700',
  },
  playlistSub: {
    color: glassTheme.text.secondary,
    fontSize: 12,
    marginTop: 2,
  },
  detailHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  backBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 42,
    paddingRight: 10,
  },
  backText: {
    color: glassTheme.text.primary,
    fontSize: 15,
    fontWeight: '700',
  },
  ytSourceTag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: glassTheme.accent.roseSoft,
  },
  ytSourceTagText: {
    color: glassTheme.accent.rose,
    fontSize: 11.5,
    fontWeight: '700',
  },
  deletePlBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    minHeight: 38,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 11,
    backgroundColor: glassTheme.accent.roseSoft,
  },
  deletePlText: {
    color: glassTheme.accent.rose,
    fontSize: 12,
    fontWeight: '700',
  },
  heroCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 15,
    marginBottom: 12,
  },
  heroTextCol: {
    flex: 1,
    marginRight: 10,
  },
  heroTitle: {
    color: glassTheme.text.primary,
    fontSize: 18,
    fontWeight: '800',
  },
  heroSub: {
    color: glassTheme.text.secondary,
    fontSize: 12,
    marginTop: 3,
  },
  playAllBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: glassTheme.radius.pill,
  },
  playAllText: {
    color: glassTheme.text.inverse,
    fontSize: 12.5,
    fontWeight: '800',
  },
  listContent: {
    paddingBottom: 20,
  },
});
