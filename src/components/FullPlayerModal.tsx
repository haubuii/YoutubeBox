import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  ActivityIndicator,
  FlatList,
  GestureResponderEvent,
  Image,
  LayoutChangeEvent,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import Ionicons from '@expo/vector-icons/Ionicons';
import { EdgeInsets } from 'react-native-safe-area-context';
import {
  ConnectedDevice,
  DeviceRole,
  QueueMode,
  RepeatMode,
  Track,
} from '../types/music.types';
import {
  formatDuration,
  formatMillis,
  glassTheme,
} from '../theme/glassTheme';
import { ConnectDeviceList } from './ConnectDeviceList';

export type PlayerSubView = 'player' | 'queue' | 'devices';
type SidePanelTab = 'queue' | 'devices';

interface ScrubBarProps {
  ratio: number;
  accentColor: string;
  trackHeight?: number;
  thumbSize?: number;
  liveChange?: boolean;
  onChangeRatio: (nextRatio: number) => void;
  onPreviewRatio?: (previewRatio: number | null) => void;
}

const ScrubBar: React.FC<ScrubBarProps> = ({
  ratio,
  accentColor,
  trackHeight = 4,
  thumbSize = 12,
  liveChange = false,
  onChangeRatio,
  onPreviewRatio,
}) => {
  const barRef = useRef<React.ComponentRef<typeof View> | null>(null);
  const widthRef = useRef<number>(1);
  const [dragRatio, setDragRatio] = useState<number | null>(null);

  const safeRatio = Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : 0;
  const activeRatio = dragRatio !== null ? dragRatio : safeRatio;
  const effectiveThumb = dragRatio !== null ? thumbSize + 3 : thumbSize;

  const extractRatio = useCallback((e: GestureResponderEvent): number | null => {
    if (Platform.OS === 'web') {
      const domNode = barRef.current as unknown as {
        getBoundingClientRect?: () => { left: number; width: number };
      } | null;
      const nativeEv = e.nativeEvent as unknown as {
        clientX?: number;
        pageX?: number;
        offsetX?: number;
        touches?: Array<{ clientX?: number }>;
        changedTouches?: Array<{ clientX?: number }>;
      };
      const clientX =
        nativeEv.clientX ??
        nativeEv.touches?.[0]?.clientX ??
        nativeEv.changedTouches?.[0]?.clientX ??
        nativeEv.pageX;

      if (
        domNode &&
        typeof domNode.getBoundingClientRect === 'function' &&
        typeof clientX === 'number' &&
        Number.isFinite(clientX)
      ) {
        const rect = domNode.getBoundingClientRect();
        if (rect.width > 0) {
          return Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
        }
      }

      if (
        typeof nativeEv.offsetX === 'number' &&
        Number.isFinite(nativeEv.offsetX) &&
        widthRef.current > 0
      ) {
        return Math.min(1, Math.max(0, nativeEv.offsetX / widthRef.current));
      }
      return null;
    }

    const locX = e.nativeEvent.locationX;
    if (typeof locX === 'number' && Number.isFinite(locX) && widthRef.current > 0) {
      return Math.min(1, Math.max(0, locX / widthRef.current));
    }
    return null;
  }, []);

  return (
    <View
      ref={barRef}
      onLayout={(ev: LayoutChangeEvent) => {
        widthRef.current = Math.max(1, ev.nativeEvent.layout.width);
      }}
      onStartShouldSetResponder={() => true}
      onMoveShouldSetResponder={() => true}
      onResponderGrant={(e) => {
        const r = extractRatio(e);
        if (r === null) return;
        setDragRatio(r);
        onPreviewRatio?.(r);
        if (liveChange) onChangeRatio(r);
      }}
      onResponderMove={(e) => {
        const r = extractRatio(e);
        if (r === null) return;
        setDragRatio(r);
        onPreviewRatio?.(r);
        if (liveChange) onChangeRatio(r);
      }}
      onResponderRelease={(e) => {
        const r = extractRatio(e) ?? dragRatio;
        setDragRatio(null);
        onPreviewRatio?.(null);
        if (r !== null && Number.isFinite(r)) {
          onChangeRatio(r);
        }
      }}
      onResponderTerminate={() => {
        setDragRatio(null);
        onPreviewRatio?.(null);
      }}
      style={styles.scrubHitArea}
    >
      <View
        pointerEvents="none"
        style={[styles.scrubTrack, { height: trackHeight }]}
      >
        <View
          style={[
            styles.scrubFill,
            {
              width: `${activeRatio * 100}%`,
              backgroundColor: accentColor,
            },
          ]}
        />
      </View>
      <View
        pointerEvents="none"
        style={[
          styles.scrubThumb,
          {
            width: effectiveThumb,
            height: effectiveThumb,
            borderRadius: effectiveThumb / 2,
            marginLeft: -(effectiveThumb / 2),
            left: `${activeRatio * 100}%`,
            backgroundColor: '#FFFFFF',
          },
        ]}
      />
    </View>
  );
};

interface FullPlayerModalProps {
  visible: boolean;
  initialSubView: PlayerSubView;
  track: Track | null;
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
  isLiked: boolean;
  deviceRole: DeviceRole;
  selfDeviceId: string;
  activeSpeakerLabel: string;
  connectedDevices: ConnectedDevice[];
  roomCode: string;
  wsRttMs: number | null;
  safeInsets: EdgeInsets;
  onClose: () => void;
  onTogglePlayPause: () => void;
  onNext: () => void;
  onPrevious: () => void;
  onSeek: (targetMs: number) => void;
  onSetVolume: (nextVol: number) => void;
  onToggleShuffle: () => void;
  onCycleRepeat: () => void;
  onToggleAutoplay: () => void;
  onToggleLike: () => void;
  onSelectOutputDevice: (targetDeviceId: string) => void;
  onRemoveDevice: (targetDeviceId: string, deviceName: string) => void;
  onPlayQueueTrack: (track: Track) => void;
  onRemoveFromQueue: (trackId: string) => void;
  onOpenRemoteHub: () => void;
}

function isLetterboxedYoutubeThumb(url: string): boolean {
  return /\/(hqdefault|sddefault|0)\.jpg/i.test(url);
}

export const FullPlayerModal: React.FC<FullPlayerModalProps> = ({
  visible,
  initialSubView,
  track,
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
  isLiked,
  deviceRole,
  selfDeviceId,
  activeSpeakerLabel,
  connectedDevices,
  roomCode,
  wsRttMs,
  safeInsets,
  onClose,
  onTogglePlayPause,
  onNext,
  onPrevious,
  onSeek,
  onSetVolume,
  onToggleShuffle,
  onCycleRepeat,
  onToggleAutoplay,
  onToggleLike,
  onSelectOutputDevice,
  onRemoveDevice,
  onPlayQueueTrack,
  onRemoveFromQueue,
  onOpenRemoteHub,
}) => {
  const { width: winWidth, height: winHeight } = useWindowDimensions();
  const [subView, setSubView] = useState<PlayerSubView>(initialSubView);
  const [sideTab, setSideTab] = useState<SidePanelTab>('queue');
  const [seekPreviewRatio, setSeekPreviewRatio] = useState<number | null>(null);
  const lastNonZeroVolRef = useRef<number>(0.8);

  // Split 2-column layout activates on wide screens (Desktop Web, Tablet, or Phone rotated to Landscape)
  const isSplitLayout = winWidth >= 740;
  const isLandscape = winWidth > winHeight;
  const isCompactHeight = isSplitLayout && winHeight < 540;

  useEffect(() => {
    if (visible) {
      setSubView(initialSubView);
      setSideTab(initialSubView === 'devices' ? 'devices' : 'queue');
    }
  }, [visible, initialSubView]);

  if (!track) return null;

  const safeVolume = Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : 1;
  if (safeVolume > 0.02) {
    lastNonZeroVolRef.current = safeVolume;
  }

  const accentColor =
    deviceRole === 'remote' ? glassTheme.accent.cyan : glassTheme.accent.emerald;
  const accentSoftBg =
    deviceRole === 'remote'
      ? glassTheme.accent.cyanSoft
      : glassTheme.accent.emeraldSoft;

  const progressRatio =
    durationMs > 0 && Number.isFinite(positionMs)
      ? Math.min(1, Math.max(0, positionMs / durationMs))
      : 0;
  const displayedPositionMs =
    seekPreviewRatio !== null && durationMs > 0
      ? Math.round(seekPreviewRatio * durationMs)
      : positionMs;

  // Respect Dynamic Island in both portrait (top inset) and landscape (left/right insets)
  const topSafePadding = isCompactHeight
    ? Math.max(safeInsets.top, 10) + 2
    : Math.max(safeInsets.top, Platform.OS === 'ios' && !isLandscape ? 58 : 18) + 6;
  const bottomSafePadding = isCompactHeight
    ? Math.max(safeInsets.bottom, 10) + 4
    : Math.max(safeInsets.bottom, Platform.OS === 'ios' && !isLandscape ? 30 : 16) + 8;
  const horizontalLeftPadding = Math.max(
    safeInsets.left + 14,
    isSplitLayout ? (isCompactHeight ? 22 : 32) : 24
  );
  const horizontalRightPadding = Math.max(
    safeInsets.right + 14,
    isSplitLayout ? (isCompactHeight ? 22 : 32) : 24
  );

  // Artwork sizing per layout mode
  const containerMaxWidth = isSplitLayout ? 1180 : 500;
  const effectiveTotalWidth = Math.min(winWidth, containerMaxWidth);
  const leftPaneWidth = isSplitLayout
    ? (effectiveTotalWidth - horizontalLeftPadding - horizontalRightPadding - 28) * 0.52
    : effectiveTotalWidth - horizontalLeftPadding - horizontalRightPadding;

  const availableArtworkBudget = isSplitLayout
    ? winHeight - topSafePadding - bottomSafePadding - 295
    : winHeight - topSafePadding - bottomSafePadding - 320;

  const artworkSize = isCompactHeight
    ? Math.max(88, Math.min(126, winHeight - topSafePadding - bottomSafePadding - 210))
    : Math.max(
        185,
        Math.min(
          leftPaneWidth - (isSplitLayout ? 24 : 8),
          availableArtworkBudget,
          isSplitLayout ? 350 : 320
        )
      );

  const displayQueue: Track[] = queue.some((t) => t.id === track.id)
    ? queue
    : [track, ...queue];

  const cropLetterbox = isLetterboxedYoutubeThumb(track.thumbnailUrl);

  const renderAutoplayChip = () => (
    <Pressable
      onPress={onToggleAutoplay}
      hitSlop={10}
      style={[
        styles.autoplayChip,
        isAutoplay && {
          borderColor: accentColor,
          backgroundColor: accentSoftBg,
        },
      ]}
    >
      {isRefreshingQueue ? (
        <ActivityIndicator size="small" color={accentColor} />
      ) : (
        <Ionicons
          name="infinite"
          size={15}
          color={isAutoplay ? accentColor : glassTheme.text.muted}
        />
      )}
      <Text
        style={[
          styles.autoplayChipText,
          { color: isAutoplay ? accentColor : glassTheme.text.muted },
        ]}
      >
        Tự động
      </Text>
    </Pressable>
  );

  const renderQueueList = () => (
    <FlatList
      data={displayQueue}
      keyExtractor={(item, idx) => `${item.id}_${idx}`}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
      contentContainerStyle={styles.queueListContent}
      renderItem={({ item }) => {
        const active = item.id === track.id;
        const cropThumb = isLetterboxedYoutubeThumb(item.thumbnailUrl);
        return (
          <Pressable
            onPress={() => onPlayQueueTrack(item)}
            style={({ pressed }) => [
              styles.queueRow,
              active && { backgroundColor: accentSoftBg },
              pressed && { opacity: 0.78 },
            ]}
          >
            <View style={styles.queueThumbWrap}>
              <Image
                source={{ uri: item.thumbnailUrl }}
                resizeMode="cover"
                style={[
                  styles.queueThumb,
                  cropThumb && styles.artworkCropLetterbox,
                ]}
              />
            </View>
            <View style={styles.queueInfo}>
              <Text
                numberOfLines={1}
                style={[styles.queueTitle, active && { color: accentColor }]}
              >
                {item.title}
              </Text>
              <Text numberOfLines={1} style={styles.queueArtist}>
                {item.artist}
                {item.durationSeconds > 0
                  ? ` • ${formatDuration(item.durationSeconds)}`
                  : ''}
                {item.addedBy && connectedDevices.length > 1
                  ? ` • ${item.addedBy}`
                  : ''}
              </Text>
            </View>

            {active ? (
              <Ionicons name="volume-medium" size={18} color={accentColor} />
            ) : (
              displayQueue.length > 1 && (
                <Pressable
                  onPress={(e) => {
                    e.stopPropagation();
                    onRemoveFromQueue(item.id);
                  }}
                  hitSlop={10}
                  style={styles.queueRemoveBtn}
                >
                  <Ionicons
                    name="close"
                    size={18}
                    color={glassTheme.text.muted}
                  />
                </Pressable>
              )
            )}
          </Pressable>
        );
      }}
    />
  );

  const renderControlsCluster = () => (
    <View
      style={[
        styles.controlsCluster,
        isCompactHeight && styles.controlsClusterCompact,
      ]}
    >
      {/* In portrait or tall desktop split: Title + Like sits directly above ScrubBar */}
      {!isCompactHeight && (
        <View style={styles.titleRow}>
          <View style={styles.titleCol}>
            <Text numberOfLines={2} style={styles.trackTitle}>
              {track.title}
            </Text>
            <Text numberOfLines={1} style={styles.trackArtist}>
              {track.artist}
            </Text>
          </View>

          <Pressable onPress={onToggleLike} hitSlop={12} style={styles.heartBtn}>
            <Ionicons
              name={isLiked ? 'heart' : 'heart-outline'}
              size={25}
              color={isLiked ? glassTheme.accent.rose : glassTheme.text.secondary}
            />
          </Pressable>
        </View>
      )}

      {/* Progress Scrub Bar */}
      <View style={styles.seekSection}>
        <ScrubBar
          ratio={progressRatio}
          accentColor={accentColor}
          trackHeight={4}
          thumbSize={11}
          liveChange={false}
          onPreviewRatio={setSeekPreviewRatio}
          onChangeRatio={(r) => {
            if (durationMs > 0) {
              onSeek(Math.round(r * durationMs));
            }
          }}
        />
        <View style={styles.timeRow}>
          <Text style={styles.timeText}>{formatMillis(displayedPositionMs)}</Text>
          <Text style={styles.timeText}>{formatMillis(durationMs)}</Text>
        </View>
      </View>

      {/* Transport Controls */}
      <View
        style={[
          styles.transportRow,
          isSplitLayout && !isCompactHeight && styles.transportRowWide,
        ]}
      >
        <Pressable onPress={onToggleShuffle} hitSlop={10} style={styles.sideControl}>
          <Ionicons
            name="shuffle"
            size={isCompactHeight ? 20 : 22}
            color={isShuffle ? accentColor : glassTheme.text.muted}
          />
        </Pressable>

        <Pressable onPress={onPrevious} hitSlop={10} style={styles.skipControl}>
          <Ionicons
            name="play-skip-back"
            size={isCompactHeight ? 26 : 30}
            color={glassTheme.text.primary}
          />
        </Pressable>

        <Pressable
          onPress={onTogglePlayPause}
          style={({ pressed }) => [
            styles.mainPlayBtn,
            isCompactHeight && styles.mainPlayBtnCompact,
            { backgroundColor: '#FFFFFF' },
            pressed && { transform: [{ scale: 0.95 }] },
          ]}
        >
          {isBuffering && deviceRole === 'player' ? (
            <ActivityIndicator size="small" color="#05070D" />
          ) : (
            <Ionicons
              name={isPlaying ? 'pause' : 'play'}
              size={isCompactHeight ? 26 : 30}
              color="#05070D"
              style={!isPlaying ? { marginLeft: 3 } : undefined}
            />
          )}
        </Pressable>

        <Pressable onPress={onNext} hitSlop={10} style={styles.skipControl}>
          <Ionicons
            name="play-skip-forward"
            size={isCompactHeight ? 26 : 30}
            color={glassTheme.text.primary}
          />
        </Pressable>

        <Pressable onPress={onCycleRepeat} hitSlop={10} style={styles.sideControl}>
          <View>
            <Ionicons
              name="repeat"
              size={isCompactHeight ? 20 : 22}
              color={repeatMode !== 'off' ? accentColor : glassTheme.text.muted}
            />
            {repeatMode === 'one' && (
              <Text style={[styles.repeatOneTag, { color: accentColor }]}>1</Text>
            )}
          </View>
        </Pressable>
      </View>

      {/* Minimal Borderless Apple-Music-Style Volume Slider */}
      <View style={styles.volumeRow}>
        <Pressable
          onPress={() =>
            onSetVolume(safeVolume > 0.01 ? 0 : lastNonZeroVolRef.current)
          }
          hitSlop={10}
        >
          <Ionicons
            name={safeVolume === 0 ? 'volume-mute' : 'volume-low'}
            size={17}
            color={glassTheme.text.muted}
          />
        </Pressable>
        <View style={styles.volumeSliderWrap}>
          <ScrubBar
            ratio={safeVolume}
            accentColor="rgba(244,247,255,0.75)"
            trackHeight={4}
            thumbSize={10}
            liveChange
            onChangeRatio={(r) => onSetVolume(r)}
          />
        </View>
        <Pressable onPress={() => onSetVolume(1)} hitSlop={10}>
          <Ionicons
            name="volume-high"
            size={17}
            color={glassTheme.text.muted}
          />
        </Pressable>
      </View>
    </View>
  );

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="overFullScreen"
      statusBarTranslucent
      transparent
      onRequestClose={() => {
        if (!isSplitLayout && subView !== 'player') {
          setSubView('player');
        } else {
          onClose();
        }
      }}
    >
      <View style={styles.backdrop}>
        {/* Subtle Ambient Blurred Artwork Wash */}
        <Image
          source={{ uri: track.thumbnailUrl }}
          blurRadius={60}
          style={styles.ambientBgImage}
        />
        <LinearGradient
          colors={['rgba(7, 10, 18, 0.80)', 'rgba(6, 8, 15, 0.95)', '#05070D']}
          style={StyleSheet.absoluteFill}
        />

        <View
          style={[
            styles.container,
            {
              maxWidth: containerMaxWidth,
              paddingTop: topSafePadding,
              paddingBottom: bottomSafePadding,
              paddingLeft: horizontalLeftPadding,
              paddingRight: horizontalRightPadding,
            },
          ]}
        >
          {Platform.OS !== 'web' && !isCompactHeight && (
            <View style={styles.grabberPill} />
          )}

          {/* Top Bar */}
          <View
            style={[
              styles.header,
              isCompactHeight && { height: 34, marginBottom: 4 },
            ]}
          >
            <Pressable
              onPress={() => {
                if (!isSplitLayout && subView !== 'player') {
                  setSubView('player');
                } else {
                  onClose();
                }
              }}
              hitSlop={14}
              style={styles.headerIconBtn}
            >
              <Ionicons
                name={
                  !isSplitLayout && subView !== 'player'
                    ? 'chevron-back'
                    : 'chevron-down'
                }
                size={26}
                color={glassTheme.text.primary}
              />
            </Pressable>

            <Text numberOfLines={1} style={styles.headerTitle}>
              {isSplitLayout
                ? ''
                : subView === 'queue'
                ? queueMode === 'playlist'
                  ? `Playlist (${displayQueue.length})`
                  : `Tiếp theo (${displayQueue.length})`
                : subView === 'devices'
                ? 'Thiết bị phát'
                : ''}
            </Text>

            {isSplitLayout ? (
              <Pressable
                onPress={() =>
                  setSideTab((prev) => (prev === 'devices' ? 'queue' : 'devices'))
                }
                hitSlop={10}
                style={[
                  styles.headerSpeakerChip,
                  sideTab === 'devices' && {
                    borderColor: accentColor,
                    backgroundColor: accentSoftBg,
                  },
                ]}
              >
                <Ionicons
                  name={
                    deviceRole === 'remote' ? 'tv-outline' : 'volume-medium-outline'
                  }
                  size={15}
                  color={accentColor}
                />
                <Text
                  numberOfLines={1}
                  style={[styles.headerSpeakerText, { color: accentColor }]}
                >
                  {activeSpeakerLabel}
                </Text>
              </Pressable>
            ) : subView === 'queue' ? (
              renderAutoplayChip()
            ) : (
              <View style={styles.headerSpacer} />
            )}
          </View>

          {/* ================================================================ */}
          {/* WIDE / LANDSCAPE 2-COLUMN SPLIT LAYOUT (Desktop Web & Rotated Phone) */}
          {/* ================================================================ */}
          {isSplitLayout ? (
            <View
              style={[
                styles.splitBody,
                isCompactHeight && { gap: 18 },
              ]}
            >
              {/* LEFT PANE: Cover Art + Transport Controls */}
              <View
                style={[
                  styles.splitLeftPane,
                  isCompactHeight && { justifyContent: 'space-evenly', gap: 8 },
                ]}
              >
                {isCompactHeight ? (
                  /* Phone Landscape Compact Media Header: Artwork side-by-side with Title/Artist/Heart */
                  <View style={styles.compactMediaRow}>
                    <View
                      style={[
                        styles.artworkFrame,
                        {
                          width: artworkSize,
                          height: artworkSize,
                          borderRadius: 16,
                          alignSelf: 'flex-start',
                        },
                      ]}
                    >
                      <Image
                        source={{ uri: track.thumbnailUrl }}
                        resizeMode="cover"
                        style={[
                          styles.artwork,
                          cropLetterbox && styles.artworkCropLetterbox,
                        ]}
                      />
                    </View>

                    <View style={styles.compactTitleCol}>
                      <Text numberOfLines={2} style={styles.compactTrackTitle}>
                        {track.title}
                      </Text>
                      <Text numberOfLines={1} style={styles.trackArtist}>
                        {track.artist}
                      </Text>
                    </View>

                    <Pressable
                      onPress={onToggleLike}
                      hitSlop={12}
                      style={styles.heartBtn}
                    >
                      <Ionicons
                        name={isLiked ? 'heart' : 'heart-outline'}
                        size={24}
                        color={
                          isLiked ? glassTheme.accent.rose : glassTheme.text.secondary
                        }
                      />
                    </Pressable>
                  </View>
                ) : (
                  /* Desktop / Tablet Tall Split: Generous Centered Square Cover Art */
                  <View
                    style={[
                      styles.artworkFrame,
                      { width: artworkSize, height: artworkSize },
                    ]}
                  >
                    <Image
                      source={{ uri: track.thumbnailUrl }}
                      resizeMode="cover"
                      style={[
                        styles.artwork,
                        cropLetterbox && styles.artworkCropLetterbox,
                      ]}
                    />
                  </View>
                )}

                <View style={styles.wideControlsWrap}>
                  {renderControlsCluster()}
                </View>
              </View>

              {/* RIGHT PANE: Permanent Queue / Playlist + Devices Switcher */}
              <View style={styles.splitRightPane}>
                <View style={styles.sidePanelHeader}>
                  <View style={styles.sideTabsGroup}>
                    <Pressable
                      onPress={() => setSideTab('queue')}
                      style={[
                        styles.sideTabBtn,
                        sideTab === 'queue' && styles.sideTabBtnActive,
                      ]}
                    >
                      <Ionicons
                        name="list"
                        size={16}
                        color={
                          sideTab === 'queue'
                            ? accentColor
                            : glassTheme.text.secondary
                        }
                      />
                      <Text
                        style={[
                          styles.sideTabText,
                          sideTab === 'queue' && { color: accentColor },
                        ]}
                      >
                        {queueMode === 'playlist'
                          ? `Playlist (${displayQueue.length})`
                          : `Danh sách (${displayQueue.length})`}
                      </Text>
                    </Pressable>

                    <Pressable
                      onPress={() => setSideTab('devices')}
                      style={[
                        styles.sideTabBtn,
                        sideTab === 'devices' && styles.sideTabBtnActive,
                      ]}
                    >
                      <Ionicons
                        name="hardware-chip-outline"
                        size={15}
                        color={
                          sideTab === 'devices'
                            ? accentColor
                            : glassTheme.text.secondary
                        }
                      />
                      <Text
                        style={[
                          styles.sideTabText,
                          sideTab === 'devices' && { color: accentColor },
                        ]}
                      >
                        Thiết bị ({Math.max(1, connectedDevices.length)})
                      </Text>
                    </Pressable>
                  </View>

                  {sideTab === 'queue' && renderAutoplayChip()}
                </View>

                <View style={styles.sidePanelBody}>
                  {sideTab === 'queue' ? (
                    renderQueueList()
                  ) : (
                    <ConnectDeviceList
                      devices={connectedDevices}
                      selfDeviceId={selfDeviceId}
                      roomCode={roomCode}
                      wsRttMs={wsRttMs}
                      onSelectDevice={(targetId) => {
                        onSelectOutputDevice(targetId);
                        setSideTab('queue');
                      }}
                      onRemoveDevice={onRemoveDevice}
                      onOpenPairingSettings={onOpenRemoteHub}
                    />
                  )}
                </View>
              </View>
            </View>
          ) : (
            /* ================================================================ */
            /* PORTRAIT MOBILE SINGLE-COLUMN LAYOUT                             */
            /* ================================================================ */
            <>
              {subView === 'devices' && (
                <View style={styles.subSheetContainer}>
                  <ConnectDeviceList
                    devices={connectedDevices}
                    selfDeviceId={selfDeviceId}
                    roomCode={roomCode}
                    wsRttMs={wsRttMs}
                    onSelectDevice={(targetId) => {
                      onSelectOutputDevice(targetId);
                      setSubView('player');
                    }}
                    onRemoveDevice={onRemoveDevice}
                    onOpenPairingSettings={onOpenRemoteHub}
                  />
                </View>
              )}

              {subView === 'queue' && (
                <View style={styles.subSheetContainer}>{renderQueueList()}</View>
              )}

              {subView === 'player' && (
                <View style={styles.stage}>
                  <View
                    style={[
                      styles.artworkFrame,
                      { width: artworkSize, height: artworkSize },
                    ]}
                  >
                    <Image
                      source={{ uri: track.thumbnailUrl }}
                      resizeMode="cover"
                      style={[
                        styles.artwork,
                        cropLetterbox && styles.artworkCropLetterbox,
                      ]}
                    />
                  </View>

                  {renderControlsCluster()}
                </View>
              )}

              {/* Portrait Footer Bar: Active Speaker (Left) & Song Queue (Right) */}
              <View style={styles.footerBar}>
                <Pressable
                  onPress={() =>
                    setSubView((prev) => (prev === 'devices' ? 'player' : 'devices'))
                  }
                  hitSlop={10}
                  style={[
                    styles.footerPill,
                    subView === 'devices' && styles.footerPillActive,
                  ]}
                >
                  <Ionicons
                    name={
                      deviceRole === 'remote'
                        ? 'tv-outline'
                        : 'volume-medium-outline'
                    }
                    size={16}
                    color={accentColor}
                  />
                  <Text
                    numberOfLines={1}
                    style={[styles.footerSpeakerText, { color: accentColor }]}
                  >
                    {activeSpeakerLabel}
                  </Text>
                </Pressable>

                <Pressable
                  onPress={() =>
                    setSubView((prev) => (prev === 'queue' ? 'player' : 'queue'))
                  }
                  hitSlop={10}
                  style={[
                    styles.footerPill,
                    subView === 'queue' && styles.footerPillActive,
                  ]}
                >
                  <Ionicons
                    name="list"
                    size={18}
                    color={
                      subView === 'queue' ? accentColor : glassTheme.text.secondary
                    }
                  />
                  <Text
                    style={[
                      styles.footerQueueText,
                      subView === 'queue' && { color: accentColor },
                    ]}
                  >
                    Danh sách ({displayQueue.length})
                  </Text>
                </Pressable>
              </View>
            </>
          )}
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: '#05070D',
  },
  ambientBgImage: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    opacity: 0.32,
    transform: [{ scale: 1.4 }],
  },
  container: {
    flex: 1,
    width: '100%',
    alignSelf: 'center',
  },
  grabberPill: {
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: 'rgba(255,255,255,0.22)',
    alignSelf: 'center',
    marginBottom: 6,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    height: 40,
    marginBottom: 8,
  },
  headerIconBtn: {
    width: 38,
    height: 38,
    alignItems: 'flex-start',
    justifyContent: 'center',
  },
  headerSpacer: {
    width: 38,
    height: 38,
  },
  headerTitle: {
    flex: 1,
    textAlign: 'center',
    color: glassTheme.text.primary,
    fontSize: 15,
    fontWeight: '700',
  },
  headerSpeakerChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: glassTheme.glass.border,
    backgroundColor: 'rgba(255,255,255,0.05)',
    maxWidth: 260,
  },
  headerSpeakerText: {
    fontSize: 12.5,
    fontWeight: '700',
  },
  autoplayChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: glassTheme.glass.border,
    backgroundColor: 'rgba(255,255,255,0.05)',
  },
  autoplayChipText: {
    fontSize: 12,
    fontWeight: '700',
  },
  /* Split 2-column layout styles */
  splitBody: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'stretch',
    gap: 28,
    marginTop: 2,
  },
  splitLeftPane: {
    flex: 1.06,
    justifyContent: 'center',
    gap: 20,
  },
  wideControlsWrap: {
    width: '100%',
    maxWidth: 480,
    alignSelf: 'center',
  },
  compactMediaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    width: '100%',
    maxWidth: 480,
    alignSelf: 'center',
  },
  compactTitleCol: {
    flex: 1,
    justifyContent: 'center',
  },
  compactTrackTitle: {
    color: glassTheme.text.primary,
    fontSize: 17.5,
    fontWeight: '800',
    lineHeight: 23,
    letterSpacing: -0.2,
  },
  splitRightPane: {
    flex: 0.98,
    maxWidth: 480,
    borderRadius: 22,
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.09)',
    backgroundColor: 'rgba(12, 17, 29, 0.62)',
    paddingHorizontal: 14,
    paddingTop: 12,
    paddingBottom: 6,
    overflow: 'hidden',
  },
  sidePanelHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingBottom: 10,
    marginBottom: 4,
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(255, 255, 255, 0.07)',
  },
  sideTabsGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 1,
  },
  sideTabBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
  },
  sideTabBtnActive: {
    backgroundColor: 'rgba(255, 255, 255, 0.08)',
  },
  sideTabText: {
    color: glassTheme.text.secondary,
    fontSize: 13,
    fontWeight: '700',
  },
  sidePanelBody: {
    flex: 1,
  },
  /* Portrait sub-sheets & stage */
  subSheetContainer: {
    flex: 1,
    marginTop: 6,
    marginBottom: 8,
  },
  stage: {
    flex: 1,
    justifyContent: 'center',
    gap: 24,
  },
  artworkFrame: {
    alignSelf: 'center',
    borderRadius: 20,
    overflow: 'hidden',
    backgroundColor: '#0E1320',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 14 },
    shadowOpacity: 0.45,
    shadowRadius: 24,
    elevation: 12,
  },
  artwork: {
    width: '100%',
    height: '100%',
  },
  artworkCropLetterbox: {
    transform: [{ scale: 1.35 }],
  },
  controlsCluster: {
    gap: 14,
  },
  controlsClusterCompact: {
    gap: 8,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  titleCol: {
    flex: 1,
    marginRight: 12,
  },
  trackTitle: {
    color: glassTheme.text.primary,
    fontSize: 20,
    fontWeight: '800',
    lineHeight: 26,
    letterSpacing: -0.2,
  },
  trackArtist: {
    color: glassTheme.text.secondary,
    fontSize: 14.5,
    marginTop: 3,
  },
  heartBtn: {
    width: 40,
    height: 40,
    alignItems: 'flex-end',
    justifyContent: 'center',
  },
  seekSection: {
    marginTop: 2,
  },
  scrubHitArea: {
    paddingVertical: 10,
    justifyContent: 'center',
    position: 'relative',
  },
  scrubTrack: {
    width: '100%',
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.16)',
    overflow: 'hidden',
  },
  scrubFill: {
    height: '100%',
    borderRadius: 999,
  },
  scrubThumb: {
    position: 'absolute',
  },
  timeRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: -2,
  },
  timeText: {
    color: glassTheme.text.muted,
    fontSize: 11.5,
    fontWeight: '600',
  },
  transportRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 4,
    marginVertical: 2,
  },
  transportRowWide: {
    paddingHorizontal: 10,
  },
  sideControl: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  skipControl: {
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  mainPlayBtn: {
    width: 64,
    height: 64,
    borderRadius: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  mainPlayBtnCompact: {
    width: 52,
    height: 52,
    borderRadius: 26,
  },
  repeatOneTag: {
    position: 'absolute',
    right: -6,
    top: -4,
    fontSize: 9,
    fontWeight: '800',
  },
  volumeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 2,
  },
  volumeSliderWrap: {
    flex: 1,
  },
  footerBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 8,
    gap: 12,
  },
  footerPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 999,
  },
  footerPillActive: {
    backgroundColor: 'rgba(255,255,255,0.08)',
  },
  footerSpeakerText: {
    fontSize: 13,
    fontWeight: '700',
    maxWidth: 165,
  },
  footerQueueText: {
    color: glassTheme.text.secondary,
    fontSize: 13,
    fontWeight: '700',
  },
  queueListContent: {
    paddingBottom: 12,
  },
  queueRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 9,
    paddingHorizontal: 10,
    borderRadius: 12,
    marginBottom: 4,
  },
  queueThumbWrap: {
    width: 44,
    height: 44,
    borderRadius: 8,
    overflow: 'hidden',
    marginRight: 12,
    backgroundColor: '#111827',
  },
  queueThumb: {
    width: '100%',
    height: '100%',
  },
  queueInfo: {
    flex: 1,
    marginRight: 8,
  },
  queueTitle: {
    color: glassTheme.text.primary,
    fontSize: 14,
    fontWeight: '600',
    marginBottom: 2,
  },
  queueArtist: {
    color: glassTheme.text.secondary,
    fontSize: 12,
  },
  queueRemoveBtn: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
