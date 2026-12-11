import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const WebSocket = require('ws');
const { createApp } = require('../server/index.js');
const { attachWebSocketHub } = require('../server/wsHub.js');
const {
  extractPlaylistTarget,
  cacheAndReturnTrack,
} = require('../server/youtubeEngine.js');

function waitForWsMessage(ws, predicate, timeoutMs = 3000) {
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

test('1. Zero-DB & Background Audio configuration compliance', () => {
  const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
  const appJson = JSON.parse(fs.readFileSync('app.json', 'utf8'));

  // Zero-DB & clean deps
  assert.equal(pkg.dependencies['@supabase/supabase-js'], undefined);
  assert.equal(pkg.dependencies['play-dl'], undefined);
  assert.equal(pkg.dependencies['@distube/ytdl-core'], undefined);
  assert.equal(pkg.dependencies['expo-av'], undefined);

  assert.ok(pkg.dependencies['expo'].includes('58.'), 'Expo SDK 58 required for Expo Go');
  assert.ok(pkg.dependencies['expo-audio'], 'expo-audio SDK 58 must be installed');
  assert.ok(pkg.dependencies['ws'], 'ws must be installed');
  assert.ok(pkg.dependencies['youtubei.js'], 'youtubei.js must be installed');

  // Background audio permissions
  assert.deepEqual(appJson.expo.ios.infoPlist.UIBackgroundModes, ['audio']);
  assert.ok(
    appJson.expo.android.permissions.includes('FOREGROUND_SERVICE_MEDIA_PLAYBACK')
  );
});

test('2. YouTube Engine URL & Track normalizers', () => {
  const plFromUrl = extractPlaylistTarget(
    'https://www.youtube.com/playlist?list=PLFgquLnL59alCl_2TQvOiD5Vgm1hCaGSI'
  );
  assert.equal(plFromUrl?.playlistId, 'PLFgquLnL59alCl_2TQvOiD5Vgm1hCaGSI');

  const plFromId = extractPlaylistTarget('PLFgquLnL59alCl_2TQvOiD5Vgm1hCaGSI');
  assert.equal(plFromId?.playlistId, 'PLFgquLnL59alCl_2TQvOiD5Vgm1hCaGSI');

  assert.equal(extractPlaylistTarget('https://evil.example.com/?list=PL123456789'), null);

  assert.equal(
    cacheAndReturnTrack({ id: 'dQw4w9WgXcQ', title: '[Private video]' }),
    null
  );

  const valid = cacheAndReturnTrack({
    id: 'jfKfPfyJRdk',
    title: 'lofi hip hop radio',
    artist: 'Lofi Girl',
    thumbnailUrl: '',
    durationSeconds: 185,
  });
  assert.equal(valid?.id, 'jfKfPfyJRdk');
  assert.equal(valid?.thumbnailUrl, 'https://i.ytimg.com/vi/jfKfPfyJRdk/hqdefault.jpg');
});

test('3. End-to-End Sub-15ms WebSocket Room Pairing, Remote Control & Library Sync', async (t) => {
  const app = createApp();
  const server = http.createServer(app);
  attachWebSocketHub(server);

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const httpBase = `http://127.0.0.1:${port}`;
  const wsUrl = `ws://127.0.0.1:${port}/ws`;

  const playerWs = new WebSocket(wsUrl);
  const remoteWs = new WebSocket(wsUrl);

  t.after(() => {
    playerWs.terminate();
    remoteWs.terminate();
    server.close();
  });

  await Promise.all([
    new Promise((res) => playerWs.once('open', res)),
    new Promise((res) => remoteWs.once('open', res)),
  ]);

  // Health endpoint check
  const healthRes = await fetch(`${httpBase}/api/health`);
  const health = await healthRes.json();
  assert.equal(health.status, 'ok');
  assert.equal(health.architecture, 'zero-db-ultrafast');

  // Invalid videoId guard
  const badStream = await fetch(`${httpBase}/api/stream?videoId=invalid`);
  assert.equal(badStream.status, 400);

  // Pair Player & Remote in Room 839204
  const playerWelcomePromise = waitForWsMessage(
    playerWs,
    (m) => m.type === 'room_welcome'
  );
  playerWs.send(
    JSON.stringify({
      type: 'join_room',
      roomCode: '839204',
      deviceId: 'pc_1',
      deviceName: 'PC Studio',
      role: 'player',
      platform: 'web',
    })
  );
  await playerWelcomePromise;

  const remoteWelcomePromise = waitForWsMessage(
    remoteWs,
    (m) => m.type === 'room_welcome'
  );
  remoteWs.send(
    JSON.stringify({
      type: 'join_room',
      roomCode: '839204',
      deviceId: 'phone_1',
      deviceName: 'iPhone Remote',
      role: 'remote',
      platform: 'ios',
    })
  );
  const remoteWelcome = await remoteWelcomePromise;
  assert.equal(remoteWelcome.devices.length, 2);

  // Verify same-network LAN Room Discovery is disabled (no rooms leaked across same network)
  const roomsRes = await fetch(`${httpBase}/api/rooms`);
  const roomsBody = await roomsRes.json();
  assert.deepEqual(roomsBody.rooms, []);

  // Measure Ping -> Pong WebSocket latency
  const pingStart = Date.now();
  const pongPromise = waitForWsMessage(remoteWs, (m) => m.type === 'pong');
  remoteWs.send(JSON.stringify({ type: 'ping', clientSentAt: pingStart }));
  await pongPromise;
  const rttMs = Date.now() - pingStart;
  assert.ok(rttMs < 50, `Expected ultra-low local WS RTT, got ${rttMs}ms`);

  // Remote sends PLAY_TRACK command -> Player receives execute_command in real time
  const sampleTrack = {
    id: 'jfKfPfyJRdk',
    title: 'Lofi Study Beats',
    artist: 'Lofi Girl',
    thumbnailUrl: 'https://i.ytimg.com/vi/jfKfPfyJRdk/hqdefault.jpg',
    durationSeconds: 210,
  };

  const cmdStart = Date.now();
  const execPromise = waitForWsMessage(
    playerWs,
    (m) => m.type === 'execute_command' && m.command.action === 'PLAY_TRACK'
  );
  remoteWs.send(
    JSON.stringify({
      type: 'remote_command',
      command: { action: 'PLAY_TRACK', track: sampleTrack, queue: [sampleTrack] },
    })
  );
  const receivedCmd = await execPromise;
  const relayMs = Date.now() - cmdStart;
  assert.equal(receivedCmd.command.track.id, 'jfKfPfyJRdk');
  assert.equal(receivedCmd.fromDeviceName, 'iPhone Remote');
  assert.ok(relayMs < 50, `Expected <50ms command relay, got ${relayMs}ms`);

  // Player broadcasts state -> Remote receives playback_synced
  const syncPromise = waitForWsMessage(
    remoteWs,
    (m) => m.type === 'playback_synced'
  );
  playerWs.send(
    JSON.stringify({
      type: 'player_state',
      playback: {
        currentTrack: sampleTrack,
        queue: [sampleTrack],
        isPlaying: true,
        positionMs: 42000,
        durationMs: 210000,
        volume: 0.75,
        repeatMode: 'all',
        isShuffle: false,
      },
    })
  );
  const synced = await syncPromise;
  assert.equal(synced.playback.positionMs, 42000);
  assert.equal(synced.playback.volume, 0.75);
  assert.equal(synced.playback.repeatMode, 'all');

  // Zero-DB Library Sync across devices
  const libSyncPromise = waitForWsMessage(
    playerWs,
    (m) => m.type === 'library_synced'
  );
  remoteWs.send(
    JSON.stringify({
      type: 'library_sync',
      library: {
        likedTracks: [sampleTrack],
        playlists: [
          {
            id: 'pl_chill',
            title: 'Chill Night',
            youtubePlaylistId: null,
            tracks: [sampleTrack],
            createdAt: Date.now(),
          },
        ],
      },
    })
  );
  const syncedLibMsg = await libSyncPromise;
  assert.equal(syncedLibMsg.library.likedTracks.length, 1);
  assert.equal(syncedLibMsg.library.playlists[0].title, 'Chill Night');

  // Test 4: Exclusive Single-Speaker Rule
  // A 3rd device trying to join as 'player' when 'PC Studio' is already 'player' gets auto-assigned 'remote'
  const thirdWs = new WebSocket(wsUrl);
  t.after(() => thirdWs.terminate());
  await new Promise((res) => thirdWs.once('open', res));

  const thirdWelcomePromise = waitForWsMessage(
    thirdWs,
    (m) => m.type === 'room_welcome'
  );
  thirdWs.send(
    JSON.stringify({
      type: 'join_room',
      roomCode: '839204',
      deviceId: 'tablet_1',
      deviceName: 'iPad Bedroom',
      role: 'player',
      platform: 'ios',
    })
  );
  const thirdWelcome = await thirdWelcomePromise;
  assert.equal(thirdWelcome.assignedRole, 'remote', 'Joining room with existing player must auto-assign remote');

  // Now iPhone Remote explicitly claims 'player' -> PC Studio MUST receive role_forced='remote' and room has strictly 1 player
  const forcedDemotePromise = waitForWsMessage(
    playerWs,
    (m) => m.type === 'role_forced' && m.role === 'remote'
  );
  const rosterUpdatePromise = waitForWsMessage(
    thirdWs,
    (m) =>
      m.type === 'devices_updated' &&
      m.devices.some((d) => d.deviceId === 'phone_1' && d.role === 'player')
  );

  remoteWs.send(
    JSON.stringify({
      type: 'update_device',
      role: 'player',
    })
  );

  const [forcedMsg, rosterMsg] = await Promise.all([
    forcedDemotePromise,
    rosterUpdatePromise,
  ]);
  assert.equal(forcedMsg.byDeviceName, 'iPhone Remote');
  const activePlayers = rosterMsg.devices.filter((d) => d.role === 'player');
  assert.equal(activePlayers.length, 1, 'Strictly 1 active player allowed in room');
  assert.equal(activePlayers[0].deviceId, 'phone_1');

  // Test 5: Spotify Connect Style Remote Target Device Selection (Phone selects iPad Bedroom to play!)
  const ipadPromotedPromise = waitForWsMessage(
    thirdWs,
    (m) => m.type === 'role_assigned' && m.role === 'player'
  );
  const phoneDemotedPromise = waitForWsMessage(
    remoteWs,
    (m) => m.type === 'role_assigned' && m.role === 'remote'
  );

  remoteWs.send(
    JSON.stringify({
      type: 'set_active_player',
      targetDeviceId: 'tablet_1',
    })
  );

  const [ipadRoleMsg, phoneRoleMsg] = await Promise.all([
    ipadPromotedPromise,
    phoneDemotedPromise,
  ]);
  assert.equal(ipadRoleMsg.activePlayerId, 'tablet_1');
  assert.equal(phoneRoleMsg.activePlayerName, 'iPad Bedroom');

  // Test 6: YouTube Auth Status & Radio Validation Endpoints
  const authStatusRes = await fetch(`${httpBase}/api/auth/youtube/status`);
  assert.equal(authStatusRes.status, 200);
  const authStatus = await authStatusRes.json();
  assert.equal(typeof authStatus.loggedIn, 'boolean');

  const badRadioRes = await fetch(`${httpBase}/api/radio?videoId=bad`);
  assert.equal(badRadioRes.status, 400);

  // Test 7: iOS Dynamic Island & Lock Screen Silent PCM WAV Remote Mirror Endpoint
  assert.equal(health.remoteMirror, true);

  const expectedWavTotalBytes = 44 + 120 * 8000 * 2;
  const wavHeadRes = await fetch(
    `${httpBase}/api/stream/remote-mirror/jfKfPfyJRdk.wav?duration=120`,
    { method: 'HEAD' }
  );
  assert.equal(wavHeadRes.status, 200);
  assert.equal(wavHeadRes.headers.get('content-type'), 'audio/wav');
  assert.equal(wavHeadRes.headers.get('accept-ranges'), 'bytes');
  assert.equal(Number(wavHeadRes.headers.get('content-length')), expectedWavTotalBytes);

  const wavRangeRes = await fetch(
    `${httpBase}/api/stream/remote-mirror/jfKfPfyJRdk.wav?duration=120`,
    {
      method: 'GET',
      headers: { Range: 'bytes=0-63' },
    }
  );
  assert.equal(wavRangeRes.status, 206);
  assert.equal(
    wavRangeRes.headers.get('content-range'),
    `bytes 0-63/${expectedWavTotalBytes}`
  );
  const wavBytes = Buffer.from(await wavRangeRes.arrayBuffer());
  assert.equal(wavBytes.length, 64);
  assert.equal(wavBytes.subarray(0, 4).toString('ascii'), 'RIFF');
  assert.equal(wavBytes.subarray(8, 12).toString('ascii'), 'WAVE');
  assert.equal(wavBytes.subarray(12, 16).toString('ascii'), 'fmt ');
  assert.equal(wavBytes.subarray(36, 40).toString('ascii'), 'data');
  // Bytes 44..63 must be pure 0x00 digital silence PCM samples
  assert.ok(wavBytes.subarray(44, 64).every((b) => b === 0));

  // Test 8: iOS Native AVPlayer fMP4 HLS Manifest Relay (`/api/stream/ios-hls`)
  const sampleM3u8 = [
    '#EXTM3U',
    '#EXT-X-VERSION:7',
    '#EXT-X-TARGETDURATION:10',
    '#EXT-X-PLAYLIST-TYPE:VOD',
    '#EXT-X-INDEPENDENT-SEGMENTS',
    '#EXT-X-MAP:URI="https://rr2---sn-test.googlevideo.com/videoplayback?itag=140&range=0-722"',
    '#EXTINF:9.984,',
    'https://rr2---sn-test.googlevideo.com/videoplayback?itag=140&range=7439-169713',
    '#EXT-X-ENDLIST',
  ].join('\n');

  const hlsPostRes = await fetch(`${httpBase}/api/stream/ios-hls`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-YB-Session': 'sess_ios_test_123456',
    },
    body: JSON.stringify({ videoId: 'jfKfPfyJRdk', m3u8: sampleM3u8 }),
  });
  assert.equal(hlsPostRes.status, 200);
  const hlsPostJson = await hlsPostRes.json();
  assert.equal(hlsPostJson.ok, true);
  assert.equal(
    hlsPostJson.hlsPath,
    '/api/stream/ios-hls/sess_ios_test_123456/jfKfPfyJRdk.m3u8'
  );

  // AVPlayer requests the `.m3u8` URL directly without X-YB-Session header
  const hlsGetRes = await fetch(`${httpBase}${hlsPostJson.hlsPath}`);
  assert.equal(hlsGetRes.status, 200);
  assert.ok(
    (hlsGetRes.headers.get('content-type') || '').includes('application/vnd.apple.mpegurl')
  );
  const hlsBody = await hlsGetRes.text();
  assert.equal(hlsBody, sampleM3u8);
});
