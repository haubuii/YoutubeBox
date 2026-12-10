import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { ConnectedDevice } from '../types/music.types';
import { formatRoomCode, glassTheme } from '../theme/glassTheme';
import { GlassPanel } from './GlassPanel';

interface ConnectDeviceListProps {
  devices: ConnectedDevice[];
  selfDeviceId: string;
  roomCode: string;
  wsRttMs: number | null;
  onSelectDevice: (targetDeviceId: string) => void;
  onOpenPairingSettings?: () => void;
}

function getPlatformIcon(platform: string): keyof typeof Ionicons.glyphMap {
  const p = platform.toLowerCase();
  if (p === 'ios' || p === 'android') return 'phone-portrait-outline';
  return 'laptop-outline';
}

export const ConnectDeviceList: React.FC<ConnectDeviceListProps> = ({
  devices,
  selfDeviceId,
  roomCode,
  wsRttMs,
  onSelectDevice,
  onOpenPairingSettings,
}) => {
  const activeSpeaker = devices.find((d) => d.role === 'player') ?? null;

  // Ensure self is always shown even if WS is still handshaking
  const displayDevices: ConnectedDevice[] =
    devices.length > 0
      ? devices
      : [
          {
            deviceId: selfDeviceId,
            deviceName: 'Thiết bị này',
            role: 'player',
            platform: 'ios',
            connectedAt: Date.now(),
          },
        ];

  return (
    <View style={styles.wrapper}>
      {/* Active Output Hero Banner (Spotify Connect Style) */}
      <GlassPanel highlightColor="emerald" style={styles.currentBanner}>
        <View style={styles.speakerOrb}>
          <Ionicons
            name="volume-high"
            size={22}
            color={glassTheme.accent.emerald}
          />
        </View>
        <View style={styles.bannerInfo}>
          <Text style={styles.bannerEyebrow}>ĐANG PHÁT ÂM THANH TRÊN</Text>
          <Text numberOfLines={1} style={styles.bannerDeviceName}>
            {activeSpeaker
              ? `${activeSpeaker.deviceName}${
                  activeSpeaker.deviceId === selfDeviceId ? ' (Thiết bị này)' : ''
                }`
              : 'Chưa chọn Loa chính'}
          </Text>
          <Text style={styles.bannerRoomMeta}>
            Phòng {formatRoomCode(roomCode)}
            {wsRttMs ? ` • Độ trễ ${wsRttMs} ms` : ''}
          </Text>
        </View>
      </GlassPanel>

      <Text style={styles.sectionTitle}>
        Chọn thiết bị để phát nhạc ({displayDevices.length})
      </Text>

      <ScrollView
        showsVerticalScrollIndicator={false}
        style={styles.listScroll}
        contentContainerStyle={styles.listContent}
      >
        {displayDevices.map((dev) => {
          const isSelf = dev.deviceId === selfDeviceId;
          const isActiveSpeaker = dev.role === 'player';

          return (
            <Pressable
              key={dev.deviceId}
              onPress={() => onSelectDevice(dev.deviceId)}
              style={({ pressed }) => [
                styles.deviceCard,
                isActiveSpeaker && styles.deviceCardActive,
                pressed && { opacity: 0.82 },
              ]}
            >
              <View
                style={[
                  styles.iconWrap,
                  isActiveSpeaker && {
                    backgroundColor: glassTheme.accent.emeraldSoft,
                  },
                ]}
              >
                <Ionicons
                  name={getPlatformIcon(dev.platform)}
                  size={21}
                  color={
                    isActiveSpeaker
                      ? glassTheme.accent.emerald
                      : glassTheme.text.secondary
                  }
                />
              </View>

              <View style={styles.deviceInfo}>
                <Text
                  numberOfLines={1}
                  style={[
                    styles.deviceName,
                    isActiveSpeaker && { color: glassTheme.accent.emerald },
                  ]}
                >
                  {dev.deviceName}
                  {isSelf ? ' (Thiết bị này)' : ''}
                </Text>
                <Text style={styles.deviceSub}>
                  {isActiveSpeaker
                    ? 'Loa chính đang phát âm thanh'
                    : 'Chạm để chuyển nhạc sang thiết bị này'}
                </Text>
              </View>

              {isActiveSpeaker ? (
                <View style={styles.playingPill}>
                  <Ionicons
                    name="stats-chart"
                    size={13}
                    color={glassTheme.text.inverse}
                  />
                  <Text style={styles.playingPillText}>ĐANG PHÁT</Text>
                </View>
              ) : (
                <Ionicons
                  name="radio-button-off"
                  size={20}
                  color={glassTheme.text.muted}
                />
              )}
            </Pressable>
          );
        })}
      </ScrollView>

      {onOpenPairingSettings && (
        <Pressable onPress={onOpenPairingSettings} style={styles.pairMoreBtn}>
          <Ionicons
            name="qr-code-outline"
            size={16}
            color={glassTheme.accent.cyan}
          />
          <Text style={styles.pairMoreText}>
            Thêm hoặc đổi mã phòng ghép nối ({formatRoomCode(roomCode)})
          </Text>
          <Ionicons
            name="chevron-forward"
            size={16}
            color={glassTheme.accent.cyan}
          />
        </Pressable>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  wrapper: {
    flex: 1,
  },
  currentBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 14,
    marginBottom: 16,
  },
  speakerOrb: {
    width: 46,
    height: 46,
    borderRadius: 15,
    backgroundColor: 'rgba(6, 8, 15, 0.55)',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 13,
  },
  bannerInfo: {
    flex: 1,
  },
  bannerEyebrow: {
    color: glassTheme.accent.emerald,
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.7,
    marginBottom: 2,
  },
  bannerDeviceName: {
    color: glassTheme.text.primary,
    fontSize: 16,
    fontWeight: '800',
  },
  bannerRoomMeta: {
    color: glassTheme.text.secondary,
    fontSize: 11.5,
    marginTop: 2,
  },
  sectionTitle: {
    color: glassTheme.text.secondary,
    fontSize: 12.5,
    fontWeight: '700',
    marginBottom: 10,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  listScroll: {
    flex: 1,
  },
  listContent: {
    paddingBottom: 12,
    gap: 8,
  },
  deviceCard: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 13,
    borderRadius: 16,
    backgroundColor: glassTheme.glass.surface,
    borderWidth: 1,
    borderColor: glassTheme.glass.border,
  },
  deviceCardActive: {
    backgroundColor: 'rgba(16, 232, 154, 0.10)',
    borderColor: glassTheme.accent.emeraldBorder,
  },
  iconWrap: {
    width: 42,
    height: 42,
    borderRadius: 12,
    backgroundColor: 'rgba(255,255,255,0.06)',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
  },
  deviceInfo: {
    flex: 1,
    marginRight: 10,
  },
  deviceName: {
    color: glassTheme.text.primary,
    fontSize: 14.5,
    fontWeight: '700',
  },
  deviceSub: {
    color: glassTheme.text.secondary,
    fontSize: 12,
    marginTop: 2,
  },
  playingPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: glassTheme.accent.emerald,
  },
  playingPillText: {
    color: glassTheme.text.inverse,
    fontSize: 10,
    fontWeight: '900',
  },
  pairMoreBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    paddingVertical: 13,
    marginTop: 8,
    borderRadius: 14,
    backgroundColor: glassTheme.accent.cyanSoft,
    borderWidth: 1,
    borderColor: glassTheme.accent.cyanBorder,
  },
  pairMoreText: {
    color: glassTheme.accent.cyan,
    fontSize: 13,
    fontWeight: '700',
  },
});
