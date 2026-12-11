/**
 * Sub-15ms In-Memory WebSocket Room Hub (Zero-DB Multi-User & Spotify Connect / Jam Sync)
 * - Auto-pairs devices signed into the SAME Google Account (`acct_<16hex>`) across Wi-Fi / 4G
 * - Supports 6-digit Guest Jam invite PINs so friends can join a Host's speaker while keeping
 *   their own private Google Playlists & Discover feed
 * - Isolates OAuth push events per `sessionId` and scopes `/api/rooms` discovery by network group
 */

const os = require('os');
const { WebSocketServer, WebSocket } = require('ws');
const {
  isPersonalAccountRoom,
  sanitizeRoomCode,
  getLibrary,
  saveLibrary,
} = require('./libraryStore');
const { cacheAndReturnTrack } = require('./youtubeEngine');
const {
  sanitizeSessionId,
  getSessionAuthSnapshotSync,
  onAuthStatusChanged,
} = require('./youtubeAccountService');

const rooms = new Map(); // roomCode -> RoomObject
const guestPinToAccountRoom = new Map(); // 6-digit guestPin -> acct_<16hex>

function getLocalHostLanSubnets() {
  const subnets = new Set(['local']);
  const nets = os.networkInterfaces();
  for (const list of Object.values(nets)) {
    for (const iface of list || []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        const parts = iface.address.split('.');
        if (parts.length === 4) {
          subnets.add(`${parts[0]}.${parts[1]}.${parts[2]}`);
        }
      }
    }
  }
  return subnets;
}

function normalizeNetworkGroup(rawIp) {
  const clean = String(rawIp || '')
    .split(',')[0]
    .trim()
    .replace(/^::ffff:/i, '');
  if (!clean || clean === '127.0.0.1' || clean === '::1') {
    return 'local';
  }
  const parts = clean.split('.');
  if (parts.length === 4) {
    const prefix = `${parts[0]}.${parts[1]}.${parts[2]}`;
    if (getLocalHostLanSubnets().has(prefix)) {
      return 'local';
    }
    return prefix;
  }
  return clean;
}

function extractRequestIp(req) {
  const cf = req?.headers?.['cf-connecting-ip'];
  if (typeof cf === 'string' && cf.trim()) return cf.trim();
  const xff = req?.headers?.['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) return xff.split(',')[0].trim();
  return req?.socket?.remoteAddress || '';
}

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
      guestPin: isPersonalAccountRoom(code) ? null : code,
      ownerName: null,
      clients: new Map(),
      playback: createDefaultPlayback(),
    });
  }
  return rooms.get(code);
}

function serializeDevices(room) {
  const byId = new Map();
  for (const [sock, d] of room.clients.entries()) {
    if (sock.readyState !== WebSocket.OPEN) {
      room.clients.delete(sock);
      continue;
    }
    const prev = byId.get(d.deviceId);
    if (!prev || d.connectedAt >= prev.info.connectedAt) {
      if (prev) {
        room.clients.delete(prev.sock);
        try {
          prev.sock.close(1000, 'Superseded by newer connection');
        } catch {
          // Ignore
        }
      }
      byId.set(d.deviceId, { sock, info: d });
    } else {
      room.clients.delete(sock);
      try {
        sock.close(1000, 'Superseded by newer connection');
      } catch {
        // Ignore
      }
    }
  }

  let hasSeenPlayer = false;
  return Array.from(byId.values()).map(({ info }) => {
    let role = info.role;
    if (role === 'player') {
      if (hasSeenPlayer) {
        info.role = 'remote';
        role = 'remote';
      } else {
        hasSeenPlayer = true;
      }
    }
    return {
      deviceId: info.deviceId,
      deviceName: info.deviceName,
      role,
      platform: info.platform,
      connectedAt: info.connectedAt,
      accountName: info.accountName || null,
      isGuest: Boolean(info.isGuest),
    };
  });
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
    // Never delete a Personal Account Room's fixed guestPin -> accountRoom mapping (1 account = 1 permanent room)
    if (!room.playback.currentTrack && !isPersonalAccountRoom(currentCode)) {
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

function resolveJoinTargetRoom(rawRequestedCode, clientAccount, isGuestJoin = false) {
  const trimmed = String(rawRequestedCode || '').trim();
  const onlyDigits = trimmed.replace(/\D/g, '');

  // 0. If user is signed into a Google Account and did NOT explicitly request a Guest room visit,
  // ALWAYS place them straight into their account's single main Personal Room first!
  if (clientAccount?.personalRoomId && !isGuestJoin) {
    return clientAccount.personalRoomId;
  }

  // 1. Check if 6-digit code is a Guest Jam invite PIN for a Personal Account Room
  if (onlyDigits.length === 6 && guestPinToAccountRoom.has(onlyDigits)) {
    const mappedAcctRoom = guestPinToAccountRoom.get(onlyDigits);
    if (mappedAcctRoom) {
      return mappedAcctRoom;
    }
  }

  // 2. Check if user is joining their own Personal Google Account Room
  if (
    (trimmed === 'personal' || trimmed === clientAccount?.personalRoomId) &&
    clientAccount?.personalRoomId
  ) {
    return clientAccount.personalRoomId;
  }

  // 3. Prevent unauthorized direct guessing of someone else's `acct_...` ID without their 6-digit guestPin
  if (isPersonalAccountRoom(trimmed)) {
    if (clientAccount?.personalRoomId === trimmed) {
      return trimmed;
    }
    return sanitizeRoomCode('000000');
  }

  return sanitizeRoomCode(trimmed);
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
        ws.__clientIp = extractRequestIp(request);
        ws.__networkGroup = normalizeNetworkGroup(ws.__clientIp);
        ws.__sessionId = sanitizeSessionId(parsed.searchParams.get('sessionId') || '');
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

      // 2. Join Personal Google Account Room OR 6-Digit Guest Jam Room
      if (msg.type === 'join_room') {
        removeClientFromCurrentRoom(ws);

        if (typeof msg.sessionId === 'string' && msg.sessionId.trim()) {
          ws.__sessionId = sanitizeSessionId(msg.sessionId);
        }

        const authSnap = getSessionAuthSnapshotSync(ws.__sessionId);
        const clientAccount = authSnap?.loggedIn ? authSnap.account : null;
        if (clientAccount?.guestPin && clientAccount?.personalRoomId) {
          guestPinToAccountRoom.set(clientAccount.guestPin, clientAccount.personalRoomId);
        }

        const code = resolveJoinTargetRoom(
          msg.roomCode,
          clientAccount,
          Boolean(msg.isGuestJoin)
        );
        const room = getOrCreateRoom(code);

        const isOwnerOfPersonalRoom = Boolean(
          isPersonalAccountRoom(code) && clientAccount?.personalRoomId === code
        );
        const isGuestInOtherRoom = Boolean(
          (isPersonalAccountRoom(code) && !isOwnerOfPersonalRoom) ||
            (clientAccount?.personalRoomId && code !== clientAccount.personalRoomId)
        );

        if (isOwnerOfPersonalRoom && clientAccount) {
          room.ownerName = clientAccount.name;
          if (clientAccount.guestPin) {
            room.guestPin = clientAccount.guestPin;
            guestPinToAccountRoom.set(clientAccount.guestPin, code);
          }
        }

        const incomingDeviceId = String(msg.deviceId || `dev_${Date.now()}`).slice(0, 48);

        // Evict any stale ghost WebSocket from the SAME deviceId before checking active speaker!
        let sameDeviceWasPlayer = false;
        for (const [existingWs, existingInfo] of room.clients.entries()) {
          if (existingWs !== ws && existingInfo.deviceId === incomingDeviceId) {
            if (existingInfo.role === 'player') sameDeviceWasPlayer = true;
            room.clients.delete(existingWs);
            existingWs.__roomCode = null;
            try {
              existingWs.close(1000, 'Replaced by newer connection');
            } catch {
              // Ignore
            }
          }
        }

        const existingPlayer = Array.from(room.clients.values()).find(
          (d) => d.role === 'player' && d.deviceId !== incomingDeviceId
        );
        const requestedRole =
          msg.role === 'remote' && !sameDeviceWasPlayer ? 'remote' : 'player';
        // Guests joining a host's personal room or devices joining a room with ANOTHER active speaker start as Remote
        const assignedRole =
          (requestedRole === 'player' && existingPlayer) || isGuestInOtherRoom
            ? 'remote'
            : requestedRole;

        const deviceInfo = {
          deviceId: incomingDeviceId,
          deviceName: String(msg.deviceName || 'Thiết bị YoutubeBox').slice(0, 40),
          role: assignedRole,
          platform: String(msg.platform || 'web').slice(0, 16),
          connectedAt: Date.now(),
          accountName: clientAccount?.name || null,
          isGuest: isGuestInOtherRoom,
          networkGroup: ws.__networkGroup || 'local',
        };

        ws.__roomCode = code;
        room.clients.set(ws, deviceInfo);

        sendJson(ws, {
          type: 'room_welcome',
          roomCode: code,
          displayPin: room.guestPin || code,
          isPersonalRoom: isPersonalAccountRoom(code),
          isGuestSession: isGuestInOtherRoom,
          hostAccountName: room.ownerName || null,
          assignedRole,
          activePlayerName: existingPlayer?.deviceName || null,
          devices: serializeDevices(room),
          playback: room.playback,
          // Keep Guest's private local library separate from Host's personal library!
          library: isGuestInOtherRoom ? null : getLibrary(code),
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

      if (msg.type === 'refresh_devices') {
        broadcastToRoom(room, {
          type: 'devices_updated',
          devices: serializeDevices(room),
        });
        sendJson(ws, {
          type: 'playback_synced',
          playback: room.playback,
          fromDeviceId: sender.deviceId,
        });
        return;
      }

      if (msg.type === 'remove_device' && typeof msg.targetDeviceId === 'string') {
        const targetId = msg.targetDeviceId.trim();
        if (!targetId || targetId === sender.deviceId) return;
        for (const [otherWs, otherInfo] of room.clients.entries()) {
          if (otherWs !== ws && otherInfo.deviceId === targetId) {
            sendJson(otherWs, {
              type: 'kicked_from_room',
              byDeviceId: sender.deviceId,
              byDeviceName: sender.deviceName,
            });
            room.clients.delete(otherWs);
            otherWs.__roomCode = null;
            try {
              otherWs.close(4001, 'Removed by user');
            } catch {
              // Ignore
            }
          }
        }
        broadcastToRoom(room, {
          type: 'devices_updated',
          devices: serializeDevices(room),
        });
        return;
      }

      // 3. Role switch ('player' <-> 'remote') or device rename (Enforces Exclusive Single-Speaker Rule)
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

      // 3b. Spotify Connect Style: Select ANY connected device in the room as Active Speaker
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

      // 5. Remote Control Command -> instant <5ms relay to active Player
      if (msg.type === 'remote_command' && msg.command) {
        const cmd = { ...msg.command };
        const actorLabel = sender.accountName || sender.deviceName;

        if (cmd.action === 'PLAY_TRACK' && cmd.track) {
          cmd.track = {
            ...cmd.track,
            addedBy: cmd.track.addedBy || actorLabel,
          };
          room.playback.currentTrack = cmd.track;

          if (cmd.mode === 'playlist' && Array.isArray(cmd.queue) && cmd.queue.length > 0) {
            cmd.queue = cmd.queue.map((t) => ({
              ...t,
              addedBy: t.addedBy || actorLabel,
            }));
            room.playback.queueMode = 'playlist';
            room.playback.queue = cmd.queue;
          } else {
            room.playback.queueMode = 'radio';
            if (Array.isArray(cmd.initialRadioQueue) && cmd.initialRadioQueue.length > 0) {
              cmd.initialRadioQueue = [
                cmd.track,
                ...cmd.initialRadioQueue
                  .filter((t) => t && t.id !== cmd.track.id)
                  .map((t) => ({ ...t, addedBy: t.addedBy || `Gợi ý từ ${actorLabel}` })),
              ];
              room.playback.queue = cmd.initialRadioQueue;
            } else {
              room.playback.queue = [cmd.track];
            }
          }
          registerKnownPlaybackTracks(room.playback);
        } else if (cmd.action === 'QUEUE_ADD' && cmd.track) {
          cmd.track = {
            ...cmd.track,
            addedBy: cmd.track.addedBy || actorLabel,
          };
          if (!room.playback.queue.some((t) => t.id === cmd.track.id)) {
            room.playback.queue = [...room.playback.queue, cmd.track];
          }
          registerKnownPlaybackTracks(room.playback);
        } else if (
          cmd.action === 'SYNC_RADIO_QUEUE' &&
          cmd.seedTrackId &&
          Array.isArray(cmd.tracks)
        ) {
          cmd.tracks = cmd.tracks.map((t) => ({
            ...t,
            addedBy: t.addedBy || `Gợi ý theo ${actorLabel}`,
          }));
          if (
            room.playback.currentTrack?.id === cmd.seedTrackId &&
            room.playback.queueMode === 'radio'
          ) {
            room.playback.queue = [
              room.playback.currentTrack,
              ...cmd.tracks.filter((t) => t.id !== cmd.seedTrackId),
            ];
            registerKnownPlaybackTracks(room.playback);
          }
        }

        let deliveredToPlayer = false;

        for (const [clientWs, info] of room.clients.entries()) {
          if (info.role === 'player' && clientWs.readyState === WebSocket.OPEN) {
            sendJson(clientWs, {
              type: 'execute_command',
              command: cmd,
              fromDeviceId: sender.deviceId,
              fromDeviceName: actorLabel,
            });
            deliveredToPlayer = true;
          }
        }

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

      // 6. Library Sync (Restricted to room owners / non-guest devices so Guests don't overwrite Host library)
      if (msg.type === 'library_sync' && msg.library && !sender.isGuest) {
        const saved = saveLibrary(activeCode, msg.library);
        for (const [clientWs, info] of room.clients.entries()) {
          if (clientWs !== ws && !info.isGuest && clientWs.readyState === WebSocket.OPEN) {
            sendJson(clientWs, {
              type: 'library_synced',
              library: saved,
              fromDeviceId: sender.deviceId,
            });
          }
        }
      }
    });

    ws.on('close', () => {
      removeClientFromCurrentRoom(ws);
    });

    ws.on('error', () => {
      removeClientFromCurrentRoom(ws);
    });
  });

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

  // Send OAuth updates ONLY to WebSocket connections matching that specific user's sessionId!
  const unsubscribeAuth = onAuthStatusChanged((authSnapshot, targetSessionId) => {
    if (
      authSnapshot?.loggedIn &&
      authSnapshot?.account?.guestPin &&
      authSnapshot?.account?.personalRoomId
    ) {
      guestPinToAccountRoom.set(
        authSnapshot.account.guestPin,
        authSnapshot.account.personalRoomId
      );
    }
    const encoded = JSON.stringify({
      type: 'youtube_auth_updated',
      auth: authSnapshot,
    });
    for (const clientWs of wss.clients) {
      if (
        clientWs.readyState === WebSocket.OPEN &&
        (!targetSessionId || clientWs.__sessionId === targetSessionId)
      ) {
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
  // Same-network auto-discovery disabled per user preference (1 Google account = 1 personal room + explicit PIN history)
  return [];
}

module.exports = {
  extractRequestIp,
  attachWebSocketHub,
  getActiveRoomsSummary,
};
