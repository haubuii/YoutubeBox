import React, { useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import {
  ActiveRoomSummary,
  ConnectedDevice,
  DeviceRole,
  RepeatMode,
  ServerHealthStatus,
  Track,
  WsConnectionStatus,
} from '../types/music.types';
import { DeviceIdentity } from '../services/storageService';
import { formatMillis, formatRoomCode, glassTheme } from '../theme/glassTheme';
import { GlassPanel } from '../components/GlassPanel';
import { ConnectDeviceList } from '../components/ConnectDeviceList';

interface RemoteHubScreenProps {
  roomCode: string;
  deviceIdentity: DeviceIdentity;
  deviceRole: DeviceRole;
  connectedDevices: ConnectedDevice[];
  activeLanRooms: ActiveRoomSummary[];
  wsStatus: WsConnectionStatus;
  wsRttMs: number | null;
  serverHealth: ServerHealthStatus | null;
  currentTrack: Track | null;
  isPlaying: boolean;
  positionMs: number;
  durationMs: number;
  volume: number;
  repeatMode: RepeatMode;
  isShuffle: boolean;
  onSelectOutputDevice: (targetDeviceId: string) => void;
  onJoinRoom: (code: string) => void;
  onRegenerateRoom: () => void;
  onRenameDevice: (name: string) => void;
  onRefreshDiscovery: () => void;
  onUpdateServerUrl: (url: string | null) => void;
  onTogglePlayPause: () => void;
  onNext: () => void;
  onPrevious: () => void;
  onSeek: (targetMs: number) => void;
  onSetVolume: (vol: number) => void;
  onToggleShuffle: () => void;
  onCycleRepeat: () => void;
}

const VOLUME_PRESETS = [0, 0.25, 0.5, 0.75, 1];

export const RemoteHubScreen: React.FC<RemoteHubScreenProps> = ({
  roomCode,
  deviceIdentity,
  deviceRole,
  connectedDevices,
  activeLanRooms,
  wsStatus,
  wsRttMs,
  serverHealth,
  currentTrack,
  isPlaying,
  positionMs,
  durationMs,
  volume,
  repeatMode,
  isShuffle,
  onSelectOutputDevice,
  onJoinRoom,
  onRegenerateRoom,
  onRenameDevice,
  onRefreshDiscovery,
  onUpdateServerUrl,
  onTogglePlayPause,
  onNext,
  onPrevious,
  onSeek,
  onSetVolume,
  onToggleShuffle,
  onCycleRepeat,
}) => {
  const [joinInput, setJoinInput] = useState<string>('');
  const [nameInput, setNameInput] = useState<string>(deviceIdentity.deviceName);
  const [serverInput, setServerInput] = useState<string>('');
  const [showAdvanced, setShowAdvanced] = useState<boolean>(false);

  const safeVolume = Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : 1;
  const accentColor =
    deviceRole === 'remote' ? glassTheme.accent.cyan : glassTheme.accent.emerald;

  const otherLanRooms = activeLanRooms.filter((r) => r.roomCode !== roomCode);

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={styles.scrollContent}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
    >
      <View style={styles.topHeader}>
        <View style={styles.topHeaderText}>
          <Text style={styles.heading}>Thiết bị & Remote</Text>
          <Text style={styles.subheading}>
            Chọn bất kỳ máy nào trong phòng để phát nhạc như Spotify Connect
          </Text>
        </View>
        <Pressable onPress={onRefreshDiscovery} hitSlop={8} style={styles.refreshBtn}>
          <Ionicons name="refresh" size={19} color={glassTheme.text.primary} />
        </Pressable>
      </View>

      {/* 1. Spotify Connect Style Device Selector */}
      <ConnectDeviceList
        devices={connectedDevices}
        selfDeviceId={deviceIdentity.deviceId}
        roomCode={roomCode}
        wsRttMs={wsRttMs}
        onSelectDevice={onSelectOutputDevice}
      />

      {/* 2. Live Wireless Transport Deck */}
      <GlassPanel elevated style={styles.deckCard}>
        <View style={styles.deckHeader}>
          <Text style={styles.sectionTitle}>Bàn điều khiển trực tiếp</Text>
          <Text style={styles.deckTime}>
            {formatMillis(positionMs)} / {formatMillis(durationMs)}
          </Text>
        </View>

        <Text numberOfLines={1} style={styles.deckTrackTitle}>
          {currentTrack ? currentTrack.title : 'Chưa có bài hát nào đang mở'}
        </Text>
        <Text numberOfLines={1} style={styles.deckTrackArtist}>
          {currentTrack
            ? currentTrack.artist
            : 'Hãy qua tab Khám phá để chọn bài hát đầu tiên'}
        </Text>

        <View style={styles.deckButtons}>
          <Pressable
            onPress={() => onSeek(Math.max(0, positionMs - 10000))}
            style={styles.smallPadBtn}
          >
            <Text style={styles.seekStepText}>-10s</Text>
          </Pressable>

          <Pressable onPress={onPrevious} style={styles.smallPadBtn}>
            <Ionicons name="play-skip-back" size={20} color={glassTheme.text.primary} />
          </Pressable>

          <Pressable
            onPress={onTogglePlayPause}
            style={[styles.bigPadBtn, { backgroundColor: accentColor }]}
          >
            <Ionicons
              name={isPlaying ? 'pause' : 'play'}
              size={26}
              color={glassTheme.text.inverse}
            />
          </Pressable>

          <Pressable onPress={onNext} style={styles.smallPadBtn}>
            <Ionicons
              name="play-skip-forward"
              size={20}
              color={glassTheme.text.primary}
            />
          </Pressable>

          <Pressable
            onPress={() => onSeek(positionMs + 10000)}
            style={styles.smallPadBtn}
          >
            <Text style={styles.seekStepText}>+10s</Text>
          </Pressable>
        </View>

        <View style={styles.volHeaderRow}>
          <Text style={styles.volLabel}>
            Âm lượng Loa chính: {Math.round(safeVolume * 100)}%
          </Text>
          <View style={styles.modeIconsRow}>
            <Pressable onPress={onToggleShuffle} style={styles.miniToggle}>
              <Ionicons
                name="shuffle"
                size={17}
                color={isShuffle ? accentColor : glassTheme.text.muted}
              />
            </Pressable>
            <Pressable onPress={onCycleRepeat} style={styles.miniToggle}>
              <Ionicons
                name="repeat"
                size={17}
                color={repeatMode !== 'off' ? accentColor : glassTheme.text.muted}
              />
            </Pressable>
          </View>
        </View>

        <View style={styles.volPresetRow}>
          {VOLUME_PRESETS.map((preset) => {
            const active = Math.abs(safeVolume - preset) < 0.08;
            return (
              <Pressable
                key={preset}
                onPress={() => onSetVolume(preset)}
                style={[
                  styles.volChip,
                  active && {
                    backgroundColor: accentColor,
                    borderColor: accentColor,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.volChipText,
                    active && { color: glassTheme.text.inverse },
                  ]}
                >
                  {preset === 0 ? 'Mute' : `${Math.round(preset * 100)}%`}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </GlassPanel>

      {/* 3. 1-Tap LAN Active Rooms Discovery */}
      {otherLanRooms.length > 0 && (
        <GlassPanel style={styles.sectionCard}>
          <Text style={styles.sectionTitle}>
            Phòng khác trong cùng mạng ({otherLanRooms.length})
          </Text>
          {otherLanRooms.map((room) => (
            <View key={room.roomCode} style={styles.lanRoomRow}>
              <View style={styles.lanRoomInfo}>
                <Text style={styles.lanRoomName}>
                  {room.primaryPlayerName} • Phòng {formatRoomCode(room.roomCode)}
                </Text>
                <Text numberOfLines={1} style={styles.lanRoomSub}>
                  {room.currentTrack
                    ? `Đang mở: ${room.currentTrack.title}`
                    : `${room.deviceCount} thiết bị đang trực tuyến`}
                </Text>
              </View>
              <Pressable
                onPress={() => onJoinRoom(room.roomCode)}
                style={[styles.lanJoinBtn, { backgroundColor: glassTheme.accent.cyan }]}
              >
                <Text style={styles.lanJoinText}>Vào phòng</Text>
              </Pressable>
            </View>
          ))}
        </GlassPanel>
      )}

      {/* 4. 6-Digit Room Pairing Card */}
      <GlassPanel
        highlightColor={deviceRole === 'remote' ? 'cyan' : 'emerald'}
        style={styles.pairingCard}
      >
        <View style={styles.pairingHeader}>
          <View style={styles.wsBadge}>
            <View
              style={[
                styles.wsDot,
                {
                  backgroundColor:
                    wsStatus === 'connected'
                      ? accentColor
                      : wsStatus === 'connecting'
                      ? glassTheme.accent.amber
                      : glassTheme.accent.rose,
                },
              ]}
            />
            <Text style={styles.wsBadgeText}>
              {wsStatus === 'connected'
                ? `WEBSOCKET LIVE${wsRttMs ? ` • ${wsRttMs} ms` : ''}`
                : wsStatus === 'connecting'
                ? 'ĐANG KẾT NỐI...'
                : 'MẤT KẾT NỐI'}
            </Text>
          </View>

          <Pressable onPress={onRegenerateRoom} style={styles.newCodeBtn}>
            <Ionicons name="shuffle" size={14} color={glassTheme.text.secondary} />
            <Text style={styles.newCodeText}>Đổi mã mới</Text>
          </Pressable>
        </View>

        <Text style={styles.codeCaption}>MÃ PHÒNG GHÉP ĐÔI 6 SỐ</Text>
        <Text style={[styles.roomDigits, { color: accentColor }]}>
          {formatRoomCode(roomCode)}
        </Text>
        <Text style={styles.codeHint}>
          Nhập cùng mã 6 số này trên các máy tính & điện thoại để chung 1 danh sách thiết bị
        </Text>

        <View style={styles.joinRow}>
          <TextInput
            value={joinInput}
            onChangeText={(t) => setJoinInput(t.replace(/\D/g, '').slice(0, 6))}
            keyboardType="number-pad"
            maxLength={6}
            placeholder="Nhập mã 6 số phòng khác..."
            placeholderTextColor={glassTheme.text.muted}
            style={styles.joinInput}
          />
          <Pressable
            onPress={() => {
              if (joinInput.length === 6) {
                onJoinRoom(joinInput);
                setJoinInput('');
              }
            }}
            style={[
              styles.joinBtn,
              {
                backgroundColor:
                  joinInput.length === 6 ? accentColor : 'rgba(255,255,255,0.08)',
              },
            ]}
          >
            <Text
              style={[
                styles.joinBtnText,
                {
                  color:
                    joinInput.length === 6
                      ? glassTheme.text.inverse
                      : glassTheme.text.muted,
                },
              ]}
            >
              Ghép nối
            </Text>
          </Pressable>
        </View>
      </GlassPanel>

      {/* 5. Collapsible Device Name & Server Endpoint Configuration */}
      <Pressable
        onPress={() => setShowAdvanced((prev) => !prev)}
        style={styles.advancedToggle}
      >
        <Text style={styles.advancedToggleText}>
          Đổi tên thiết bị & cài đặt máy chủ ({serverHealth?.baseUrl ?? 'localhost:3001'})
        </Text>
        <Ionicons
          name={showAdvanced ? 'chevron-up' : 'chevron-down'}
          size={16}
          color={glassTheme.text.muted}
        />
      </Pressable>

      {showAdvanced && (
        <GlassPanel style={styles.sectionCard}>
          <Text style={styles.fieldLabel}>
            Tên hiển thị của thiết bị này (VD: Loa PC, iPhone 15 Pro Max)
          </Text>
          <View style={styles.joinRow}>
            <TextInput
              value={nameInput}
              onChangeText={setNameInput}
              placeholder="VD: PC Phòng Khách, iPhone 15 Pro Max..."
              placeholderTextColor={glassTheme.text.muted}
              style={styles.joinInput}
            />
            <Pressable
              onPress={() => onRenameDevice(nameInput)}
              style={[styles.joinBtn, { backgroundColor: accentColor }]}
            >
              <Text style={[styles.joinBtnText, { color: glassTheme.text.inverse }]}>
                Lưu tên
              </Text>
            </Pressable>
          </View>

          <Text style={[styles.fieldLabel, { marginTop: 12 }]}>
            Địa chỉ Server tùy chỉnh (để trống = tự nhận diện LAN)
          </Text>
          <View style={styles.joinRow}>
            <TextInput
              value={serverInput}
              onChangeText={setServerInput}
              placeholder="VD: http://192.168.1.10:3001"
              placeholderTextColor={glassTheme.text.muted}
              autoCapitalize="none"
              style={styles.joinInput}
            />
            <Pressable
              onPress={() => onUpdateServerUrl(serverInput.trim() || null)}
              style={[styles.joinBtn, { backgroundColor: accentColor }]}
            >
              <Text style={[styles.joinBtnText, { color: glassTheme.text.inverse }]}>
                Áp dụng
              </Text>
            </Pressable>
          </View>
        </GlassPanel>
      )}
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
    paddingBottom: 28,
  },
  topHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
    gap: 10,
  },
  topHeaderText: {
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
    width: 42,
    height: 42,
    borderRadius: 13,
    backgroundColor: glassTheme.glass.surface,
    borderWidth: 1,
    borderColor: glassTheme.glass.borderStrong,
    alignItems: 'center',
    justifyContent: 'center',
  },
  deckCard: {
    padding: 16,
    marginTop: 8,
    marginBottom: 12,
  },
  deckHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  sectionTitle: {
    color: glassTheme.text.primary,
    fontSize: 14,
    fontWeight: '800',
    marginBottom: 8,
  },
  deckTime: {
    color: glassTheme.text.muted,
    fontSize: 12,
    fontWeight: '700',
  },
  deckTrackTitle: {
    color: glassTheme.text.primary,
    fontSize: 15.5,
    fontWeight: '800',
  },
  deckTrackArtist: {
    color: glassTheme.text.secondary,
    fontSize: 12.5,
    marginTop: 2,
    marginBottom: 14,
  },
  deckButtons: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 16,
  },
  smallPadBtn: {
    width: 46,
    height: 44,
    borderRadius: 12,
    backgroundColor: 'rgba(255,255,255,0.06)',
    borderWidth: 1,
    borderColor: glassTheme.glass.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  seekStepText: {
    color: glassTheme.text.secondary,
    fontSize: 12,
    fontWeight: '800',
  },
  bigPadBtn: {
    width: 58,
    height: 58,
    borderRadius: 29,
    alignItems: 'center',
    justifyContent: 'center',
  },
  volHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  volLabel: {
    color: glassTheme.text.secondary,
    fontSize: 12,
    fontWeight: '700',
  },
  modeIconsRow: {
    flexDirection: 'row',
    gap: 10,
  },
  miniToggle: {
    padding: 4,
  },
  volPresetRow: {
    flexDirection: 'row',
    gap: 6,
  },
  volChip: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 9,
    backgroundColor: 'rgba(255,255,255,0.05)',
    borderWidth: 1,
    borderColor: glassTheme.glass.border,
    alignItems: 'center',
  },
  volChipText: {
    color: glassTheme.text.secondary,
    fontSize: 11.5,
    fontWeight: '700',
  },
  sectionCard: {
    padding: 14,
    marginBottom: 12,
  },
  lanRoomRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 8,
    borderTopWidth: 1,
    borderTopColor: 'rgba(255,255,255,0.06)',
  },
  lanRoomInfo: {
    flex: 1,
    marginRight: 10,
  },
  lanRoomName: {
    color: glassTheme.text.primary,
    fontSize: 13.5,
    fontWeight: '700',
  },
  lanRoomSub: {
    color: glassTheme.text.secondary,
    fontSize: 11.5,
    marginTop: 2,
  },
  lanJoinBtn: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 9,
  },
  lanJoinText: {
    color: glassTheme.text.inverse,
    fontSize: 12,
    fontWeight: '800',
  },
  pairingCard: {
    padding: 16,
    marginBottom: 12,
    alignItems: 'center',
  },
  pairingHeader: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 10,
  },
  wsBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: 'rgba(6, 8, 15, 0.5)',
  },
  wsDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  wsBadgeText: {
    color: glassTheme.text.primary,
    fontSize: 10.5,
    fontWeight: '800',
    letterSpacing: 0.4,
  },
  newCodeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  newCodeText: {
    color: glassTheme.text.secondary,
    fontSize: 11.5,
    fontWeight: '600',
  },
  codeCaption: {
    color: glassTheme.text.muted,
    fontSize: 10.5,
    fontWeight: '700',
    letterSpacing: 1,
  },
  roomDigits: {
    fontSize: 32,
    fontWeight: '900',
    letterSpacing: 2,
    marginVertical: 4,
  },
  codeHint: {
    color: glassTheme.text.secondary,
    fontSize: 12,
    marginBottom: 14,
    textAlign: 'center',
  },
  joinRow: {
    width: '100%',
    flexDirection: 'row',
    gap: 8,
  },
  joinInput: {
    flex: 1,
    color: glassTheme.text.primary,
    backgroundColor: 'rgba(6, 8, 15, 0.55)',
    borderWidth: 1,
    borderColor: glassTheme.glass.borderStrong,
    borderRadius: 11,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 13.5,
  },
  joinBtn: {
    paddingHorizontal: 15,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  joinBtnText: {
    fontSize: 13,
    fontWeight: '800',
  },
  advancedToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 12,
    paddingHorizontal: 4,
  },
  advancedToggleText: {
    color: glassTheme.text.muted,
    fontSize: 12,
    fontWeight: '600',
  },
  fieldLabel: {
    color: glassTheme.text.secondary,
    fontSize: 12,
    fontWeight: '600',
    marginBottom: 6,
  },
});
