import React from 'react';
import { Image, Pressable, StyleSheet, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { DeviceRole, Track } from '../types/music.types';
import { formatDuration, glassTheme } from '../theme/glassTheme';

interface TrackItemProps {
  track: Track;
  isActive: boolean;
  isPlaying: boolean;
  isLiked: boolean;
  deviceRole: DeviceRole;
  onPlay: () => void;
  onToggleLike: () => void;
  onQueueAdd: () => void;
  onAddToPlaylist?: () => void;
  onRemove?: () => void;
}

export const TrackItem: React.FC<TrackItemProps> = ({
  track,
  isActive,
  isPlaying,
  isLiked,
  deviceRole,
  onPlay,
  onToggleLike,
  onQueueAdd,
  onAddToPlaylist,
  onRemove,
}) => {
  const activeColor =
    deviceRole === 'remote' ? glassTheme.accent.cyan : glassTheme.accent.emerald;

  return (
    <Pressable
      onPress={onPlay}
      style={({ pressed }) => [
        styles.row,
        isActive && {
          backgroundColor:
            deviceRole === 'remote'
              ? glassTheme.accent.cyanSoft
              : glassTheme.accent.emeraldSoft,
          borderColor:
            deviceRole === 'remote'
              ? glassTheme.accent.cyanBorder
              : glassTheme.accent.emeraldBorder,
        },
        pressed && styles.rowPressed,
      ]}
    >
      <View style={styles.artworkWrap}>
        <Image source={{ uri: track.thumbnailUrl }} style={styles.artwork} />
        {isActive && (
          <View style={styles.artworkOverlay}>
            <Ionicons
              name={isPlaying ? 'stats-chart' : 'pause'}
              size={16}
              color={activeColor}
            />
          </View>
        )}
      </View>

      <View style={styles.meta}>
        <Text
          numberOfLines={1}
          style={[styles.title, isActive && { color: activeColor }]}
        >
          {track.title}
        </Text>
        <View style={styles.subRow}>
          {deviceRole === 'remote' && isActive && (
            <View style={styles.castTag}>
              <Text style={styles.castTagText}>REMOTE</Text>
            </View>
          )}
          <Text numberOfLines={1} style={styles.artist}>
            {track.artist}
          </Text>
          {track.durationSeconds > 0 && (
            <Text style={styles.duration}>
              • {formatDuration(track.durationSeconds)}
            </Text>
          )}
        </View>
      </View>

      <View style={styles.actions}>
        <Pressable
          onPress={(e) => {
            e.stopPropagation();
            onToggleLike();
          }}
          hitSlop={8}
          style={styles.iconBtn}
        >
          <Ionicons
            name={isLiked ? 'heart' : 'heart-outline'}
            size={19}
            color={isLiked ? glassTheme.accent.rose : glassTheme.text.secondary}
          />
        </Pressable>

        <Pressable
          onPress={(e) => {
            e.stopPropagation();
            onQueueAdd();
          }}
          hitSlop={8}
          style={styles.iconBtn}
        >
          <Ionicons
            name="play-skip-forward-circle-outline"
            size={20}
            color={glassTheme.text.secondary}
          />
        </Pressable>

        {onAddToPlaylist && (
          <Pressable
            onPress={(e) => {
              e.stopPropagation();
              onAddToPlaylist();
            }}
            hitSlop={8}
            style={styles.iconBtn}
          >
            <Ionicons name="add-circle-outline" size={20} color={glassTheme.text.secondary} />
          </Pressable>
        )}

        {onRemove && (
          <Pressable
            onPress={(e) => {
              e.stopPropagation();
              onRemove();
            }}
            hitSlop={8}
            style={styles.iconBtn}
          >
            <Ionicons name="trash-outline" size={18} color={glassTheme.accent.rose} />
          </Pressable>
        )}
      </View>
    </Pressable>
  );
};

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: glassTheme.radius.md,
    backgroundColor: glassTheme.glass.surface,
    borderWidth: 1,
    borderColor: glassTheme.glass.border,
    marginBottom: 8,
  },
  rowPressed: {
    opacity: 0.82,
  },
  artworkWrap: {
    width: 48,
    height: 48,
    borderRadius: 10,
    overflow: 'hidden',
    backgroundColor: '#111827',
    marginRight: 12,
  },
  artwork: {
    width: '100%',
    height: '100%',
  },
  artworkOverlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: 'rgba(6, 8, 15, 0.68)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  meta: {
    flex: 1,
    marginRight: 8,
  },
  title: {
    color: glassTheme.text.primary,
    fontSize: 14,
    fontWeight: '600',
    marginBottom: 3,
  },
  subRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  castTag: {
    backgroundColor: glassTheme.accent.cyanSoft,
    borderRadius: 4,
    paddingHorizontal: 5,
    paddingVertical: 1,
    marginRight: 6,
  },
  castTagText: {
    color: glassTheme.accent.cyan,
    fontSize: 9,
    fontWeight: '700',
  },
  artist: {
    color: glassTheme.text.secondary,
    fontSize: 12,
    flexShrink: 1,
  },
  duration: {
    color: glassTheme.text.muted,
    fontSize: 12,
    marginLeft: 5,
  },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  iconBtn: {
    padding: 6,
  },
});
