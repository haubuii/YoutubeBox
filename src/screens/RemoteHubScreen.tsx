import React, { useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import {
  ConnectedDevice,
  DeviceRole,
  JoinedRoomHistoryItem,
  RepeatMode,
  ServerHealthStatus,
  Track,
  WsConnectionStatus,
} from '../types/music.types';
import { CLOUD_SERVER_URL } from '../services/apiService';
import { DeviceIdentity } from '../services/storageService';
import { formatMillis, formatRoomCode, glassTheme } from '../theme/glassTheme';
import { GlassPanel } from '../components/GlassPanel';
import { ConnectDeviceList } from '../components/ConnectDeviceList';

interface RemoteHubScreenProps {
  roomCode: string;
  deviceIdentity: DeviceIdentity;
  deviceRole: DeviceRole;
  connectedDevices: ConnectedDevice[];
  joinedRooms: JoinedRoomHistoryItem[];
  ownAccountPin: string | null;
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
  onRemoveDevice: (targetDeviceId: string, deviceName: string) => void;
  isRefreshing: boolean;
  onJoinRoom: (code: string) => void;
  onRemoveJoinedRoom: (roomPin: string) => void;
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
  isPersonalRoom: boolean;
  isGuestSession: boolean;
  hostAccountName: string | null;
  accountName: string | null;
  onLeaveGuestRoom: () => void;
}

const VOLUME_PRESETS = [0, 0.25, 0.5, 0.75, 1];

export const RemoteHubScreen: React.FC<RemoteHubScreenProps> = ({
  roomCode,
  deviceIdentity,
  deviceRole,
  connectedDevices,
  joinedRooms,
  ownAccountPin,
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
  onRemoveDevice,
  isRefreshing,
  onJoinRoom,
  onRemoveJoinedRoom,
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
  isPersonalRoom,
  isGuestSession,
  hostAccountName,
  accountName,
  onLeaveGuestRoom,
}) => {
  const [joinInput, setJoinInput] = useState<string>('');
  const [nameInput, setNameInput] = useState<string>(deviceIdentity.deviceName);
  const [serverInput, setServerInput] = useState<string>('');
  const [showAdvanced, setShowAdvanced] = useState<boolean>(false);

  const safeVolume = Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : 1;
  const accentColor =
    deviceRole === 'remote' ? glassTheme.accent.cyan : glassTheme.accent.emerald;

  const visibleJoinedRooms = joinedRooms.filter(
    (item) => item.roomPin !== ownAccountPin
  );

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
        <Pressable
          onPress={onRefreshDiscovery}
          disabled={isRefreshing}
          hitSlop={12}
          style={({ pressed }) => [
            styles.refreshBtn,
            pressed && styles.refreshBtnPressed,
            Platform.OS === 'web' && ({ cursor: 'pointer' } as object),
          ]}
        >
          {isRefreshing ? (
            <ActivityIndicator size="small" color={accentColor} />
          ) : (
            <Ionicons name="refresh" size={19} color={glassTheme.text.primary} />
          )}
        </Pressable>
      </View>

      {/* 0. Guest Jam Banner */}
      {isGuestSession && (
        <GlassPanel highlightColor="cyan" style={styles.guestBanner}>
          <Ionicons name="people" size={20} color={glassTheme.accent.cyan} />
          <View style={styles.guestBannerText}>
            <Text style={styles.guestBannerTitle}>
              Đang ở phòng của {hostAccountName || 'chủ phòng'}
            </Text>
            <Text style={styles.guestBannerSub}>
              Hàng chờ dùng chung • Playlist & đề xuất vẫn là của {accountName || 'bạn'}
            </Text>
          </View>
          <Pressable onPress={onLeaveGuestRoom} style={styles.leaveBtn}>
            <Text style={styles.leaveBtnText}>Rời phòng</Text>
          </Pressable>
        </GlassPanel>
      )}

      {/* 1. Spotify Connect Style Device Selector */}
      <ConnectDeviceList
        devices={connectedDevices}
        selfDeviceId={deviceIdentity.deviceId}
        roomCode={roomCode}
        wsRttMs={wsRttMs}
        onSelectDevice={onSelectOutputDevice}
        onRemoveDevice={onRemoveDevice}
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

      {/* 3. 6-Digit Room Pairing Card (1 Account = 1 Fixed Personal Room) */}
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

          {isGuestSession ? (
            <Pressable onPress={onLeaveGuestRoom} style={styles.newCodeBtn}>
              <Ionicons
                name="return-up-back"
                size={15}
                color={glassTheme.accent.emerald}
              />
              <Text style={[styles.newCodeText, { color: glassTheme.accent.emerald }]}>
                Về phòng chính
              </Text>
            </Pressable>
          ) : (
            !isPersonalRoom &&
            !accountName && (
              <Pressable onPress={onRegenerateRoom} style={styles.newCodeBtn}>
                <Ionicons name="shuffle" size={14} color={glassTheme.text.secondary} />
                <Text style={styles.newCodeText}>Đổi mã mới</Text>
              </Pressable>
            )
          )}
        </View>

        <Text style={styles.codeCaption}>
          {isGuestSession
            ? `ĐANG Ở PHÒNG KHÁCH (${hostAccountName || 'MÃ SỐ'})`
            : isPersonalRoom || accountName
            ? `PHÒNG CHÍNH CỦA ${(accountName || 'TÀI KHOẢN').toUpperCase()} • MÃ MỜI KHÁCH`
            : 'MÃ PHÒNG GHÉP ĐÔI 6 SỐ'}
        </Text>
        <Text style={[styles.roomDigits, { color: accentColor }]}>
          {formatRoomCode(roomCode)}
        </Text>
        <Text style={styles.codeHint}>
          {isGuestSession
            ? 'Khi mở lại App hoặc Web, thiết bị sẽ tự động quay về phòng chính của tài khoản Google của bạn.'
            : isPersonalRoom || accountName
            ? `Mỗi tài khoản Google có duy nhất 1 phòng cố định. Mọi thiết bị đăng nhập cùng Google (${accountName || 'bạn'}) tự động vào phòng này khi mở App/Web.`
            : 'Đăng nhập Google ở tab Khám phá để có 1 phòng cố định tự động ghép nối mọi thiết bị của bạn'}
        </Text>

        <View style={styles.joinRow}>
          <TextInput
            value={joinInput}
            onChangeText={(t) => setJoinInput(t.replace(/\D/g, '').slice(0, 6))}
            keyboardType="number-pad"
            maxLength={6}
            placeholder="Nhập mã 6 số để vào phòng người khác..."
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
              Vào phòng
            </Text>
          </Pressable>
        </View>
      </GlassPanel>

      {/* 4. Visited Guest Rooms History (with Rejoin & Delete buttons) */}
      {visibleJoinedRooms.length > 0 && (
        <GlassPanel style={styles.sectionCard}>
          <Text style={styles.sectionTitle}>
            Phòng đã vào bằng mã số ({visibleJoinedRooms.length})
          </Text>
          {visibleJoinedRooms.map((item) => {
            const isCurrentRoom =
              roomCode.replace(/\D/g, '') === item.roomPin &&
              (isGuestSession || !isPersonalRoom);
            return (
              <View key={item.roomPin} style={styles.lanRoomRow}>
                <View style={styles.lanRoomInfo}>
                  <Text numberOfLines={1} style={styles.lanRoomName}>
                    {item.hostName
                      ? `${item.hostName} • Phòng ${formatRoomCode(item.roomPin)}`
                      : `Phòng ${formatRoomCode(item.roomPin)}`}
                  </Text>
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.lanRoomSub,
                      isCurrentRoom && { color: glassTheme.accent.cyan },
                    ]}
                  >
                    {isCurrentRoom
                      ? 'Đang ở trong phòng này'
                      : item.lastTrackTitle
                      ? `Nghe gần nhất: ${item.lastTrackTitle}`
                      : 'Đã lưu trong lịch sử phòng đã vào'}
                  </Text>
                </View>

                <View style={styles.historyActions}>
                  {isCurrentRoom ? (
                    isGuestSession && (
                      <Pressable
                        onPress={onLeaveGuestRoom}
                        style={[
                          styles.lanJoinBtn,
                          {
                            backgroundColor: 'rgba(255,255,255,0.08)',
                            borderWidth: 1,
                            borderColor: glassTheme.glass.borderStrong,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.lanJoinText,
                            { color: glassTheme.text.primary },
                          ]}
                        >
                          Rời phòng
                        </Text>
                      </Pressable>
                    )
                  ) : (
                    <Pressable
                      onPress={() => onJoinRoom(item.roomPin)}
                      style={[
                        styles.lanJoinBtn,
                        { backgroundColor: glassTheme.accent.cyan },
                      ]}
                    >
                      <Text style={styles.lanJoinText}>Vào phòng</Text>
                    </Pressable>
                  )}

                  <Pressable
                    onPress={() => onRemoveJoinedRoom(item.roomPin)}
                    hitSlop={8}
                    style={styles.deleteRoomBtn}
                  >
                    <Ionicons
                      name="trash-outline"
                      size={16}
                      color={glassTheme.accent.rose}
                    />
                  </Pressable>
                </View>
              </View>
            );
          })}
        </GlassPanel>
      )}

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

          {serverHealth?.lanUrls && serverHealth.lanUrls.length > 0 && (
            <>
              <Text style={[styles.fieldLabel, { marginTop: 12 }]}>
                Mở trên thiết bị khác cùng Wi-Fi
              </Text>
              {serverHealth.lanUrls.map((u) => (
                <Text key={u} selectable style={styles.lanUrlText}>
                  {u}
                </Text>
              ))}
            </>
          )}

          <Text style={[styles.fieldLabel, { marginTop: 12 }]}>
            Máy chủ kết nối (Mặc định: Cloud {CLOUD_SERVER_URL})
          </Text>
          <View style={styles.serverPresetRow}>
            <Pressable
              onPress={() => {
                setServerInput('');
                onUpdateServerUrl(CLOUD_SERVER_URL);
              }}
              style={[
                styles.presetChip,
                serverHealth?.baseUrl === CLOUD_SERVER_URL && {
                  borderColor: accentColor,
                  backgroundColor: glassTheme.accent.emeraldSoft,
                },
              ]}
            >
              <Ionicons name="cloud-done" size={14} color={accentColor} />
              <Text style={styles.presetChipText}>Cloud ytb.impluto.cv</Text>
            </Pressable>

            <Pressable
              onPress={() => {
                setServerInput('local');
                onUpdateServerUrl('local');
              }}
              style={[
                styles.presetChip,
                serverHealth?.baseUrl !== CLOUD_SERVER_URL && {
                  borderColor: glassTheme.accent.cyan,
                  backgroundColor: glassTheme.accent.cyanSoft,
                },
              ]}
            >
              <Ionicons name="home" size={14} color={glassTheme.accent.cyan} />
              <Text style={styles.presetChipText}>Local LAN (:3001)</Text>
            </Pressable>
          </View>
          <View style={styles.joinRow}>
            <TextInput
              value={serverInput}
              onChangeText={setServerInput}
              placeholder={`VD: ${CLOUD_SERVER_URL} hoặc http://192.168.1.10:3001`}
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
  guestBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 12,
    marginBottom: 12,
  },
  guestBannerText: {
    flex: 1,
  },
  guestBannerTitle: {
    color: glassTheme.text.primary,
    fontSize: 14,
    fontWeight: '800',
  },
  guestBannerSub: {
    color: glassTheme.text.secondary,
    fontSize: 11.5,
    marginTop: 2,
  },
  leaveBtn: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.08)',
  },
  leaveBtnText: {
    color: glassTheme.accent.rose,
    fontSize: 12,
    fontWeight: '800',
  },
  lanUrlText: {
    color: glassTheme.accent.cyan,
    fontSize: 13,
    fontWeight: '700',
    marginTop: 4,
  },
  serverPresetRow: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 8,
  },
  presetChip: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 9,
    paddingHorizontal: 10,
    borderRadius: 11,
    borderWidth: 1,
    borderColor: glassTheme.glass.borderStrong,
    backgroundColor: 'rgba(255,255,255,0.04)',
  },
  presetChipText: {
    color: glassTheme.text.primary,
    fontSize: 12,
    fontWeight: '700',
  },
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
    width: 44,
    height: 44,
    borderRadius: 13,
    backgroundColor: glassTheme.glass.surface,
    borderWidth: 1,
    borderColor: glassTheme.glass.borderStrong,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 10,
  },
  refreshBtnPressed: {
    opacity: 0.72,
    transform: [{ scale: 0.94 }],
    backgroundColor: 'rgba(255,255,255,0.12)',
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
  historyActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  deleteRoomBtn: {
    width: 36,
    height: 34,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: 'rgba(251, 113, 133, 0.32)',
    backgroundColor: glassTheme.accent.roseSoft,
    alignItems: 'center',
    justifyContent: 'center',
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
