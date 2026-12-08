# Huddlr

Browser-based video conferencing. Audio and video go through [LiveKit](https://livekit.io) (an SFU media server); accounts, meetings, host controls and chat run on Huddlr's own server. This is a monorepo with npm workspaces:

| Folder    | Stack                                                       |
| --------- | ----------------------------------------------------------- |
| `client/` | React 19, TypeScript, Vite, Tailwind CSS v4, React Router, livekit-client |
| `server/` | Node.js, Express 5, TypeScript, Socket.IO, Prisma (SQLite in development, PostgreSQL in production), JWT auth, zod, helmet, livekit-server-sdk |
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

On Windows PowerShell, use `Copy-Item` in place of `cp`. Then add your LiveKit keys to `server/.env` (see [LiveKit](#livekit)) and set `JWT_SECRET` to a long random value:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

The database is a SQLite file (`server/prisma/dev.db`, not committed). `npm run dev` creates it and applies migrations automatically.

### Environment variables

All server settings are validated at startup (`server/src/config.ts`); a bad value stops the server with a clear message. `server/.env.example` lists them all with comments.

**server/.env**

| Variable | Default | Purpose |
| -------- | ------- | ------- |
| `PORT` | `4000` | Port for Express + Socket.IO. Hosts like Render and Railway set it. |
| `DATABASE_URL` | `file:./prisma/dev.db` | SQLite file in development. A `postgresql://` URL switches to PostgreSQL, which production requires. |
| `JWT_SECRET` | none | Signs session cookies. At least 32 random characters; required in production. Without one, development uses a random secret and everyone is logged out on restart. |
| `CLIENT_ORIGINS` | `http://localhost:5173` in development | Comma-separated web origins allowed to call the API and open sockets (CORS). Not needed when the server serves the client. Must be `https://` in production. `CLIENT_URL` (one origin) still works. |
| `SERVE_CLIENT` | unset | Folder of the built client (`client/dist`) to serve from this server: app and API on one origin. The Docker image sets it. |
| `TRUST_PROXY` | `1` in production | Proxies in front of the server, so rate limits see real client IPs. Use `2` when the API is proxied through Vercel or Netlify. |
| `LIVEKIT_URL` | none | Your LiveKit server's WebSocket URL, e.g. `wss://huddlr-abc123.livekit.cloud`. Required in production (and must be `wss://`). See [LiveKit](#livekit). |
| `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` | none | The LiveKit project's API key pair. The server signs join tokens with them; they never reach the browser. Without all three, development still runs meetings, but with no audio or video. |

**client/.env** (build-time; all optional)

| Variable | Default | Purpose |
| -------- | ------- | ------- |
| `VITE_API_URL` | same origin | API base URL, if the API is on another origin and not proxied. |
| `VITE_SOCKET_URL` | `VITE_API_URL` | Socket.IO server URL. Set it when the client is on Vercel/Netlify and the server on Render/Railway. |
| `DEV_SERVER_PROXY` | `http://localhost:4000` | Development only: where Vite proxies `/api` and `/socket.io`. |

In development, Vite proxies `/api`, `/health` and `/socket.io` to the server, so the app and API share an origin, just as in production.

## Run

```bash
npm run dev
```

This starts both apps with `concurrently`:

- Client: http://localhost:5173
- Server: http://localhost:4000 (health check at `/health`)

Open the client and check the browser console. You should see `connected <socket id>`, and the header shows a green "Connected" dot. The server logs `media: LiveKit at wss://...` at startup and `[socket] connected <id>` for each browser.

## Routes

- `/`: home. Signed-in users get **New meeting**, which creates a meeting with a short code (e.g. `kfp-twzq-mhd`) and makes them its host; tick **Use a waiting room** to start with one. **Join with code** accepts a code or a full invite link and works for everyone.
- `/signup`, `/login`: create an account or log in. The header shows who's signed in, with **Log out**.
- `/room/:id`: checks the meeting exists (and hasn't ended), then opens a **lobby**, then the meeting.

## Trying a call

1. Run `npm run dev` and open http://localhost:5173 in Chrome, Edge or Firefox.
2. **Sign up**, click **New meeting** and allow camera and mic access.
3. In the lobby, check your preview and the mic meter, pick a camera, mic and speaker, and enter your name (it's remembered for next time). Mute or turn off your camera here if you want to join that way.
4. Click **Join now**, open **People** and click **Copy invite link**, then open the link in a private window (so you join as a guest rather than as yourself).

In the meeting, **Settings** switches camera, mic or speaker live without dropping the call. Rooms hold **two people** for now; a third visitor sees "This meeting is full". **Leave** stops your camera and mic, closes the connection and returns home.

### In the meeting

- **Present** shares a screen, window or tab. It goes into a large spotlight for everyone, and the camera tiles move to a side strip. Only one person can present at a time; the others see who is presenting and their Present button is disabled until that person stops. Stop with **Stop presenting** or the browser's own "Stop sharing" bar. Your camera keeps running alongside the screen.
- **Chat** opens a side panel. Messages show the sender and time, links are clickable, **Enter** sends and **Shift+Enter** adds a new line. A red badge counts messages that arrived while the panel was closed. Chat lasts as long as the room (the last 200 messages); someone who joins late sees the earlier messages.
- **People** lists everyone with their mic and camera status and who is presenting.
- **Raise hand** puts a hand on your tile and in the People list. Raised hands are listed first, in the order they went up.
- The person talking gets a highlighted tile. The highlight is debounced, so short noises and quick back-and-forth don't make it flicker.

### Accounts and host controls

Only signed-in users can create meetings; guests join from a link with just a name. Sessions are a JWT in an httpOnly, `SameSite=Lax` cookie (7 days). Passwords are hashed with bcrypt (`bcryptjs`, cost 12).

The person who created a meeting is its **host** whenever they're in it. Everything below is checked on the server, so a participant who isn't the host can't do it even by sending socket messages directly. In the **People** panel the host can:

- **Mute** someone. Their mic turns off and they're told; they can unmute themselves.
- **Remove** someone. A signed-in account can't come back while the meeting is active. A guest only can't rejoin from the same connection, so lock the meeting if they keep coming back.
- **Lock** the meeting so no one new can join (the creator can always get back in).
- Turn on the **waiting room**, then **Admit** or **Deny** each person. The People button shows how many are waiting. Turning the waiting room off lets everyone waiting in.
- **End the meeting for everyone.** Its link then says it has ended.

If the host leaves, the person who has been in the meeting longest becomes host and is told so (they may be a guest). When the creator comes back, they take the host role back. If nobody is hosting, people can still join, and anyone in the waiting room waits until the host arrives. Lock and waiting-room settings and the chat history are saved in the database, so they survive everyone leaving and coming back.

Mute relies on the participant's own app: the server tells them to mute and shows them muted to everyone, but it can't stop a modified client from sending audio. Remove and End do cut people off: the server also removes them from the LiveKit room (or closes the room), so their media stops at once, and they get no new LiveKit token.

If the camera or mic can't start, the lobby explains why (access blocked, nothing plugged in, or in use by another app) and offers **Try again**. Plugging a device in is picked up automatically, and if the device in use is unplugged mid-call the app falls back to another one.

> Browsers only allow camera access on `https://` or `localhost`, so calling another device on your network needs HTTPS. Speaker selection needs `setSinkId` (Chrome and Edge; recent Firefox). Elsewhere sound plays through the system default.

## How it works

| File | Role |
| ---- | ---- |
| `client/src/hooks/useLocalMedia.ts` | Owns the camera and mic from the lobby into the meeting: device selection (saved in localStorage), mute and camera-off, error classification, recovery when devices are unplugged or plugged in. |
| `client/src/hooks/useMediaDevices.ts` | Lists cameras, mics and speakers and refreshes on `devicechange`. |
| `client/src/hooks/useCall.ts` | The call: joins the meeting on our server, then connects to the LiveKit room with the token it gets back. Publishes the mic, camera and screen tracks from `useLocalMedia` / `useScreenShare` (switching devices is a `replaceTrack`, with no renegotiation), turns remote participants' tracks into streams for the tiles, tracks connection state and quality, and handles reconnects. |
| `server/src/livekit.ts` | Signs LiveKit join tokens, and removes people from (or closes) LiveKit rooms when they leave, are removed or the meeting ends. |
| `client/src/hooks/useScreenShare.ts` | `getDisplayMedia`, claiming the presenter slot from the server first, and handling the browser's own stop button. |
| `client/src/hooks/useChat.ts` | Chat history and new messages, plus the unread count. |
| `client/src/hooks/useActiveSpeaker.ts` | Samples every audio track (`client/src/lib/audioLevel.ts`) and picks the active speaker, with hold and release times so it doesn't flicker. |
| `client/src/pages/Meeting.tsx` | The meeting screen: grid or spotlight layout, controls, and the Chat and People panels. |
| `client/src/components/MicLevelMeter.tsx` | Mic level from a Web Audio `AnalyserNode`. |
| `server/src/signaling.ts` | Socket.IO: meeting membership, presence, host controls, chat and the LiveKit tokens. Client types are mirrored in `client/src/lib/signaling.ts`; keep them in sync. |
| `server/src/auth.ts` | Register, login, logout and `/me`; password hashing; the session cookie; reading the user from a cookie (also used to identify sockets). |
| `server/src/meetings.ts` | Creating meetings and looking them up by code. |
| `server/prisma/schema.prisma` | Database models: `User`, `Meeting`, `ChatMessage`. Change it, then run `npm run db:migrate -w server -- --name <change>`. |
| `client/src/lib/auth.tsx` | Session state for the app; reconnects the socket when you log in or out. |
| `client/src/components/HostControls.tsx` | The host's lock, waiting room and end-meeting controls. |

HTTP API (all JSON, under `/api`):

| Route | Purpose |
| ----- | ------- |
| `POST /auth/register` | `{ name, email, password }`. Creates the account and logs in. |
| `POST /auth/login` | `{ email, password }`. Sets the session cookie. |
| `POST /auth/logout` | Clears the session cookie. |
| `GET /auth/me` | `{ user }`, or `{ user: null }` for guests. |
| `GET /auth/socket-token` | `{ token }`: a 2-minute token the client passes when opening its socket, so the socket server knows who you are even on another domain. `{ token: null }` for guests. |
| `POST /meetings` | Signed in only. `{ waitingRoomEnabled? }` → `{ code }`. |
| `GET /meetings/:code` | `{ code, hostName, ended, isHost }`, or 404. |

Register and login are rate-limited per IP (20 per 10 minutes in production), and meeting creation to 60 an hour. Every request body and socket payload is validated with zod (`server/src/validation.ts`); bad input gets a 400 with `fieldErrors`, or an error ack.

Signaling events:

| Event           | Direction       | Purpose                                                          |
| --------------- | --------------- | ---------------------------------------------------------------- |
| `join-room`     | client → server | Join with your name and mic/camera state. The ack is `joined` (peers, presenter, host, settings, and `media`: the LiveKit URL and a join token), `waiting`, or `rejected` with `not-found`, `ended`, `locked`, `removed`, `room-full` or `invalid-room`. |
| `user-joined`   | server → client | Someone joined (name, mic/camera state). Their media arrives through LiveKit. |
| `media-token`   | client → server | A fresh LiveKit token, for getting back into the LiveKit room after it gave up reconnecting. Only for people in the meeting; others get `null`. |
| `update-state`  | client → server | Your name or mic/camera state changed.                           |
| `peer-updated`  | server → client | A peer's name, mic/camera state or raised hand changed.          |
| `start-share`   | client → server | Ask to present. The ack says yes, or who is already presenting.  |
| `stop-share`    | client → server | Stop presenting.                                                 |
| `share-changed` | server → client | The presenter changed (`sharerId`, or `null` when nobody is).    |
| `set-hand`      | client → server | Raise or lower your hand. The ack returns the server time it went up, used for ordering. |
| `chat-send`     | client → server | Send a message (up to 1000 characters, 10 per 10 seconds).       |
| `chat-message`  | server → client | A new message for everyone in the room, including the sender.   |
| `chat-history`  | client → server | Fetch the room's earlier messages (from the database).           |
| `host:mute`, `host:remove` | client → server | Host only: mute or remove a participant (`peerId`). |
| `host:admit`, `host:deny` | client → server | Host only: let someone in from the waiting room, or turn them away. |
| `host:set-locked`, `host:set-waiting-room` | client → server | Host only: change the meeting's settings. |
| `host:end-meeting` | client → server | Host only: end the meeting for everyone. |
| `host-changed`  | server → client | The host role moved (`hostId`, or `null`).                       |
| `settings-changed` | server → client | The meeting was locked/unlocked or the waiting room switched. |
| `waiting-list`  | server → client | To the host: who is in the waiting room.                          |
| `admitted` / `denied` | server → client | To someone waiting: join again now, or you weren't let in. |
| `muted-by-host` / `removed` / `meeting-ended` | server → client | What the host did to you or the meeting. |

Every host event acks `{ ok: true }` or `{ ok: false, error }`, where `error` is `not-host`, `not-in-room`, `invalid-target` or `failed`.
| `leave-room`    | client → server | Leave without disconnecting the socket.                          |
| `user-left`     | server → client | A peer left or disconnected; drop their connection.              |

The server only relays messages between sockets in the same meeting, and only to people let in (not the waiting room). LiveKit tokens work the same way: only people let in get one. It identifies each socket from its socket token or session cookie when it connects; without one it's a guest. Connections from other sites are refused. Presenter, raised hands and who's waiting live in memory and are forgotten when a meeting empties; leaving also releases the presenter slot and lowers your hand. The room size limit is `MAX_PEERS_PER_ROOM` in `server/src/signaling.ts`.

## Testing

The end-to-end test first checks the server directly: sign-up, login, logout and sessions; who may create meetings; and every host rule over raw Socket.IO. That includes a guest trying each host action (all refused, with nothing changed), host transfer, lock, waiting room, remove, saved chat and ending a meeting. Then it opens Chrome tabs with fake cameras and mics, with the host signed in and guests in a private window. It checks signing up and creating a meeting, the host controls in the UI, logging out and in, and the lobby (preview, mic meter, device pickers, remembered name), the LiveKit tokens (claims, permissions, lifetime, none for the waiting room or after leaving), joining with your choices and receiving each other's audio and video through LiveKit, switching devices mid-call without renegotiating, mute and camera toggles, unplugging and plugging devices, the full-room limit, leaving and rejoining, screen sharing (spotlight, one presenter at a time, the browser's stop button), chat (unread badge, links, auto-scroll), raised hands and their order, the People list, the active-speaker highlight, and the permission-denied, device-in-use and no-camera error states. Reliability checks: the connection-quality indicator, a simulated LiveKit connection drop ("Reconnecting…" on the tile, then recovery), a connection that LiveKit gives up on, rejoined relay-only through TURN (a strict network), a dropped server connection (automatic rejoin and a rebuilt call), and closing a tab.

The test needs the LiveKit variables in `server/.env`, and media goes through LiveKit Cloud, so it also needs a reasonably steady internet connection: on a very unstable one, checks that wait for media can time out.

To test a production build locally, build with a PostgreSQL `DATABASE_URL`, start `node server/dist/index.js` with `NODE_ENV=production`, `SERVE_CLIENT=../client/dist` and a `JWT_SECRET`, then run `E2E_BASE_URL=http://localhost:4000 npm run test:e2e`. The production rate limit allows about one run per 10 minutes. (`npx prisma dev` in `server/` gives you a local PostgreSQL.)

Start the app, then run the test in a second terminal:

```bash
npm run dev
npm run test:e2e
```

It uses the Chrome (or Edge) already installed on your machine; no browser is downloaded. Options:

| Variable       | Default                 | Purpose                                 |
| -------------- | ----------------------- | --------------------------------------- |
| `E2E_BASE_URL` | `http://localhost:5173` | Client to test                          |
| `E2E_SERVER_URL` | `http://localhost:4000` | Server, for the signaling checks       |
| `CHROME_PATH`  | auto-detected           | Chrome, Chromium or Edge executable     |
| `HEADLESS`     | headless                | Set to `0` to watch the browser windows |

It creates throwaway accounts and meetings in your local database each run. It takes a couple of minutes and exits non-zero if any check fails.

## Other scripts

```bash
npm run typecheck   # type-check server and client
npm run build       # build server (server/dist/) and client (client/dist/)
npm start           # production: apply migrations, then start the server
```

Database scripts (in `server/`): `npm run db:migrate -w server` creates a migration after a schema change, `npm run db:deploy -w server` applies migrations (runs before `npm run dev`), `npm run db:studio -w server` opens Prisma Studio to browse the data.

The root `package.json` has an `allowScripts` list: this npm setup only runs install scripts for packages listed there. `better-sqlite3` (native SQLite driver) and Prisma need theirs.

`npm audit` reports a high-severity advisory in `effect`, which the Prisma CLI (`prisma` → `@prisma/config`) pins to an old version. It is only used by the command-line tool, not by the running server, and an npm override can't replace it here because of how Prisma's packages depend on each other. It should go away with a Prisma update.

The root `package.json` overrides `ws` to `^8.23.1` to pick up a security fix that `socket.io-client` doesn't allow yet. `npm ls` lists it as "invalid"; that is expected. Remove the override once `engine.io-client` allows that version.

## Reliability

- **Media through LiveKit.** LiveKit finds a route for each person: UDP where it can, then TCP, then its TURN servers over TLS on port 443, which gets through firewalls that only allow HTTPS. So calls work across mobile data, corporate and hotel networks with no TURN server of our own.
- **LiveKit connection drops.** LiveKit reconnects by itself (first resuming the connection, then a full reconnect). Meanwhile the tiles show "Reconnecting…". If it gives up, the client asks our server for a fresh token (`media-token`) and joins again, with back-off, up to 3 times; then the tiles show "Connection lost".
- **Server connection drops.** The call keeps going through LiveKit while a "Lost touch with the server" notice shows. When Socket.IO reconnects, the client rejoins the meeting and reconnects its media.
- **Connection quality.** Every 2 seconds the stats of what we receive from each participant give the round-trip time to LiveKit and recent packet loss. The tile shows good, fair or poor bars, with the numbers and whether TURN is relaying in the tooltip. Good is under 2% loss and 250 ms; fair is under 8% and 500 ms.
- **Closing the tab.** `pagehide`/`beforeunload` leave the meeting and disconnect from LiveKit, so others see you go at once. Returning to a page from the back/forward cache reloads it.

## Production

What production mode (`NODE_ENV=production`) changes or requires:

- PostgreSQL. The server refuses to start with SQLite. Prisma picks `prisma/postgres/schema.prisma` and its migrations whenever `DATABASE_URL` is a `postgresql://` URL (`server/prisma.config.ts`). After changing `prisma/schema.prisma`, run `npm run db:sync-schema -w server` to copy the models across. Then create migrations for both databases: `npm run db:migrate -w server` for SQLite, and the same command with a PostgreSQL `DATABASE_URL` for Postgres.
- A real `JWT_SECRET`, `https://` client origins, and the three LiveKit variables with a `wss://` URL.
- Secure, httpOnly, SameSite=Lax session cookies.
- helmet security headers, with a strict Content-Security-Policy when serving the client (it allows connections to your LiveKit server); a camera/mic-only Permissions-Policy; tighter rate limits; a request size cap; and a `/health` check that also pings the database.
- The server stops gracefully on SIGTERM.

Browsers only allow the camera and mic on HTTPS (or localhost), so the deployed site must be HTTPS. Render, Railway, Vercel and Netlify all provide HTTPS.

## LiveKit

Huddlr uses LiveKit for audio and video. LiveKit Cloud's free tier is enough to start.

1. Sign up at [cloud.livekit.io](https://cloud.livekit.io) and create a project.
2. Open **Settings → API Keys** and click **Create key**. Copy the **WebSocket URL**, **API Key** and **API Secret** (the secret may not be shown again).
3. Put them in `server/.env` as `LIVEKIT_URL`, `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET`, and in your host's environment variables when you deploy. Restart the server; it logs `media: LiveKit at wss://...`.

You can also run LiveKit yourself (`livekit-server --dev` locally uses `ws://localhost:7880` with key `devkey` and secret `secret`). A self-hosted LiveKit needs its TURN/TLS settings configured to get through strict networks; LiveKit Cloud handles that for you.

How access works:
- People get a LiveKit token only from our server, and only once they're in the meeting (not in the waiting room). The LiveKit room name is the meeting code, and their LiveKit identity is their socket id, so tiles match the server's participant list.
- Tokens let you join that one room and publish and subscribe to audio and video. They can't send data messages or change your own metadata, and they expire after 10 minutes (that only limits joining; a connected call carries on).
- Leaving, being removed or the meeting ending also removes people from the LiveKit room on the server side.

**Check that relaying works** (what a strict network needs): in the browser console run `localStorage.setItem("huddlr:forceRelay", "1")`, then rejoin the meeting. All media now goes through LiveKit's TURN servers, and hovering the signal bars on a tile should say "via TURN relay". Run `localStorage.removeItem("huddlr:forceRelay")` afterwards.

## Deploy

Push the repository to GitHub first (`git remote add origin ...`, then `git push -u origin main`). Choose one setup.

### Option A (recommended): everything on Render

One Docker service serves the app, the API and Socket.IO from a single HTTPS origin, plus a Render PostgreSQL database. Same-origin means no CORS and first-party cookies.

1. In the Render dashboard, choose **New → Blueprint** and pick the repository. Render reads `render.yaml` and creates:
   - the `huddlr` web service, built from the `Dockerfile`;
   - the `huddlr-db` database.

   `DATABASE_URL` is wired up for you, and `JWT_SECRET` is generated.
2. When asked for the unsynced variables, fill in `LIVEKIT_URL`, `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET` (see [LiveKit](#livekit)) and leave `CLIENT_ORIGINS` blank.
3. Wait for the deploy. It runs `prisma migrate deploy`, then starts the server. Open `https://<service>.onrender.com` and check `/health`.

On Render's free plan, the service sleeps after a period with no traffic, and the first visit then takes about a minute. The free database also expires after a time limit. Check Render's current plan limits, and use a paid plan for anything real.

**Railway instead:**
1. Choose **New Project → Deploy from GitHub repo**. Railway builds the `Dockerfile`.
2. Add a **PostgreSQL** database to the project.
3. On the service, set:
   - `DATABASE_URL=${{Postgres.DATABASE_URL}}`
   - `JWT_SECRET` to a random string of 32 or more characters
   - `LIVEKIT_URL`, `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET`
4. Under Networking, generate a domain. Railway sets `PORT` for you.

**Any Docker host:**

```bash
docker build -t huddlr .
docker run -p 4000:4000 -e DATABASE_URL=postgresql://... -e JWT_SECRET=... -e LIVEKIT_URL=wss://... -e LIVEKIT_API_KEY=... -e LIVEKIT_API_SECRET=... huddlr
```

Put it behind an HTTPS reverse proxy.

### Option B: client on Vercel or Netlify, server on Render or Railway

1. Deploy the server as in Option A.
2. Set `CLIENT_ORIGINS` on the server to the client's URL, for example `https://huddlr.vercel.app`.
3. Set `TRUST_PROXY=2` on the server.

The API is proxied through the client's domain, so the session cookie is first-party. Socket.IO connects straight to the server, because Vercel and Netlify can't proxy WebSockets, and it identifies the user with the short-lived socket token.

**Vercel:**
1. Import the repository and set **Root Directory** to `client`.
2. In `client/vercel.json`, replace `YOUR-SERVER.onrender.com` with your server's host.
3. Add the environment variable `VITE_SOCKET_URL=https://<your server>`.
4. Deploy.

**Netlify:**
1. Import the repository. `client/netlify.toml` sets the base directory, build command and redirects.
2. Replace `YOUR-SERVER.onrender.com` in that file.
3. Add `VITE_SOCKET_URL=https://<your server>` in the site's environment variables.
4. Deploy.

### After deploying: the two-network test

1. On a laptop on home Wi-Fi, open the HTTPS URL, sign up and create a meeting.
2. On a phone with Wi-Fi off (mobile data), open the invite link and join.
3. Both should see and hear each other within a few seconds. The signal bars' tooltip shows the round-trip time, the packet loss, and whether TURN is relaying.

If there's no audio or video, check the server's startup log for `media: LiveKit at wss://...`, look for a red "Couldn't connect audio and video" message in the meeting, and make sure the three LiveKit values match your LiveKit project.

