import React, { useState, useRef, useCallback } from 'react';
import {
  Platform,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { StatusBar } from 'expo-status-bar';
import Ionicons from '@expo/vector-icons/Ionicons';
import {
  SafeAreaProvider,
  useSafeAreaInsets,
} from 'react-native-safe-area-context';

import { AppTab, LibraryState } from './src/types/music.types';
import { glassTheme } from './src/theme/glassTheme';
import { useLibrary } from './src/hooks/useLibrary';
import { usePlayerEngine } from './src/hooks/usePlayerEngine';

import { DesktopSidebar, MobileBottomDock } from './src/components/NavigationShell';
import { MiniPlayerBar } from './src/components/MiniPlayerBar';
import { FullPlayerModal, PlayerSubView } from './src/components/FullPlayerModal';
import { GlassPanel } from './src/components/GlassPanel';

import { DiscoverScreen } from './src/screens/DiscoverScreen';
import { LibraryScreen } from './src/screens/LibraryScreen';
import { RemoteHubScreen } from './src/screens/RemoteHubScreen';

function YoutubeBoxShell() {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const isDesktop = width >= 820;
  const isLandscape = width > height;

  const mobileTopSafe = isDesktop
    ? 0
    : Math.max(insets.top, Platform.OS === 'ios' && !isLandscape ? 56 : 12);

  const [activeTab, setActiveTab] = useState<AppTab>('discover');
  const [isFullPlayerOpen, setIsFullPlayerOpen] = useState<boolean>(false);
  const [playerInitialSubView, setPlayerInitialSubView] =
    useState<PlayerSubView>('player');

  const broadcastBridgeRef = useRef<(lib: LibraryState) => void>(() => {});

  const handleLocalLibraryMutation = useCallback((nextLib: LibraryState) => {
    broadcastBridgeRef.current(nextLib);
  }, []);

  const library = useLibrary(handleLocalLibraryMutation);

  const engine = usePlayerEngine(
    (incomingLib, pushBackIfEmpty) => {
      library.applySyncedLibrary(incomingLib, pushBackIfEmpty);
    },
    library.upsertJoinedRoom
  );

  broadcastBridgeRef.current = engine.broadcastLibrary;

  const openFullPlayer = useCallback((view: PlayerSubView = 'player') => {
    setPlayerInitialSubView(view);
    setIsFullPlayerOpen(true);
  }, []);

  return (
    <LinearGradient colors={glassTheme.bg.gradientPrimary} style={styles.root}>
      <View
        style={[
          styles.shell,
          isDesktop
            ? [
                styles.shellDesktop,
                {
                  paddingLeft: insets.left,
                  paddingRight: insets.right,
                },
              ]
            : {
                paddingTop: mobileTopSafe,
                paddingLeft: insets.left,
                paddingRight: insets.right,
              },
        ]}
      >
        {isDesktop && (
          <DesktopSidebar
            isDesktop={isDesktop}
            activeTab={activeTab}
            deviceRole={engine.deviceRole}
            roomCode={engine.displayRoomPin}
            connectedCount={engine.connectedDevices.length}
            wsStatus={engine.wsStatus}
            wsRttMs={engine.wsRttMs}
            safeInsets={insets}
            onSelectTab={setActiveTab}
            onToggleRole={() => setActiveTab('remote')}
          />
        )}

        <View style={styles.mainColumn}>
          {engine.lastRemoteToast && (
            <GlassPanel highlightColor="cyan" style={styles.toastBanner}>
              <Ionicons name="volume-high" size={15} color={glassTheme.accent.cyan} />
              <Text numberOfLines={2} style={styles.toastText}>
                {engine.lastRemoteToast}
              </Text>
            </GlassPanel>
          )}

          {engine.playerError && (
            <GlassPanel style={styles.errorBanner}>
              <Ionicons name="alert-circle" size={17} color={glassTheme.accent.rose} />
              <Text numberOfLines={3} style={styles.errorText}>
                {engine.playerError}
              </Text>
              <Pressable onPress={engine.dismissError} hitSlop={10} style={styles.dismissBtn}>
                <Ionicons name="close" size={19} color={glassTheme.accent.rose} />
              </Pressable>
            </GlassPanel>
          )}

          <View style={styles.screenStage}>
            {activeTab === 'discover' && (
              <DiscoverScreen
                currentTrack={engine.currentTrack}
                isPlaying={engine.isPlaying}
                deviceRole={engine.deviceRole}
                activeSpeakerLabel={engine.activeSpeakerLabel}
                serverHealth={engine.serverHealth}
                youtubeAuth={engine.youtubeAuth}
                playlists={library.playlists}
                isLiked={library.isLiked}
                onPlayTrack={(track, list) => {
                  engine.playTrack(track, list);
                }}
                onQueueAdd={engine.addToQueue}
                onToggleLike={library.toggleLike}
                onAddTrackToPlaylist={library.addTrackToPlaylist}
                onCreatePlaylist={library.createPlaylist}
                onOpenRemoteHub={() => setActiveTab('remote')}
                onStartYoutubeLogin={engine.startYoutubeLogin}
                onRefreshYoutubeAuth={engine.refreshYoutubeAuth}
                onLogoutYoutube={engine.logoutYoutube}
              />
            )}

            {activeTab === 'library' && (
              <LibraryScreen
                likedTracks={library.likedTracks}
                playlists={library.playlists}
                currentTrack={engine.currentTrack}
                isPlaying={engine.isPlaying}
                deviceRole={engine.deviceRole}
                youtubeAuth={engine.youtubeAuth}
                isImporting={library.isImporting}
                libraryError={library.libraryError}
                isLiked={library.isLiked}
                onPlayTrack={(track, list) => {
                  engine.playTrack(track, list);
                }}
                onQueueAdd={engine.addToQueue}
                onToggleLike={library.toggleLike}
                onCreatePlaylist={library.createPlaylist}
                onDeletePlaylist={library.deletePlaylist}
                onRemoveTrackFromPlaylist={library.removeTrackFromPlaylist}
                onImportYoutubePlaylist={library.importYoutubePlaylist}
                onClearError={library.clearLibraryError}
                onStartYoutubeLogin={engine.startYoutubeLogin}
                onRefreshYoutubeAuth={engine.refreshYoutubeAuth}
                onLogoutYoutube={engine.logoutYoutube}
              />
            )}

            {activeTab === 'remote' && (
              <RemoteHubScreen
                roomCode={engine.displayRoomPin}
                deviceIdentity={engine.deviceIdentity}
                deviceRole={engine.deviceRole}
                connectedDevices={engine.connectedDevices}
                joinedRooms={library.joinedRooms}
                ownAccountPin={engine.youtubeAuth.account?.guestPin ?? null}
                wsStatus={engine.wsStatus}
                wsRttMs={engine.wsRttMs}
                serverHealth={engine.serverHealth}
                currentTrack={engine.currentTrack}
                isPlaying={engine.isPlaying}
                positionMs={engine.positionMs}
                durationMs={engine.durationMs}
                volume={engine.volume}
                repeatMode={engine.repeatMode}
                isShuffle={engine.isShuffle}
                onSelectOutputDevice={engine.selectOutputDevice}
                onRemoveDevice={engine.removeConnectedDevice}
                isRefreshing={engine.isRefreshingDiscovery}
                onJoinRoom={engine.joinRoom}
                onRemoveJoinedRoom={(pin) => {
                  library.removeJoinedRoom(pin);
                  if (
                    engine.displayRoomPin.replace(/\D/g, '') === pin &&
                    (engine.isGuestSession || !engine.isPersonalRoom)
                  ) {
                    engine.leaveGuestRoom();
                  }
                }}
                onRegenerateRoom={engine.regenerateRoom}
                onRenameDevice={engine.renameDevice}
                onRefreshDiscovery={engine.refreshDiscovery}
                onUpdateServerUrl={engine.updateServerUrl}
                onTogglePlayPause={engine.togglePlayPause}
                onNext={engine.nextTrack}
                onPrevious={engine.previousTrack}
                onSeek={engine.seekTo}
                onSetVolume={engine.setVolume}
                onToggleShuffle={engine.toggleShuffle}
                onCycleRepeat={engine.cycleRepeatMode}
                isPersonalRoom={engine.isPersonalRoom}
                isGuestSession={engine.isGuestSession}
                hostAccountName={engine.hostAccountName}
                accountName={engine.youtubeAuth.account?.name ?? null}
                onLeaveGuestRoom={engine.leaveGuestRoom}
              />
            )}
          </View>

          {engine.currentTrack && !isFullPlayerOpen && (
            <MiniPlayerBar
              track={engine.currentTrack}
              isPlaying={engine.isPlaying}
              isBuffering={engine.isBuffering}
              positionMs={engine.positionMs}
              durationMs={engine.durationMs}
              deviceRole={engine.deviceRole}
              activeSpeakerLabel={engine.activeSpeakerLabel}
              onOpenFull={() => openFullPlayer('player')}
              onOpenDevices={() => openFullPlayer('devices')}
              onTogglePlayPause={engine.togglePlayPause}
              onNext={engine.nextTrack}
            />
          )}

          {!isDesktop && (
            <MobileBottomDock
              isDesktop={isDesktop}
              activeTab={activeTab}
              deviceRole={engine.deviceRole}
              roomCode={engine.displayRoomPin}
              connectedCount={engine.connectedDevices.length}
              wsStatus={engine.wsStatus}
              wsRttMs={engine.wsRttMs}
              safeInsets={insets}
              onSelectTab={setActiveTab}
              onToggleRole={() => setActiveTab('remote')}
            />
          )}
        </View>
      </View>

      <FullPlayerModal
        visible={isFullPlayerOpen}
        initialSubView={playerInitialSubView}
        track={engine.currentTrack}
        queue={engine.queue}
        queueMode={engine.queueMode}
        isRefreshingQueue={engine.isRefreshingQueue}
        isPlaying={engine.isPlaying}
        isBuffering={engine.isBuffering}
        positionMs={engine.positionMs}
        durationMs={engine.durationMs}
        volume={engine.volume}
        repeatMode={engine.repeatMode}
        isShuffle={engine.isShuffle}
        isAutoplay={engine.isAutoplay}
        isLiked={engine.currentTrack ? library.isLiked(engine.currentTrack.id) : false}
        deviceRole={engine.deviceRole}
        selfDeviceId={engine.deviceIdentity.deviceId}
        activeSpeakerLabel={engine.activeSpeakerLabel}
        connectedDevices={engine.connectedDevices}
        roomCode={engine.displayRoomPin}
        wsRttMs={engine.wsRttMs}
        safeInsets={insets}
        onClose={() => setIsFullPlayerOpen(false)}
        onTogglePlayPause={engine.togglePlayPause}
        onNext={engine.nextTrack}
        onPrevious={engine.previousTrack}
        onSeek={engine.seekTo}
        onSetVolume={engine.setVolume}
        onToggleShuffle={engine.toggleShuffle}
        onCycleRepeat={engine.cycleRepeatMode}
        onToggleAutoplay={engine.toggleAutoplay}
        onToggleLike={() => {
          if (engine.currentTrack) library.toggleLike(engine.currentTrack);
        }}
        onSelectOutputDevice={engine.selectOutputDevice}
        onRemoveDevice={engine.removeConnectedDevice}
        onPlayQueueTrack={(track) => engine.playFromQueue(track)}
        onRemoveFromQueue={engine.removeFromQueue}
        onOpenRemoteHub={() => {
          setIsFullPlayerOpen(false);
          setActiveTab('remote');
        }}
      />

      <StatusBar style="light" />
    </LinearGradient>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <YoutubeBoxShell />
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: glassTheme.bg.canvas,
  },
  shell: {
    flex: 1,
  },
  shellDesktop: {
    flexDirection: 'row',
  },
  mainColumn: {
    flex: 1,
  },
  screenStage: {
    flex: 1,
  },
  toastBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 16,
    marginTop: 8,
    paddingHorizontal: 13,
    paddingVertical: 9,
    borderRadius: 13,
  },
  toastText: {
    flex: 1,
    color: glassTheme.accent.cyan,
    fontSize: 12.5,
    fontWeight: '700',
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 16,
    marginTop: 8,
    paddingHorizontal: 13,
    paddingVertical: 10,
    borderRadius: 13,
    backgroundColor: glassTheme.accent.roseSoft,
    borderColor: 'rgba(251, 113, 133, 0.35)',
  },
  errorText: {
    flex: 1,
    color: glassTheme.accent.rose,
    fontSize: 12.5,
  },
  dismissBtn: {
    padding: 4,
  },
});
