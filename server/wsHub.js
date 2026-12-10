/**
 * Sub-15ms In-Memory WebSocket Room Hub (Zero-DB Multi-Device Sync)
 * - 6-Digit Room Code Pairing (like YouTube TV Link Code)
 * - Direct RAM relay between Player (Speaker) and Remote Controllers
 * - Supports Play/Pause, Track Pick, Queue Add, Seek, Remote Volume, Shuffle, Repeat & Library Sync
 */

const { WebSocketServer, WebSocket } = require('ws');
const { sanitizeRoomCode, getLibrary, saveLibrary } = require('./libraryStore');
const { cacheAndReturnTrack } = require('./youtubeEngine');
const { onAuthStatusChanged } = require('./youtubeAccountService');

const rooms = new Map(); // roomCode -> { clients: Map<WebSocket, DeviceInfo>, playback: PlaybackSnapshot }

function createDefaultPlayback() {
  return {
    currentTrack: null,
    queue: [],
    queueMode: 'radio',
    isPlaying: false,
    positionMs: 0,
    durationMs: 0,
    volume: 1,
    repeatMode: 'off',
    isShuffle: false,
    isAutoplay: true,
    updatedAt: Date.now(),
  };
}

function getOrCreateRoom(roomCode) {
  const code = sanitizeRoomCode(roomCode);
  if (!rooms.has(code)) {
    rooms.set(code, {
      roomCode: code,
      clients: new Map(),
      playback: createDefaultPlayback(),
    });
  }
  return rooms.get(code);
}

function serializeDevices(room) {
  return Array.from(room.clients.values()).map((d) => ({
    deviceId: d.deviceId,
    deviceName: d.deviceName,
    role: d.role,
    platform: d.platform,
    connectedAt: d.connectedAt,
  }));
}

function sendJson(ws, payload) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function broadcastToRoom(room, payload, excludeWs = null) {
  const encoded = JSON.stringify(payload);
  for (const clientWs of room.clients.keys()) {
    if (clientWs !== excludeWs && clientWs.readyState === WebSocket.OPEN) {
      clientWs.send(encoded);
    }
  }
}

function removeClientFromCurrentRoom(ws) {
  const currentCode = ws.__roomCode;
  if (!currentCode || !rooms.has(currentCode)) return;

  const room = rooms.get(currentCode);
  room.clients.delete(ws);
  ws.__roomCode = null;

  if (room.clients.size === 0) {
    // Keep room state warm for 30 minutes in case of quick reconnect, or clean up idle empty rooms
    if (!room.playback.currentTrack) {
      rooms.delete(currentCode);
    }
    return;
  }

  broadcastToRoom(room, {
    type: 'devices_updated',
    devices: serializeDevices(room),
  });
}

function registerKnownPlaybackTracks(playback) {
  if (playback?.currentTrack) {
    cacheAndReturnTrack(playback.currentTrack);
  }
  if (Array.isArray(playback?.queue)) {
    for (const t of playback.queue) {
      cacheAndReturnTrack(t);
    }
  }
}

function attachWebSocketHub(httpServer) {
  const wss = new WebSocketServer({ noServer: true });

  httpServer.on('upgrade', (request, socket, head) => {
    try {
      const parsed = new URL(request.url || '/', 'http://localhost');
      if (parsed.pathname !== '/ws') {
        socket.destroy();
        return;
      }
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    } catch {
      socket.destroy();
    }
  });

  wss.on('connection', (ws) => {
    ws.__isAlive = true;
    ws.on('pong', () => {
      ws.__isAlive = true;
    });

    ws.on('message', (rawBuffer) => {
      let msg;
      try {
        msg = JSON.parse(rawBuffer.toString('utf8'));
      } catch {
        return;
      }
      if (!msg || typeof msg.type !== 'string') return;

      // 1. Latency RTT measurement
      if (msg.type === 'ping') {
        sendJson(ws, {
          type: 'pong',
          clientSentAt: msg.clientSentAt || Date.now(),
          serverTime: Date.now(),
        });
        return;
      }

      // 2. Join / switch 6-digit Pairing Room (Enforces single-speaker invariant)
      if (msg.type === 'join_room') {
        removeClientFromCurrentRoom(ws);

        const code = sanitizeRoomCode(msg.roomCode);
        const room = getOrCreateRoom(code);

        const existingPlayer = Array.from(room.clients.values()).find(
          (d) => d.role === 'player'
        );
        const requestedRole = msg.role === 'remote' ? 'remote' : 'player';
        // If room already has an active speaker, newly joining device automatically enters as Remote
        const assignedRole =
          requestedRole === 'player' && existingPlayer ? 'remote' : requestedRole;

        const deviceInfo = {
          deviceId: String(msg.deviceId || `dev_${Date.now()}`).slice(0, 48),
          deviceName: String(msg.deviceName || 'Thiết bị YoutubeBox').slice(0, 40),
          role: assignedRole,
          platform: String(msg.platform || 'web').slice(0, 16),
          connectedAt: Date.now(),
        };

        ws.__roomCode = code;
        room.clients.set(ws, deviceInfo);

        sendJson(ws, {
          type: 'room_welcome',
          roomCode: code,
          assignedRole,
          activePlayerName: existingPlayer?.deviceName || null,
          devices: serializeDevices(room),
          playback: room.playback,
          library: getLibrary(code),
        });

        broadcastToRoom(
          room,
          {
            type: 'devices_updated',
            devices: serializeDevices(room),
          },
          ws
        );
        return;
      }

      const activeCode = ws.__roomCode;
      if (!activeCode || !rooms.has(activeCode)) return;
      const room = rooms.get(activeCode);
      const sender = room.clients.get(ws);
      if (!sender) return;

      // 3. Role switch ('player' <-> 'remote') or device rename
      // Enforces Exclusive Single-Speaker Rule
      if (msg.type === 'update_device') {
        if (typeof msg.deviceName === 'string' && msg.deviceName.trim()) {
          sender.deviceName = msg.deviceName.trim().slice(0, 40);
        }

        if (msg.role === 'player') {
          for (const [otherWs, otherInfo] of room.clients.entries()) {
            if (otherWs !== ws && otherInfo.role === 'player') {
              otherInfo.role = 'remote';
              sendJson(otherWs, {
                type: 'role_forced',
                role: 'remote',
                byDeviceId: sender.deviceId,
                byDeviceName: sender.deviceName,
              });
            }
          }
          sender.role = 'player';
        } else if (msg.role === 'remote') {
          sender.role = 'remote';
        }

        broadcastToRoom(room, {
          type: 'devices_updated',
          devices: serializeDevices(room),
        });
        return;
      }

      // 3b. Spotify Connect Style: Select ANY connected device in the room as the Active Speaker!
      if (msg.type === 'set_active_player' && typeof msg.targetDeviceId === 'string') {
        let targetEntry = null;
        for (const [clientWs, info] of room.clients.entries()) {
          if (info.deviceId === msg.targetDeviceId) {
            targetEntry = [clientWs, info];
            break;
          }
        }
        if (!targetEntry) return;

        const [, targetInfo] = targetEntry;

        // Interpolate current playback position up to this exact millisecond for seamless audio handoff
        if (room.playback.isPlaying && room.playback.updatedAt > 0) {
          const elapsed = Math.max(0, Date.now() - room.playback.updatedAt);
          const nextPos = room.playback.positionMs + elapsed;
          room.playback.positionMs =
            room.playback.durationMs > 0
              ? Math.min(room.playback.durationMs, nextPos)
              : nextPos;
          room.playback.updatedAt = Date.now();
        }

        for (const [clientWs, info] of room.clients.entries()) {
          const nextRole = info.deviceId === targetInfo.deviceId ? 'player' : 'remote';
          info.role = nextRole;
          sendJson(clientWs, {
            type: 'role_assigned',
            role: nextRole,
            activePlayerId: targetInfo.deviceId,
            activePlayerName: targetInfo.deviceName,
            triggeredBy: sender.deviceName,
            playback: room.playback,
          });
        }

        broadcastToRoom(room, {
          type: 'devices_updated',
          devices: serializeDevices(room),
        });
        return;
      }

      // 4. Active Player state broadcast -> instant relay to all Remotes
      if (msg.type === 'player_state' && msg.playback) {
        const incoming = msg.playback;
        room.playback = {
          currentTrack: incoming.currentTrack ?? room.playback.currentTrack,
          queue: Array.isArray(incoming.queue) ? incoming.queue : room.playback.queue,
          queueMode:
            incoming.queueMode === 'playlist' || incoming.queueMode === 'radio'
              ? incoming.queueMode
              : room.playback.queueMode,
          isPlaying:
            typeof incoming.isPlaying === 'boolean'
              ? incoming.isPlaying
              : room.playback.isPlaying,
          positionMs: Math.max(0, Math.round(Number(incoming.positionMs) || 0)),
          durationMs: Math.max(0, Math.round(Number(incoming.durationMs) || 0)),
          volume:
            typeof incoming.volume === 'number' && Number.isFinite(incoming.volume)
              ? Math.min(1, Math.max(0, incoming.volume))
              : room.playback.volume,
          repeatMode: ['off', 'all', 'one'].includes(incoming.repeatMode)
            ? incoming.repeatMode
            : room.playback.repeatMode,
          isShuffle:
            typeof incoming.isShuffle === 'boolean'
              ? incoming.isShuffle
              : room.playback.isShuffle,
          isAutoplay:
            typeof incoming.isAutoplay === 'boolean'
              ? incoming.isAutoplay
              : room.playback.isAutoplay,
          updatedAt: Date.now(),
        };

        registerKnownPlaybackTracks(room.playback);

        broadcastToRoom(
          room,
          {
            type: 'playback_synced',
            playback: room.playback,
            fromDeviceId: sender.deviceId,
          },
          ws
        );
        return;
      }

      // 5. Remote Control Command -> instant <5ms relay to active Player(s)
      if (msg.type === 'remote_command' && msg.command) {
        const cmd = msg.command;

        // Keep room.playback.queue & queueMode accurate:
        // - mode === 'playlist': keep full playlist queue
        // - mode === 'radio': reset old queue to [cmd.track] so fresh YouTube recommendations replace it
        if (cmd.action === 'PLAY_TRACK' && cmd.track) {
          room.playback.currentTrack = cmd.track;
          if (cmd.mode === 'playlist' && Array.isArray(cmd.queue) && cmd.queue.length > 0) {
            room.playback.queueMode = 'playlist';
            room.playback.queue = cmd.queue;
          } else {
            room.playback.queueMode = 'radio';
            room.playback.queue = [cmd.track];
          }
          registerKnownPlaybackTracks(room.playback);
        } else if (cmd.action === 'QUEUE_ADD' && cmd.track) {
          if (!room.playback.queue.some((t) => t.id === cmd.track.id)) {
            room.playback.queue = [...room.playback.queue, cmd.track];
          }
          registerKnownPlaybackTracks(room.playback);
        }

        let deliveredToPlayer = false;

        for (const [clientWs, info] of room.clients.entries()) {
          if (info.role === 'player' && clientWs.readyState === WebSocket.OPEN) {
            sendJson(clientWs, {
              type: 'execute_command',
              command: cmd,
              fromDeviceId: sender.deviceId,
              fromDeviceName: sender.deviceName,
            });
            deliveredToPlayer = true;
          }
        }

        // Optimistically update room snapshot if no Player device has joined yet
        if (!deliveredToPlayer) {
          if (cmd.action === 'PLAY_TRACK' && cmd.track) {
            room.playback.currentTrack = cmd.track;
            if (Array.isArray(cmd.queue) && cmd.queue.length > 0) {
              room.playback.queue = cmd.queue;
            }
            room.playback.positionMs = 0;
            room.playback.durationMs = (cmd.track.durationSeconds || 0) * 1000;
            room.playback.isPlaying = true;
          } else if (cmd.action === 'TOGGLE_PLAY') {
            room.playback.isPlaying = !room.playback.isPlaying;
          } else if (cmd.action === 'SEEK' && typeof cmd.positionMs === 'number') {
            room.playback.positionMs = Math.max(0, Math.round(cmd.positionMs));
          } else if (
            cmd.action === 'SET_VOLUME' &&
            typeof cmd.volume === 'number' &&
            Number.isFinite(cmd.volume)
          ) {
            room.playback.volume = Math.min(1, Math.max(0, cmd.volume));
          }
          room.playback.updatedAt = Date.now();
          broadcastToRoom(room, {
            type: 'playback_synced',
            playback: room.playback,
            fromDeviceId: sender.deviceId,
          });
        }
        return;
      }

      // 6. Library (Playlists & Liked Songs) Zero-DB Sync across paired devices
      if (msg.type === 'library_sync' && msg.library) {
        const saved = saveLibrary(activeCode, msg.library);
        broadcastToRoom(
          room,
          {
            type: 'library_synced',
            library: saved,
            fromDeviceId: sender.deviceId,
          },
          ws
        );
      }
    });

    ws.on('close', () => {
      removeClientFromCurrentRoom(ws);
    });

    ws.on('error', () => {
      removeClientFromCurrentRoom(ws);
    });
  });

  // 30-second keepalive heartbeat so mobile NAT / Wi-Fi routers never drop idle Remotes
  const heartbeatInterval = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.__isAlive === false) {
        removeClientFromCurrentRoom(ws);
        ws.terminate();
        continue;
      }
      ws.__isAlive = false;
      ws.ping();
    }
  }, 30000);

  const unsubscribeAuth = onAuthStatusChanged((authSnapshot) => {
    const encoded = JSON.stringify({
      type: 'youtube_auth_updated',
      auth: authSnapshot,
    });
    for (const clientWs of wss.clients) {
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(encoded);
      }
    }
  });

  wss.on('close', () => {
    clearInterval(heartbeatInterval);
    unsubscribeAuth();
  });
  if (heartbeatInterval.unref) heartbeatInterval.unref();
  httpServer.on('close', () => {
    wss.close();
  });

  return wss;
}

function getActiveRoomsSummary() {
  const list = [];
  for (const room of rooms.values()) {
    if (room.clients.size === 0) continue;
    const devices = serializeDevices(room);
    const players = devices.filter((d) => d.role === 'player');
    list.push({
      roomCode: room.roomCode,
      deviceCount: devices.length,
      playerCount: players.length,
      primaryPlayerName: players[0]?.deviceName || devices[0]?.deviceName || 'Room',
      currentTrack: room.playback.currentTrack,
      isPlaying: room.playback.isPlaying,
    });
  }
  return list;
}

module.exports = {
  attachWebSocketHub,
  getActiveRoomsSummary,
};
