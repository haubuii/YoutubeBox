import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const WebSocket = require('ws');
const { createApp } = require('../server/index.js');
const { attachWebSocketHub } = require('../server/wsHub.js');
const { deriveAccountRoomIdentity, sanitizeSessionId } = require('../server/youtubeAccountService.js');
const { sanitizeRoomCode, isPersonalAccountRoom } = require('../server/libraryStore.js');

function waitFor(ws, predicate, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off('message', onMsg);
      reject(new Error('Timed out waiting for WebSocket message'));
    }, timeoutMs);
    function onMsg(raw) {
      const parsed = JSON.parse(raw.toString('utf8'));
      if (predicate(parsed)) {
        clearTimeout(timer);
        ws.off('message', onMsg);
        resolve(parsed);
      }
    }
    ws.on('message', onMsg);
  });
}

test('4. Deterministic Google Account personal room & guest PIN derivation', () => {
  const a1 = deriveAccountRoomIdentity('@Hi_ImPluto');
  const a2 = deriveAccountRoomIdentity('@hi_implUTO ');
  const b = deriveAccountRoomIdentity('@SomeoneElse');

  assert.equal(a1.personalRoomId, a2.personalRoomId, 'Same Google account => same room on every device');
  assert.notEqual(a1.personalRoomId, b.personalRoomId, 'Different accounts => isolated rooms');
  assert.match(a1.personalRoomId, /^acct_[a-f0-9]{16}$/);
  assert.match(a1.guestPin, /^\d{6}$/);
  assert.ok(isPersonalAccountRoom(a1.personalRoomId));
  assert.equal(sanitizeRoomCode(a1.personalRoomId), a1.personalRoomId);
  assert.equal(sanitizeRoomCode('12-34-56'), '123456');
  assert.equal(sanitizeSessionId('bad'), 'anon_default_session');
  assert.equal(sanitizeSessionId('sess_web_abc123xyz'), 'sess_web_abc123xyz');
});

test('5. Multi-user isolation: auth status per session, guessed acct_ rooms blocked, Added-By tags', async (t) => {
  const app = createApp();
  const server = http.createServer(app);
  attachWebSocketHub(server);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  const wsUrl = `ws://127.0.0.1:${port}/ws`;

  const host = new WebSocket(`${wsUrl}?sessionId=sess_test_host_000001`);
  const guest = new WebSocket(`${wsUrl}?sessionId=sess_test_guest_00002`);
  t.after(() => {
    host.terminate();
    guest.terminate();
    server.close();
  });
  await Promise.all([
    new Promise((r) => host.once('open', r)),
    new Promise((r) => guest.once('open', r)),
  ]);

  // Health exposes multi-user + LAN URLs
  const health = await (await fetch(`${base}/api/health`)).json();
  assert.equal(health.multiUser, true);
  assert.ok(Array.isArray(health.lanUrls));

  // A brand-new session is signed out (does not leak someone else's Google account)
  const freshStatus = await (
    await fetch(`${base}/api/auth/youtube/status`, {
      headers: { 'X-YB-Session': 'sess_test_stranger_999' },
    })
  ).json();
  assert.equal(freshStatus.loggedIn, false);
  assert.equal(freshStatus.account, null);

  // Guessing someone else's acct_ room without login is redirected away from it
  const hijackWelcome = waitFor(guest, (m) => m.type === 'room_welcome');
  guest.send(
    JSON.stringify({
      type: 'join_room',
      roomCode: deriveAccountRoomIdentity('@victim').personalRoomId,
      deviceId: 'guest_dev',
      deviceName: 'Guest Phone',
      role: 'remote',
      platform: 'ios',
    })
  );
  const hijack = await hijackWelcome;
  assert.equal(hijack.isPersonalRoom, false);
  assert.notEqual(hijack.roomCode, deriveAccountRoomIdentity('@victim').personalRoomId);

  // Shared 6-digit room: Added-By tag stamped by server on QUEUE_ADD
  const hostWelcome = waitFor(host, (m) => m.type === 'room_welcome');
  host.send(
    JSON.stringify({
      type: 'join_room',
      roomCode: '551122',
      deviceId: 'host_pc',
      deviceName: 'Host PC',
      role: 'player',
      platform: 'web',
    })
  );
  await hostWelcome;

  const guestWelcome2 = waitFor(guest, (m) => m.type === 'room_welcome');
  guest.send(
    JSON.stringify({
      type: 'join_room',
      roomCode: '551122',
      deviceId: 'guest_dev',
      deviceName: 'Guest Phone',
      role: 'player',
      platform: 'ios',
    })
  );
  const gw = await guestWelcome2;
  assert.equal(gw.assignedRole, 'remote', 'Second device auto-becomes remote');

  const exec = waitFor(host, (m) => m.type === 'execute_command' && m.command.action === 'QUEUE_ADD');
  guest.send(
    JSON.stringify({
      type: 'remote_command',
      command: {
        action: 'QUEUE_ADD',
        track: {
          id: 'dQw4w9WgXcQ',
          title: 'Never Gonna Give You Up',
          artist: 'Rick Astley',
          thumbnailUrl: '',
          durationSeconds: 213,
        },
      },
    })
  );
  const received = await exec;
  assert.equal(received.command.track.addedBy, 'Guest Phone');

  // Reconnecting with the SAME deviceId must NOT duplicate devices or self-demote Active Speaker!
  const hostReconnect = new WebSocket(`${wsUrl}?sessionId=sess_test_host_000001`);
  t.after(() => hostReconnect.terminate());
  await new Promise((r) => hostReconnect.once('open', r));
  const reconnWelcome = waitFor(hostReconnect, (m) => m.type === 'room_welcome');
  hostReconnect.send(
    JSON.stringify({
      type: 'join_room',
      roomCode: '551122',
      deviceId: 'host_pc',
      deviceName: 'Host PC',
      role: 'player',
      platform: 'web',
    })
  );
  const rw = await reconnWelcome;
  assert.equal(rw.assignedRole, 'player', 'Same deviceId reconnect keeps player role without muting');
  assert.equal(rw.devices.length, 2, 'Zero duplicate ghost devices on reconnect');

  // Long-press remove_device kicks target device and shrinks device list to 1
  const kickedMsg = waitFor(guest, (m) => m.type === 'kicked_from_room');
  const updatedAfterKick = waitFor(hostReconnect, (m) => m.type === 'devices_updated');
  hostReconnect.send(
    JSON.stringify({
      type: 'remove_device',
      targetDeviceId: 'guest_dev',
    })
  );
  await kickedMsg;
  const afterKick = await updatedAfterKick;
  assert.equal(afterKick.devices.length, 1);

  // Same-network LAN room listing is disabled (only explicit visited PIN history is stored per account)
  const rooms = await (await fetch(`${base}/api/rooms`)).json();
  assert.deepEqual(rooms.rooms, []);

  // Account library stores joinedRooms history and supports removing rooms
  const acctRoom = deriveAccountRoomIdentity('@Hi_ImPluto').personalRoomId;
  const savedLib = await (
    await fetch(`${base}/api/library/${acctRoom}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        library: {
          likedTracks: [],
          playlists: [],
          joinedRooms: [
            { roomPin: '551122', hostName: 'Host PC', lastTrackTitle: null, lastJoinedAt: Date.now() },
          ],
        },
      }),
    })
  ).json();
  assert.equal(savedLib.library.joinedRooms.length, 1);
  assert.equal(savedLib.library.joinedRooms[0].roomPin, '551122');
});
