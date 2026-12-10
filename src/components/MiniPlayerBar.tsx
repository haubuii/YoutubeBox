import React from 'react';
import { ActivityIndicator, Image, Pressable, StyleSheet, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { DeviceRole, Track } from '../types/music.types';
import { glassTheme } from '../theme/glassTheme';
import { GlassPanel } from './GlassPanel';

interface MiniPlayerBarProps {
  track: Track;
  isPlaying: boolean;
  isBuffering: boolean;
  positionMs: number;
  durationMs: number;
  deviceRole: DeviceRole;
  activeSpeakerLabel: string;
  onOpenFull: () => void;
  onOpenDevices: () => void;
  onTogglePlayPause: () => void;
  onNext: () => void;
}

export const MiniPlayerBar: React.FC<MiniPlayerBarProps> = ({
  track,
  isPlaying,
  isBuffering,
  positionMs,
  durationMs,
  deviceRole,
  activeSpeakerLabel,
  onOpenFull,
  onOpenDevices,
  onTogglePlayPause,
  onNext,
}) => {
  const progressRatio =
    durationMs > 0 ? Math.min(1, Math.max(0, positionMs / durationMs)) : 0;
  const accentColor =
    deviceRole === 'remote' ? glassTheme.accent.cyan : glassTheme.accent.emerald;

  return (
    <GlassPanel elevated style={styles.wrapper}>
      <View style={styles.progressTrack}>
        <View
          style={[
            styles.progressFill,
            { width: `${progressRatio * 100}%`, backgroundColor: accentColor },
          ]}
        />
      </View>

      <Pressable onPress={onOpenFull} style={styles.content}>
        <Image source={{ uri: track.thumbnailUrl }} style={styles.thumb} />

        <View style={styles.info}>
          <Text numberOfLines={1} style={styles.title}>
            {track.title}
          </Text>
          <View style={styles.speakerLine}>
            <Ionicons
              name={deviceRole === 'remote' ? 'tv-outline' : 'volume-medium'}
              size={12}
              color={accentColor}
            />
            <Text numberOfLines={1} style={[styles.speakerText, { color: accentColor }]}>
              {activeSpeakerLabel}
            </Text>
          </View>
        </View>

        <View style={styles.controls}>
          <Pressable
            onPress={(e) => {
              e.stopPropagation();
              onOpenDevices();
            }}
            hitSlop={8}
            style={styles.iconBtn}
          >
            <Ionicons
              name={deviceRole === 'remote' ? 'tv' : 'phone-portrait-outline'}
              size={19}
              color={accentColor}
            />
          </Pressable>

          <Pressable
            onPress={(e) => {
              e.stopPropagation();
              onTogglePlayPause();
            }}
            style={[styles.playBtn, { backgroundColor: accentColor }]}
          >
            {isBuffering && deviceRole === 'player' ? (
              <ActivityIndicator size="small" color={glassTheme.text.inverse} />
            ) : (
              <Ionicons
                name={isPlaying ? 'pause' : 'play'}
                size={19}
                color={glassTheme.text.inverse}
              />
            )}
          </Pressable>

          <Pressable
            onPress={(e) => {
              e.stopPropagation();
              onNext();
            }}
            hitSlop={8}
            style={styles.iconBtn}
          >
            <Ionicons
              name="play-skip-forward"
              size={20}
              color={glassTheme.text.primary}
            />
          </Pressable>
        </View>
      </Pressable>
    </GlassPanel>
  );
};

const styles = StyleSheet.create({
  wrapper: {
    marginHorizontal: 14,
    marginBottom: 8,
    borderRadius: 18,
    borderColor: glassTheme.glass.borderStrong,
  },
  progressTrack: {
    height: 2.5,
    width: '100%',
    backgroundColor: 'rgba(255,255,255,0.08)',
  },
  progressFill: {
    height: '100%',
  },
  content: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  thumb: {
    width: 46,
    height: 46,
    borderRadius: 10,
    backgroundColor: '#111827',
    marginRight: 11,
  },
  info: {
    flex: 1,
    marginRight: 8,
  },
  title: {
    color: glassTheme.text.primary,
    fontSize: 13.5,
    fontWeight: '700',
    marginBottom: 3,
  },
  speakerLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  speakerText: {
    fontSize: 11.5,
    fontWeight: '700',
    flexShrink: 1,
  },
  controls: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  iconBtn: {
    width: 38,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  playBtn: {
    width: 42,
    height: 42,
    borderRadius: 21,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
