import React from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { EdgeInsets } from 'react-native-safe-area-context';
import {
  AppTab,
  DeviceRole,
  WsConnectionStatus,
} from '../types/music.types';
import { formatRoomCode, glassTheme } from '../theme/glassTheme';
import { GlassPanel } from './GlassPanel';
import { BrandLogo } from './BrandLogo';

interface NavigationShellProps {
  isDesktop: boolean;
  activeTab: AppTab;
  deviceRole: DeviceRole;
  roomCode: string;
  connectedCount: number;
  wsStatus: WsConnectionStatus;
  wsRttMs: number | null;
  safeInsets: EdgeInsets;
  onSelectTab: (tab: AppTab) => void;
  onToggleRole: () => void;
}

const NAV_ITEMS: Array<{
  key: AppTab;
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  iconActive: keyof typeof Ionicons.glyphMap;
}> = [
  {
    key: 'discover',
    label: 'Khám phá',
    icon: 'compass-outline',
    iconActive: 'compass',
  },
  {
    key: 'library',
    label: 'Thư viện',
    icon: 'albums-outline',
    iconActive: 'albums',
  },
  {
    key: 'remote',
    label: 'Remote Hub',
    icon: 'radio-outline',
    iconActive: 'radio',
  },
];

export const DesktopSidebar: React.FC<NavigationShellProps> = ({
  activeTab,
  deviceRole,
  roomCode,
  connectedCount,
  wsStatus,
  wsRttMs,
  onSelectTab,
  onToggleRole,
}) => {
  const accentColor =
    deviceRole === 'remote' ? glassTheme.accent.cyan : glassTheme.accent.emerald;

  return (
    <GlassPanel elevated style={styles.sidebar}>
      <View style={styles.brandRow}>
        <BrandLogo size={40} />
        <View>
          <Text style={styles.brandName}>YoutubeBox</Text>
          <Text style={styles.brandTag}>ZERO-DB • ULTRA-FAST</Text>
        </View>
      </View>

      <View style={styles.navGroup}>
        {NAV_ITEMS.map((item) => {
          const active = activeTab === item.key;
          return (
            <Pressable
              key={item.key}
              onPress={() => onSelectTab(item.key)}
              style={[
                styles.sidebarItem,
                active && {
                  backgroundColor:
                    deviceRole === 'remote'
                      ? glassTheme.accent.cyanSoft
                      : glassTheme.accent.emeraldSoft,
                  borderColor:
                    deviceRole === 'remote'
                      ? glassTheme.accent.cyanBorder
                      : glassTheme.accent.emeraldBorder,
                },
              ]}
            >
              <Ionicons
                name={active ? item.iconActive : item.icon}
                size={20}
                color={active ? accentColor : glassTheme.text.secondary}
              />
              <Text style={[styles.sidebarLabel, active && { color: accentColor }]}>
                {item.label}
              </Text>
              {item.key === 'remote' && connectedCount > 1 && (
                <View style={[styles.countDot, { backgroundColor: accentColor }]}>
                  <Text style={styles.countDotText}>{connectedCount}</Text>
                </View>
              )}
            </Pressable>
          );
        })}
      </View>

      <View style={styles.sidebarFooter}>
        <GlassPanel
          highlightColor={deviceRole === 'remote' ? 'cyan' : 'emerald'}
          style={styles.statusCard}
        >
          <View style={styles.statusTopRow}>
            <View
              style={[
                styles.liveDot,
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
            <Text style={styles.roomLabel}>PHÒNG {formatRoomCode(roomCode)}</Text>
          </View>

          <Text style={styles.latencyText}>
            {wsStatus === 'connected'
              ? `WebSocket • ${wsRttMs ? `${wsRttMs} ms` : '<15 ms'} • ${connectedCount} thiết bị`
              : 'Đang kết nối WebSocket...'}
          </Text>

          <Pressable onPress={onToggleRole} style={styles.quickSwitchBtn}>
            <Ionicons
              name={deviceRole === 'remote' ? 'radio' : 'volume-high'}
              size={14}
              color={accentColor}
            />
            <Text style={[styles.quickSwitchText, { color: accentColor }]}>
              {deviceRole === 'remote' ? 'Đang làm Remote' : 'Đang làm Loa chính'}
            </Text>
          </Pressable>
        </GlassPanel>
      </View>
    </GlassPanel>
  );
};

export const MobileBottomDock: React.FC<NavigationShellProps> = ({
  activeTab,
  deviceRole,
  connectedCount,
  safeInsets,
  onSelectTab,
}) => {
  const accentColor =
    deviceRole === 'remote' ? glassTheme.accent.cyan : glassTheme.accent.emerald;
  const bottomInset = Math.max(
    safeInsets.bottom,
    Platform.OS === 'ios' ? 22 : 10
  );

  return (
    <GlassPanel
      elevated
      style={[styles.bottomDock, { marginBottom: bottomInset }]}
    >
      {NAV_ITEMS.map((item) => {
        const active = activeTab === item.key;
        return (
          <Pressable
            key={item.key}
            onPress={() => onSelectTab(item.key)}
            style={styles.bottomTab}
          >
            <View>
              <Ionicons
                name={active ? item.iconActive : item.icon}
                size={22}
                color={active ? accentColor : glassTheme.text.secondary}
              />
              {item.key === 'remote' && connectedCount > 1 && (
                <View style={[styles.mobileBadge, { backgroundColor: accentColor }]}>
                  <Text style={styles.mobileBadgeText}>{connectedCount}</Text>
                </View>
              )}
            </View>
            <Text style={[styles.bottomLabel, active && { color: accentColor }]}>
              {item.label}
            </Text>
          </Pressable>
        );
      })}
    </GlassPanel>
  );
};

const styles = StyleSheet.create({
  sidebar: {
    width: 248,
    margin: 12,
    padding: 16,
    borderRadius: 22,
    justifyContent: 'space-between',
  },
  brandRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
    marginBottom: 24,
  },
  brandOrb: {
    width: 36,
    height: 36,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  brandName: {
    color: glassTheme.text.primary,
    fontSize: 17,
    fontWeight: '800',
    letterSpacing: -0.3,
  },
  brandTag: {
    color: glassTheme.text.muted,
    fontSize: 9.5,
    fontWeight: '700',
    letterSpacing: 0.7,
  },
  navGroup: {
    flex: 1,
    gap: 6,
  },
  sidebarItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 11,
    paddingHorizontal: 13,
    borderRadius: 13,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  sidebarLabel: {
    flex: 1,
    color: glassTheme.text.secondary,
    fontSize: 14,
    fontWeight: '700',
  },
  countDot: {
    paddingHorizontal: 6,
    paddingVertical: 1.5,
    borderRadius: 10,
  },
  countDotText: {
    color: glassTheme.text.inverse,
    fontSize: 10,
    fontWeight: '800',
  },
  sidebarFooter: {
    marginTop: 16,
  },
  statusCard: {
    padding: 12,
    borderRadius: 14,
  },
  statusTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    marginBottom: 4,
  },
  liveDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  roomLabel: {
    color: glassTheme.text.primary,
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  latencyText: {
    color: glassTheme.text.secondary,
    fontSize: 11,
    marginBottom: 10,
  },
  quickSwitchBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 7,
    borderRadius: 9,
    backgroundColor: 'rgba(6, 8, 15, 0.55)',
  },
  quickSwitchText: {
    fontSize: 11.5,
    fontWeight: '700',
  },
  bottomDock: {
    flexDirection: 'row',
    marginHorizontal: 14,
    minHeight: 58,
    paddingVertical: 8,
    borderRadius: 22,
    borderColor: glassTheme.glass.borderStrong,
  },
  bottomTab: {
    flex: 1,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
  },
  bottomLabel: {
    color: glassTheme.text.secondary,
    fontSize: 11.5,
    fontWeight: '700',
  },
  mobileBadge: {
    position: 'absolute',
    right: -9,
    top: -4,
    minWidth: 16,
    height: 16,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 3,
  },
  mobileBadgeText: {
    color: glassTheme.text.inverse,
    fontSize: 9.5,
    fontWeight: '800',
  },
});
