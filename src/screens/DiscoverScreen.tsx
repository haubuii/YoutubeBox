import React, { useState, useEffect, useCallback } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Image,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import {
  DeviceRole,
  Playlist,
  RecommendationSection,
  ServerHealthStatus,
  Track,
  YoutubeAuthStatus,
} from '../types/music.types';
import { apiService } from '../services/apiService';
import { glassTheme } from '../theme/glassTheme';
import { GlassPanel } from '../components/GlassPanel';
import { BrandLogo } from '../components/BrandLogo';
import { TrackItem } from '../components/TrackItem';
import { YoutubeAccountModal } from '../components/YoutubeAccountModal';

interface DiscoverScreenProps {
  currentTrack: Track | null;
  isPlaying: boolean;
  deviceRole: DeviceRole;
  activeSpeakerLabel: string;
  serverHealth: ServerHealthStatus | null;
  youtubeAuth: YoutubeAuthStatus;
  playlists: Playlist[];
  isLiked: (trackId: string) => boolean;
  onPlayTrack: (track: Track, queue?: Track[]) => void;
  onQueueAdd: (track: Track) => void;
  onToggleLike: (track: Track) => void;
  onAddTrackToPlaylist: (playlistId: string, track: Track) => void;
  onCreatePlaylist: (title: string) => Playlist | null;
  onOpenRemoteHub: () => void;
  onStartYoutubeLogin: () => Promise<YoutubeAuthStatus>;
  onRefreshYoutubeAuth: () => Promise<YoutubeAuthStatus>;
  onLogoutYoutube: () => Promise<void>;
}

const QUICK_VIBES = [
  'Nhạc Việt Chill',
  'Lofi Chill Beats',
  'V-Pop Acoustic',
  'Indie Việt',
  'Piano Focus',
  'Synthwave Night',
];

export const DiscoverScreen: React.FC<DiscoverScreenProps> = ({
  currentTrack,
  isPlaying,
  deviceRole,
  activeSpeakerLabel,
  serverHealth,
  youtubeAuth,
  playlists,
  isLiked,
  onPlayTrack,
  onQueueAdd,
  onToggleLike,
  onAddTrackToPlaylist,
  onCreatePlaylist,
  onOpenRemoteHub,
  onStartYoutubeLogin,
  onRefreshYoutubeAuth,
  onLogoutYoutube,
}) => {
  const { width } = useWindowDimensions();
  const isMobile = width < 820;
  const [viewMode, setViewMode] = useState<'for_you' | 'search'>('for_you');
  const [query, setQuery] = useState<string>('');
  const [searchResults, setSearchResults] = useState<Track[]>([]);
  const [isSearching, setIsSearching] = useState<boolean>(false);

  const [recSections, setRecSections] = useState<RecommendationSection[]>([]);
  const [isPersonalized, setIsPersonalized] = useState<boolean>(false);
  const [isLoadingRecs, setIsLoadingRecs] = useState<boolean>(false);

  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [telemetry, setTelemetry] = useState<string | null>(null);
  const [pickerTrack, setPickerTrack] = useState<Track | null>(null);
  const [quickPlaylistName, setQuickPlaylistName] = useState<string>('');
  const [isAccountModalOpen, setIsAccountModalOpen] = useState<boolean>(false);

  const accentColor =
    deviceRole === 'remote' ? glassTheme.accent.cyan : glassTheme.accent.emerald;

  const loadRecommendations = useCallback(async (seedId?: string | null) => {
    setIsLoadingRecs(true);
    setErrorMsg(null);
    try {
      const feed = await apiService.getRecommendations(seedId);
      setRecSections(feed.sections);
      setIsPersonalized(feed.personalized);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? `Chưa tải được đề xuất (${err.message}). Hãy khởi động lại "npm start" để nhận API mới.`
          : 'Không thể tải danh sách đề xuất.'
      );
    } finally {
      setIsLoadingRecs(false);
    }
  }, []);

  // Load & auto-refresh personalized feed when login status changes
  useEffect(() => {
    loadRecommendations(currentTrack?.id ?? null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [youtubeAuth.loggedIn, loadRecommendations]);

  const runSearch = useCallback(async (searchText: string) => {
    const clean = searchText.trim();
    if (!clean) {
      setViewMode('for_you');
      return;
    }

    setViewMode('search');
    setIsSearching(true);
    setErrorMsg(null);
    try {
      const res = await apiService.searchTracks(clean, 20);
      setSearchResults(res.tracks);
      setTelemetry(
        `${res.elapsedMs}ms • ${res.source}${res.cached ? ' (RAM cache)' : ''}`
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? `Chưa kết nối được API Server (${err.message}).`
          : 'Lỗi tìm kiếm nhạc.'
      );
    } finally {
      setIsSearching(false);
    }
  }, []);

  return (
    <View style={styles.screen}>
      {/* Top Bar: Heading + Google Account Pill + Active Speaker Pill */}
      <View style={styles.topRow}>
        <View style={styles.brandTitleRow}>
          {isMobile && <BrandLogo size={34} />}
          <Text style={styles.heading}>Khám phá</Text>
        </View>

        <View style={styles.topActions}>
          {/* Google / YouTube Account Connection Pill */}
          <Pressable
            onPress={() => setIsAccountModalOpen(true)}
            style={[
              styles.googleBtn,
              youtubeAuth.loggedIn && styles.googleBtnConnected,
            ]}
          >
            {youtubeAuth.loggedIn && youtubeAuth.account?.photoUrl ? (
              <Image
                source={{ uri: youtubeAuth.account.photoUrl }}
                style={styles.miniAvatar}
              />
            ) : (
              <Ionicons
                name="logo-youtube"
                size={15}
                color={
                  youtubeAuth.loggedIn
                    ? glassTheme.accent.emerald
                    : glassTheme.accent.rose
                }
              />
            )}
            <Text
              numberOfLines={1}
              style={[
                styles.googleBtnText,
                youtubeAuth.loggedIn && { color: glassTheme.accent.emerald },
              ]}
            >
              {youtubeAuth.loggedIn
                ? youtubeAuth.account?.name ?? 'Đã kết nối'
                : 'Kết nối Google'}
            </Text>
          </Pressable>

          {/* Spotify Connect Speaker Pill */}
          <Pressable
            onPress={onOpenRemoteHub}
            style={[
              styles.modeBadge,
              {
                borderColor:
                  deviceRole === 'remote'
                    ? glassTheme.accent.cyanBorder
                    : glassTheme.accent.emeraldBorder,
                backgroundColor:
                  deviceRole === 'remote'
                    ? glassTheme.accent.cyanSoft
                    : glassTheme.accent.emeraldSoft,
              },
            ]}
          >
            <Ionicons
              name={deviceRole === 'remote' ? 'tv' : 'volume-high'}
              size={14}
              color={accentColor}
            />
            <Text
              numberOfLines={1}
              style={[styles.modeBadgeText, { color: accentColor }]}
            >
              {activeSpeakerLabel}
            </Text>
          </Pressable>
        </View>
      </View>

      {/* Search Box */}
      <GlassPanel style={styles.searchBar}>
        <Ionicons name="search" size={19} color={glassTheme.text.secondary} />
        <TextInput
          value={query}
          onChangeText={(txt) => {
            setQuery(txt);
            if (!txt.trim()) setViewMode('for_you');
          }}
          onSubmitEditing={() => runSearch(query)}
          placeholder="Tìm bài hát, nghệ sĩ, playlist chill..."
          placeholderTextColor={glassTheme.text.muted}
          returnKeyType="search"
          style={styles.searchInput}
        />
        {query.length > 0 && (
          <Pressable
            onPress={() => {
              setQuery('');
              setViewMode('for_you');
            }}
            hitSlop={8}
          >
            <Ionicons name="close-circle" size={18} color={glassTheme.text.muted} />
          </Pressable>
        )}
        <Pressable
          onPress={() => runSearch(query || 'Nhạc Việt Chill')}
          style={[styles.searchGoBtn, { backgroundColor: accentColor }]}
        >
          <Text style={styles.searchGoText}>Tìm</Text>
        </Pressable>
      </GlassPanel>

      {/* For You Chip + Quick Vibe Chips */}
      <View style={styles.chipsWrap}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.chipsScroll}
        >
          <Pressable
            onPress={() => {
              setViewMode('for_you');
              loadRecommendations(currentTrack?.id ?? null);
            }}
            style={[
              styles.vibeChip,
              viewMode === 'for_you' && {
                backgroundColor:
                  deviceRole === 'remote'
                    ? glassTheme.accent.cyanSoft
                    : glassTheme.accent.emeraldSoft,
                borderColor: accentColor,
              },
            ]}
          >
            <View style={styles.forYouChipInner}>
              <Ionicons
                name="sparkles"
                size={12}
                color={
                  viewMode === 'for_you' ? accentColor : glassTheme.text.secondary
                }
              />
              <Text
                style={[
                  styles.vibeChipText,
                  viewMode === 'for_you' && { color: accentColor, fontWeight: '800' },
                ]}
              >
                {isPersonalized ? 'Đề xuất của bạn' : 'Đề xuất cho bạn'}
              </Text>
            </View>
          </Pressable>

          {QUICK_VIBES.map((vibe) => {
            const selected = viewMode === 'search' && query === vibe;
            return (
              <Pressable
                key={vibe}
                onPress={() => {
                  setQuery(vibe);
                  runSearch(vibe);
                }}
                style={[
                  styles.vibeChip,
                  selected && {
                    borderColor: accentColor,
                    backgroundColor: 'rgba(255,255,255,0.09)',
                  },
                ]}
              >
                <Text
                  style={[
                    styles.vibeChipText,
                    selected && { color: accentColor, fontWeight: '700' },
                  ]}
                >
                  {vibe}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>

        {viewMode === 'search' && telemetry && (
          <View style={styles.telemetryRow}>
            <Ionicons name="flash" size={12} color={accentColor} />
            <Text style={styles.telemetryText}>{telemetry}</Text>
          </View>
        )}
      </View>

      {serverHealth && !serverHealth.online && (
        <GlassPanel style={styles.offlineBanner}>
          <Ionicons name="warning-outline" size={18} color={glassTheme.accent.amber} />
          <Text style={styles.offlineText}>
            Server chưa phản hồi tại {serverHealth.baseUrl}. Hãy khởi chạy `npm start`.
          </Text>
        </GlassPanel>
      )}

      {errorMsg && (
        <GlassPanel style={styles.errorBanner}>
          <Ionicons name="alert-circle" size={18} color={glassTheme.accent.rose} />
          <Text style={styles.errorText}>{errorMsg}</Text>
        </GlassPanel>
      )}

      {/* VIEW 1: PERSONALIZED RECOMMENDATIONS FEED */}
      {viewMode === 'for_you' ? (
        isLoadingRecs ? (
          <View style={styles.centerBox}>
            <ActivityIndicator size="large" color={accentColor} />
            <Text style={styles.loadingText}>
              {youtubeAuth.loggedIn
                ? 'Đang lấy đề xuất riêng từ tài khoản YouTube của bạn...'
                : 'Đang tổng hợp danh sách đề xuất từ YouTube...'}
            </Text>
          </View>
        ) : (
          <ScrollView
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={styles.listContent}
          >
            {!youtubeAuth.loggedIn && (
              <Pressable onPress={() => setIsAccountModalOpen(true)}>
                <GlassPanel style={styles.connectPromoCard}>
                  <View style={styles.promoIconWrap}>
                    <Ionicons
                      name="logo-youtube"
                      size={22}
                      color={glassTheme.accent.rose}
                    />
                  </View>
                  <View style={styles.promoTextCol}>
                    <Text style={styles.promoTitle}>
                      Cá nhân hóa theo gu YouTube của bạn
                    </Text>
                    <Text style={styles.promoDesc}>
                      Liên kết nhanh qua mã google.com/device để đồng bộ đề xuất & tự phát bài chuẩn lịch sử nghe của bạn
                    </Text>
                  </View>
                  <Ionicons
                    name="chevron-forward"
                    size={18}
                    color={glassTheme.text.secondary}
                  />
                </GlassPanel>
              </Pressable>
            )}

            {recSections.map((sec) => (
              <View key={sec.id} style={styles.recSection}>
                <View style={styles.recHeader}>
                  <Text numberOfLines={1} style={styles.recTitle}>
                    {sec.title}
                  </Text>
                  {sec.tracks.length > 1 && (
                    <Pressable
                      onPress={() => onPlayTrack(sec.tracks[0], sec.tracks)}
                      style={styles.playSectionBtn}
                    >
                      <Ionicons name="play" size={12} color={accentColor} />
                      <Text style={[styles.playSectionText, { color: accentColor }]}>
                        Phát kệ này
                      </Text>
                    </Pressable>
                  )}
                </View>

                {sec.tracks.map((item) => (
                  <TrackItem
                    key={`${sec.id}_${item.id}`}
                    track={item}
                    isActive={currentTrack?.id === item.id}
                    isPlaying={isPlaying}
                    isLiked={isLiked(item.id)}
                    deviceRole={deviceRole}
                    onPlay={() =>
                      // Passing undefined / single item triggers Infinite Autoplay Radio queue expansion automatically!
                      onPlayTrack(item)
                    }
                    onToggleLike={() => onToggleLike(item)}
                    onQueueAdd={() => onQueueAdd(item)}
                    onAddToPlaylist={() => setPickerTrack(item)}
                  />
                ))}
              </View>
            ))}
          </ScrollView>
        )
      ) : isSearching ? (
        <View style={styles.centerBox}>
          <ActivityIndicator size="large" color={accentColor} />
          <Text style={styles.loadingText}>Đang truy vấn InnerTube siêu tốc...</Text>
        </View>
      ) : (
        /* VIEW 2: SEARCH RESULTS */
        <FlatList
          data={searchResults}
          keyExtractor={(item) => item.id}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.listContent}
          showsVerticalScrollIndicator={false}
          renderItem={({ item }) => (
            <TrackItem
              track={item}
              isActive={currentTrack?.id === item.id}
              isPlaying={isPlaying}
              isLiked={isLiked(item.id)}
              deviceRole={deviceRole}
              onPlay={() => onPlayTrack(item)}
              onToggleLike={() => onToggleLike(item)}
              onQueueAdd={() => onQueueAdd(item)}
              onAddToPlaylist={() => setPickerTrack(item)}
            />
          )}
          ListEmptyComponent={
            <View style={styles.centerBox}>
              <Ionicons
                name="musical-notes-outline"
                size={42}
                color={glassTheme.text.muted}
              />
              <Text style={styles.emptyText}>
                Không tìm thấy kết quả phù hợp
              </Text>
            </View>
          }
        />
      )}

      {/* Google / YouTube Device Code Account Modal */}
      <YoutubeAccountModal
        visible={isAccountModalOpen}
        youtubeAuth={youtubeAuth}
        onClose={() => setIsAccountModalOpen(false)}
        onStartLogin={onStartYoutubeLogin}
        onRefreshStatus={onRefreshYoutubeAuth}
        onLogout={onLogoutYoutube}
      />

      {/* Add-to-Playlist Glass Modal */}
      <Modal
        visible={pickerTrack !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setPickerTrack(null)}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          style={styles.modalBackdrop}
        >
          <GlassPanel elevated style={styles.modalCard}>
            <Text style={styles.modalTitle}>Thêm vào Playlist</Text>
            {pickerTrack && (
              <Text numberOfLines={1} style={styles.modalSubtitle}>
                {pickerTrack.title}
              </Text>
            )}

            <View style={styles.quickCreateRow}>
              <TextInput
                value={quickPlaylistName}
                onChangeText={setQuickPlaylistName}
                placeholder="Tạo nhanh playlist mới..."
                placeholderTextColor={glassTheme.text.muted}
                style={styles.quickCreateInput}
              />
              <Pressable
                onPress={() => {
                  if (!pickerTrack) return;
                  const created = onCreatePlaylist(quickPlaylistName);
                  if (created) {
                    onAddTrackToPlaylist(created.id, pickerTrack);
                    setQuickPlaylistName('');
                    setPickerTrack(null);
                  }
                }}
                style={[styles.quickCreateBtn, { backgroundColor: accentColor }]}
              >
                <Text style={styles.quickCreateBtnText}>Tạo & Lưu</Text>
              </Pressable>
            </View>

            <ScrollView style={styles.playlistList}>
              {playlists.map((pl) => (
                <Pressable
                  key={pl.id}
                  onPress={() => {
                    if (pickerTrack) {
                      onAddTrackToPlaylist(pl.id, pickerTrack);
                    }
                    setPickerTrack(null);
                  }}
                  style={styles.playlistOption}
                >
                  <Ionicons name="musical-note" size={16} color={accentColor} />
                  <Text numberOfLines={1} style={styles.playlistOptionTitle}>
                    {pl.title}
                  </Text>
                  <Text style={styles.playlistOptionCount}>
                    {pl.tracks.length} bài
                  </Text>
                </Pressable>
              ))}
            </ScrollView>

            <Pressable
              onPress={() => setPickerTrack(null)}
              style={styles.modalCloseBtn}
            >
              <Text style={styles.modalCloseText}>Đóng</Text>
            </Pressable>
          </GlassPanel>
        </KeyboardAvoidingView>
      </Modal>
    </View>
  );
};

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    paddingHorizontal: 16,
    paddingTop: 8,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
    gap: 8,
  },
  brandTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  heading: {
    color: glassTheme.text.primary,
    fontSize: 23,
    fontWeight: '800',
    letterSpacing: -0.4,
  },
  topActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 1,
  },
  googleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    minHeight: 38,
    maxWidth: 145,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: glassTheme.radius.pill,
    backgroundColor: glassTheme.glass.surface,
    borderWidth: 1,
    borderColor: glassTheme.glass.borderStrong,
  },
  googleBtnConnected: {
    backgroundColor: glassTheme.accent.emeraldSoft,
    borderColor: glassTheme.accent.emeraldBorder,
  },
  miniAvatar: {
    width: 18,
    height: 18,
    borderRadius: 9,
  },
  googleBtnText: {
    color: glassTheme.text.primary,
    fontSize: 11.5,
    fontWeight: '700',
    flexShrink: 1,
  },
  modeBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    minHeight: 38,
    maxWidth: 130,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: glassTheme.radius.pill,
    borderWidth: 1,
  },
  modeBadgeText: {
    fontSize: 11,
    fontWeight: '800',
    flexShrink: 1,
  },
  searchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 13,
    paddingRight: 6,
    paddingVertical: 6,
    gap: 10,
    borderRadius: 15,
  },
  searchInput: {
    flex: 1,
    color: glassTheme.text.primary,
    fontSize: 14.5,
    paddingVertical: 6,
  },
  searchGoBtn: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 11,
  },
  searchGoText: {
    color: glassTheme.text.inverse,
    fontSize: 13,
    fontWeight: '800',
  },
  chipsWrap: {
    marginTop: 10,
    marginBottom: 8,
  },
  chipsScroll: {
    gap: 8,
    paddingVertical: 2,
  },
  vibeChip: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: glassTheme.radius.pill,
    backgroundColor: glassTheme.glass.surface,
    borderWidth: 1,
    borderColor: glassTheme.glass.border,
  },
  forYouChipInner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  vibeChipText: {
    color: glassTheme.text.secondary,
    fontSize: 12,
    fontWeight: '600',
  },
  telemetryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 6,
  },
  telemetryText: {
    color: glassTheme.text.muted,
    fontSize: 11,
    fontWeight: '600',
  },
  connectPromoCard: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 13,
    marginBottom: 16,
    borderColor: 'rgba(251, 113, 133, 0.30)',
  },
  promoIconWrap: {
    width: 42,
    height: 42,
    borderRadius: 12,
    backgroundColor: glassTheme.accent.roseSoft,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
  },
  promoTextCol: {
    flex: 1,
    marginRight: 8,
  },
  promoTitle: {
    color: glassTheme.text.primary,
    fontSize: 13.5,
    fontWeight: '800',
    marginBottom: 2,
  },
  promoDesc: {
    color: glassTheme.text.secondary,
    fontSize: 11.5,
    lineHeight: 16,
  },
  recSection: {
    marginBottom: 18,
  },
  recHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 10,
    gap: 8,
  },
  recTitle: {
    flex: 1,
    color: glassTheme.text.primary,
    fontSize: 16.5,
    fontWeight: '800',
  },
  playSectionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.06)',
  },
  playSectionText: {
    fontSize: 11.5,
    fontWeight: '700',
  },
  offlineBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 10,
    marginBottom: 8,
    borderColor: 'rgba(251, 191, 36, 0.35)',
  },
  offlineText: {
    flex: 1,
    color: glassTheme.accent.amber,
    fontSize: 12,
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 10,
    marginBottom: 8,
    backgroundColor: glassTheme.accent.roseSoft,
    borderColor: 'rgba(251, 113, 133, 0.35)',
  },
  errorText: {
    flex: 1,
    color: glassTheme.accent.rose,
    fontSize: 12.5,
  },
  centerBox: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 48,
    gap: 10,
  },
  loadingText: {
    color: glassTheme.text.secondary,
    fontSize: 13,
    textAlign: 'center',
    paddingHorizontal: 20,
  },
  emptyText: {
    color: glassTheme.text.muted,
    fontSize: 13.5,
  },
  listContent: {
    paddingBottom: 20,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: glassTheme.bg.modalOverlay,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
  },
  modalCard: {
    width: '100%',
    maxWidth: 400,
    padding: 18,
    borderRadius: 20,
  },
  modalTitle: {
    color: glassTheme.text.primary,
    fontSize: 17,
    fontWeight: '800',
  },
  modalSubtitle: {
    color: glassTheme.text.secondary,
    fontSize: 12.5,
    marginTop: 2,
    marginBottom: 14,
  },
  quickCreateRow: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 12,
  },
  quickCreateInput: {
    flex: 1,
    color: glassTheme.text.primary,
    backgroundColor: 'rgba(255,255,255,0.06)',
    borderRadius: 10,
    paddingHorizontal: 11,
    paddingVertical: 8,
    fontSize: 13,
    borderWidth: 1,
    borderColor: glassTheme.glass.border,
  },
  quickCreateBtn: {
    paddingHorizontal: 12,
    justifyContent: 'center',
    borderRadius: 10,
  },
  quickCreateBtnText: {
    color: glassTheme.text.inverse,
    fontSize: 12.5,
    fontWeight: '800',
  },
  playlistList: {
    maxHeight: 220,
  },
  playlistOption: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 10,
    paddingHorizontal: 10,
    borderRadius: 10,
    backgroundColor: 'rgba(255,255,255,0.04)',
    marginBottom: 6,
  },
  playlistOptionTitle: {
    flex: 1,
    color: glassTheme.text.primary,
    fontSize: 13.5,
    fontWeight: '600',
  },
  playlistOptionCount: {
    color: glassTheme.text.muted,
    fontSize: 12,
  },
  modalCloseBtn: {
    marginTop: 10,
    paddingVertical: 10,
    alignItems: 'center',
  },
  modalCloseText: {
    color: glassTheme.text.secondary,
    fontSize: 13.5,
    fontWeight: '700',
  },
});
