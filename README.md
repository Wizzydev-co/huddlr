# Huddlr

Browser-based video conferencing. This is a monorepo with npm workspaces:

| Folder    | Stack                                                       |
| --------- | ----------------------------------------------------------- |
| `client/` | React 19, TypeScript, Vite, Tailwind CSS v4, React Router   |
| `server/` | Node.js, Express 5, TypeScript, Socket.IO                   |
| `e2e/`    | End-to-end tests (puppeteer-core driving your installed Chrome) |

## Requirements

- Node.js 20+ (developed on Node 24)
- npm 10+

## Setup

```bash
npm install
cp server/.env.example server/.env
cp client/.env.example client/.env
```

On Windows PowerShell, use `Copy-Item` in place of `cp`.

### Environment variables

**server/.env**

| Variable     | Default                 | Purpose                             |
| ------------ | ----------------------- | ----------------------------------- |
| `PORT`       | `4000`                  | Port for Express + Socket.IO        |
| `CLIENT_URL` | `http://localhost:5173` | Allowed CORS origin (the web client)|

**client/.env**

| Variable          | Default                 | Purpose                  |
| ----------------- | ----------------------- | ------------------------ |
| `VITE_SERVER_URL` | `http://localhost:4000` | Where the client connects |

## Run

```bash
npm run dev
```

This starts both apps with `concurrently`:

- Client: http://localhost:5173
- Server: http://localhost:4000 (health check at `/health`)

Open the client and check the browser console. You should see `connected <socket id>`, and the header shows a green "Connected" dot. The server logs `[socket] connected <id>`.

## Routes

- `/`: home. **New meeting** creates a short room code (e.g. `kfp-twzq-mhd`) and opens the room. **Join with code** accepts a code or a full invite link.
- `/room/:id`: opens a **lobby** first, then the meeting.

## Trying a call

1. Run `npm run dev` and open http://localhost:5173 in Chrome, Edge or Firefox.
2. Click **New meeting** and allow camera and mic access.
3. In the lobby, check your preview and the mic meter, pick a camera, mic and speaker, and enter your name (it's remembered for next time). Mute or turn off your camera here if you want to join that way.
4. Click **Join now**, then **Copy invite link** and open it in a second tab or browser window.

In the meeting, **Settings** switches camera, mic or speaker live without dropping the call. Rooms hold **two people** for now; a third visitor sees "This meeting is full". **Leave** stops your camera and mic, closes the connection and returns home.

If the camera or mic can't start, the lobby explains why (access blocked, nothing plugged in, or in use by another app) and offers **Try again**. Plugging a device in is picked up automatically, and if the device in use is unplugged mid-call the app falls back to another one.

> Browsers only allow camera access on `https://` or `localhost`, so calling another device on your network needs HTTPS. Only a STUN server (`stun.l.google.com:19302`) is configured, so calls across strict NATs or firewalls may fail until a TURN server is added. Speaker selection needs `setSinkId` (Chrome and Edge; recent Firefox). Elsewhere sound plays through the system default.

## How it works

| File | Role |
| ---- | ---- |
| `client/src/hooks/useLocalMedia.ts` | Owns the camera and mic from the lobby into the meeting: device selection (saved in localStorage), mute and camera-off, error classification, recovery when devices are unplugged or plugged in. |
| `client/src/hooks/useMediaDevices.ts` | Lists cameras, mics and speakers and refreshes on `devicechange`. |
| `client/src/hooks/useWebRTC.ts` | One `RTCPeerConnection` per remote peer (ready for a mesh). Each connection always has one audio and one video transceiver, so switching devices or turning the camera on and off is a `replaceTrack` with no renegotiation. |
| `client/src/components/MicLevelMeter.tsx` | Mic level from a Web Audio `AnalyserNode`. |
| `server/src/signaling.ts` | Socket.IO signaling. Client types are mirrored in `client/src/lib/signaling.ts`; keep them in sync. |

Signaling events:

| Event           | Direction       | Purpose                                                          |
| --------------- | --------------- | ---------------------------------------------------------------- |
| `join-room`     | client → server | Join with your name and mic/camera state. The ack lists the peers already there, or `room-full` / `invalid-room`. |
| `user-joined`   | server → client | Someone joined (name, mic/camera state). They will send you an offer. |
| `offer` / `answer` | relayed      | SDP exchange. The newcomer offers to each existing peer.         |
| `ice-candidate` | relayed         | ICE candidates, trickled as they are found.                      |
| `update-state`  | client → server | Your name or mic/camera state changed.                           |
| `peer-updated`  | server → client | A peer's name or mic/camera state changed.                       |
| `leave-room`    | client → server | Leave without disconnecting the socket.                          |
| `user-left`     | server → client | A peer left or disconnected; drop their connection.              |

The server only relays messages between sockets in the same room. The room size limit is `MAX_PEERS_PER_ROOM` in `server/src/signaling.ts`.

## Testing

The end-to-end test opens two (and more) Chrome tabs with fake cameras and mics and checks the whole flow: the lobby (preview, mic meter, device pickers, remembered name), joining with your choices, switching devices mid-call without renegotiating, mute and camera toggles, unplugging and plugging devices, the full-room limit, leaving and rejoining, and the permission-denied, device-in-use and no-camera error states.

Start the app, then run the test in a second terminal:

```bash
npm run dev
npm run test:e2e
```

It uses the Chrome (or Edge) already installed on your machine; no browser is downloaded. Options:

| Variable       | Default                 | Purpose                                 |
| -------------- | ----------------------- | --------------------------------------- |
| `E2E_BASE_URL` | `http://localhost:5173` | Client to test                          |
| `CHROME_PATH`  | auto-detected           | Chrome, Chromium or Edge executable     |
| `HEADLESS`     | headless                | Set to `0` to watch the browser windows |

It takes about a minute and exits non-zero if any check fails.

## Other scripts

```bash
npm run typecheck   # type-check server and client
npm run build       # build server (dist/) and client (client/dist/)
```
