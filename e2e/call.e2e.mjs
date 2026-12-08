/**
 * End-to-end test: accounts, host controls, the lobby, 1-to-1 calls and collaboration.
 *
 * Drives a real Chrome with fake camera/mic devices against the running dev servers.
 * Run `npm run dev` first, then `npm run test:e2e`. Calls go through LiveKit, so server/.env needs
 * LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET, and the machine a steady internet connection.
 *
 * Environment:
 *   E2E_BASE_URL    client URL (default http://localhost:5173)
 *   E2E_SERVER_URL  signaling server URL (default http://localhost:4000)
 *   CHROME_PATH   Chrome/Chromium/Edge executable (auto-detected if unset)
 *   HEADLESS=0    show the browser windows
 */
import { existsSync } from "node:fs";
import puppeteer from "puppeteer-core";
import { io as connectSocket } from "socket.io-client";

const BASE = (process.env.E2E_BASE_URL ?? "http://localhost:5173").replace(/\/$/, "");
const SERVER = (process.env.E2E_SERVER_URL ?? "http://localhost:4000").replace(/\/$/, "");
const CHROME = findChrome();
// device-count=3: Chrome's second fake camera uses a pixel format WebRTC can't encode,
// so the tests switch between fake_device_0 and fake_device_2.
const ARGS = ["--use-fake-device-for-media-stream=device-count=3", "--autoplay-policy=no-user-gesture-required"];
const HEADLESS = process.env.HEADLESS === "0" ? false : "new";

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    process.env.LOCALAPPDATA && `${process.env.LOCALAPPDATA}/Google/Chrome/Application/chrome.exe`,
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean);
  const found = candidates.find((p) => existsSync(p));
  if (!found) {
    console.error("Couldn't find Chrome. Set CHROME_PATH to a Chrome, Chromium or Edge executable.");
    process.exit(2);
  }
  return found;
}

async function assertServerUp() {
  try {
    const res = await fetch(BASE);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  } catch (err) {
    console.error(`The client isn't reachable at ${BASE} (${err.message}). Start it with \`npm run dev\` first.`);
    process.exit(2);
  }
}

const POLL = { polling: 250, timeout: 15000 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Polls an async test until it's true or the time runs out (media through an SFU takes a moment to start). */
async function until(test, timeout = 15000) {
  const end = Date.now() + timeout;
  for (;;) {
    if (await test()) return true;
    if (Date.now() > end) return false;
    await sleep(500);
  }
}
const results = [];
const check = (name, ok, detail = "") => {
  results.push(!!ok);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
};
let room; // created by Alice in the browser

// Instrumentation injected before the app loads: record peer connections, captured tracks,
// renegotiation counters, and switches to simulate device failures.
function instrument() {
  window.__pcs = [];
  window.__tracks = [];
  window.__offers = 0;
  window.__fail = { video: null, audio: null }; // e.g. "NotReadableError"
  window.__hideCams = false;
  const Orig = window.RTCPeerConnection;
  const origOffer = Orig.prototype.createOffer;
  Orig.prototype.createOffer = function (...a) { window.__offers++; return origOffer.apply(this, a); };
  window.RTCPeerConnection = function (...a) { const pc = new Orig(...a); window.__pcs.push(pc); return pc; };
  window.RTCPeerConnection.prototype = Orig.prototype;
  const md = navigator.mediaDevices;
  const gum = md.getUserMedia.bind(md);
  md.getUserMedia = async (c) => {
    for (const k of ["video", "audio"]) {
      if (c[k] && window.__fail[k]) throw new DOMException("simulated", window.__fail[k]);
    }
    const s = await gum(c);
    window.__tracks.push(...s.getTracks());
    return s;
  };
  const enumerate = md.enumerateDevices.bind(md);
  md.enumerateDevices = async () => (await enumerate()).filter((d) => !(window.__hideCams && d.kind === "videoinput"));
}

async function launch(extraArgs = []) {
  return puppeteer.launch({ executablePath: CHROME, headless: HEADLESS, protocolTimeout: 30000, args: [...ARGS, ...extraArgs] });
}
async function newPage(browser, label) {
  const page = await browser.newPage();
  page.on("pageerror", (e) => console.log(`   [${label}] PAGE ERROR ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") console.log(`   [${label}] console.error ${m.text()}`); });
  await page.evaluateOnNewDocument(instrument);
  return page;
}
const text = (page) => page.evaluate(() => document.body.innerText);
const waitText = (page, value) => page.waitForFunction((v) => document.body.innerText.includes(v), POLL, value).then(() => true, () => false);
/** Opens a side panel if it isn't open already. */
async function openPanel(page, label) {
  const button = await page.waitForSelector(`button[aria-label^=${label}]`, POLL);
  if ((await button.evaluate((b) => b.getAttribute("aria-pressed"))) !== "true") {
    await page.bringToFront();
    await button.click();
  }
}
/** Clicks the button with exactly this text inside `scope` (works when other text contains it too). */
const clickButton = (page, scope, label) =>
  page.evaluate((scope, label) => {
    const button = [...document.querySelector(scope).querySelectorAll("button")].find((b) => b.textContent.trim() === label);
    if (!button) throw new Error(`no button "${label}" in ${scope}`);
    button.click();
  }, scope, label);
const allMediaStopped = (page) =>
  page.waitForFunction(() => window.__tracks.every((t) => t.readyState === "ended"), POLL).then(() => true, () => false);
const selectByLabel = (page, kind, label) =>
  page.evaluate((kind, label) => {
    const sel = document.querySelector(`dialog[open] select[data-device-kind=${kind}]`) ?? document.querySelector(`select[data-device-kind=${kind}]`);
    const opt = [...sel.options].find((o) => o.text === label);
    if (!opt) throw new Error(`no option ${label}`);
    sel.value = opt.value;
    sel.dispatchEvent(new Event("change", { bubbles: true }));
    return opt.value;
  }, kind, label);
/** Labels of the live tracks this page is sending to LiveKit, by kind. */
const sending = (page) =>
  page.evaluate(() => {
    const out = { audio: [], video: [] };
    for (const pc of window.__pcs) {
      if (pc.connectionState === "closed") continue;
      for (const sender of pc.getSenders()) {
        if (sender.track?.readyState === "live") out[sender.track.kind].push(sender.track.label);
      }
    }
    return out;
  });
/** What this page receives (across LiveKit's connections): audio bytes and most video frames decoded. */
const inbound = (page) =>
  page.evaluate(async () => {
    const out = { audioBytes: 0, frames: 0 };
    for (const pc of window.__pcs) {
      if (pc.connectionState !== "connected") continue;
      (await pc.getStats()).forEach((r) => {
        if (r.type === "inbound-rtp" && r.kind === "audio") out.audioBytes += r.bytesReceived ?? 0;
        if (r.type === "inbound-rtp" && r.kind === "video") out.frames = Math.max(out.frames, r.framesDecoded ?? 0);
      });
    }
    return out;
  });
/** The camera track being sent (fake cameras are labelled fake_device_N; the screen isn't). */
const cameraSent = (page) =>
  page.evaluate(() => {
    for (const pc of window.__pcs) {
      if (pc.connectionState === "closed") continue;
      for (const sender of pc.getSenders()) {
        const t = sender.track;
        if (t?.kind === "video" && t.readyState === "live" && t.label.startsWith("fake_device")) return t.label;
      }
    }
    return null;
  });

await assertServerUp();
console.log(`Testing ${BASE} with ${CHROME}
`);


// ---------- HTTP and socket helpers ----------
const stamp = Date.now().toString(36);
const emailFor = (who) => `${who}-${stamp}@e2e.test`;
const PASSWORD = "correct horse battery";

async function http(path, { method = "GET", body, cookie } = {}) {
  const res = await fetch(`${SERVER}${path}`, {
    method,
    headers: { ...(body ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const setCookie = res.headers.getSetCookie?.() ?? [];
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  return { status: res.status, data, setCookie, cookie: setCookie[0]?.split(";")[0] ?? null };
}
const registerUser = async (who, name) => {
  const res = await http("/api/auth/register", { method: "POST", body: { name, email: emailFor(who), password: PASSWORD } });
  if (res.status !== 201) throw new Error(`register ${who} failed: ${res.status} ${JSON.stringify(res.data)}`);
  return { ...res.data.user, cookie: res.cookie };
};
const createMeeting = async (cookie, body = {}) => (await http("/api/meetings", { method: "POST", body, cookie })).data.code;

/** A raw Socket.IO client (signed in when given a cookie) that records every event it receives. */
function openSocket(cookie) {
  return new Promise((resolve, reject) => {
    const s = connectSocket(SERVER, { transports: ["websocket"], forceNew: true, extraHeaders: cookie ? { cookie } : {} });
    s.log = [];
    s.onAny((event, ...args) => s.log.push({ event, args }));
    s.once("connect", () => resolve(s));
    s.once("connect_error", reject);
  });
}
const ask = (s, event, ...args) => new Promise((resolve) => s.emit(event, ...args, resolve));
/** Resolves with the event's first argument (or true), or null after a timeout. */
const nextEvent = (s, event, ms = 3000) =>
  new Promise((resolve) => {
    const timer = setTimeout(() => { s.off(event, handler); resolve(null); }, ms);
    const handler = (arg) => { clearTimeout(timer); resolve(arg ?? true); };
    s.once(event, handler);
  });
const got = (s, event) => s.log.some((e) => e.event === event);
const joinAs = (s, roomId, name) => ask(s, "join-room", { roomId, name, audioEnabled: true, videoEnabled: true });

// ---------- Accounts, meetings and host rules, checked over HTTP and raw Socket.IO ----------
async function serverChecks() {
  // --- Auth ---
  const reg = await http("/api/auth/register", { method: "POST", body: { name: "Hana Host", email: emailFor("hana"), password: PASSWORD } });
  const sessionCookie = reg.setCookie[0] ?? "";
  check("Auth: register creates the account and sets a session cookie", reg.status === 201 && reg.data.user.name === "Hana Host" && !!reg.cookie);
  check("Auth: the session cookie is httpOnly and SameSite=Lax", /HttpOnly/i.test(sessionCookie) && /SameSite=Lax/i.test(sessionCookie), sessionCookie.replace(/=[^;]+/, "=…"));
  check("Auth: the password hash is never sent", !JSON.stringify(reg.data).includes("passwordHash"));
  const hana = { ...reg.data.user, cookie: reg.cookie };

  const me = await http("/api/auth/me", { cookie: hana.cookie });
  const meGuest = await http("/api/auth/me");
  const tampered = await http("/api/auth/me", { cookie: hana.cookie.slice(0, -4) + "AAAA" });
  check("Auth: /me returns the user with a session, and no user without or with a forged one",
    me.status === 200 && me.data.user.id === hana.id && meGuest.data.user === null && tampered.data.user === null);

  const dup = await http("/api/auth/register", { method: "POST", body: { name: "Copy", email: emailFor("hana").toUpperCase(), password: PASSWORD } });
  const weak = await http("/api/auth/register", { method: "POST", body: { name: "Weak", email: emailFor("weak"), password: "short" } });
  check("Auth: duplicate email (any case) and short passwords are refused", dup.status === 409 && weak.status === 400 && !!weak.data.fieldErrors.password);

  const wrong = await http("/api/auth/login", { method: "POST", body: { email: emailFor("hana"), password: "wrong password" } });
  const unknown = await http("/api/auth/login", { method: "POST", body: { email: emailFor("nobody"), password: PASSWORD } });
  const login = await http("/api/auth/login", { method: "POST", body: { email: emailFor("hana"), password: PASSWORD } });
  check("Auth: login checks the password and gives the same error for unknown emails",
    wrong.status === 401 && unknown.status === 401 && wrong.data.error === unknown.data.error && login.status === 200 && !!login.cookie);
  const logout = await http("/api/auth/logout", { method: "POST", cookie: login.cookie });
  check("Auth: logout clears the cookie", logout.status === 204 && /huddlr_session=;/.test(logout.setCookie[0] ?? ""));

  // --- Meetings ---
  const guestCreate = await http("/api/meetings", { method: "POST", body: {} });
  const code = await createMeeting(hana.cookie);
  const details = await http(`/api/meetings/${code}`, { cookie: hana.cookie });
  const missing = await http("/api/meetings/no-such-meeting");
  check("Meetings: guests can't create meetings; signed-in users can", guestCreate.status === 401 && /^[a-z]{3}-[a-z]{4}-[a-z]{3}$/.test(code ?? ""), code);
  check("Meetings: lookup shows the host, and 404 for unknown codes", details.data?.hostName === "Hana Host" && details.data.isHost && !details.data.ended && missing.status === 404);

  const ursula = await registerUser("ursula", "Ursula User"); // signed in, but not this meeting's host
  const sockets = [];
  const open = async (cookie) => { const s = await openSocket(cookie); sockets.push(s); return s; };
  try {
    const unknownJoin = await joinAs(await open(), "no-such-meeting", "Ghost");
    check("Socket: joining a meeting that doesn't exist is refused", unknownJoin.status === "rejected" && unknownJoin.error === "not-found");

    // --- Host + guest ---
    const h = await open(hana.cookie);
    const g1 = await open();
    const hJoin = await joinAs(h, code, "Hana");
    const g1Join = await joinAs(g1, code, "Gus");
    check("Socket: the meeting's creator is the host", hJoin.status === "joined" && hJoin.hostId === h.id);
    check("Socket: guests can join with just a name and see who hosts", g1Join.status === "joined" && g1Join.hostId === h.id && g1Join.peers[0]?.signedIn === true);
    // A forged cookie doesn't stop you connecting; you're simply a guest.
    const side = await createMeeting(hana.cookie);
    const hSide = await open(hana.cookie);
    await joinAs(hSide, side, "Hana");
    const forged = await open("huddlr_session=not.a.jwt");
    const seenAs = nextEvent(hSide, "user-joined");
    const forgedJoin = await joinAs(forged, side, "Forger");
    check("Socket: a forged session cookie just means guest", forgedJoin.status === "joined" && (await seenAs)?.signedIn === false);
    hSide.disconnect();
    forged.disconnect();

    // Socket tokens: how a client on another site (no cookie) identifies the user.
    const tokenRes = await http("/api/auth/socket-token", { cookie: hana.cookie });
    const guestToken = await http("/api/auth/socket-token");
    check("Socket token: signed-in users get one, guests get null", typeof tokenRes.data.token === "string" && guestToken.data.token === null);
    const tokenSide = await createMeeting(hana.cookie);
    const viaToken = connectSocket(SERVER, { transports: ["websocket"], forceNew: true, auth: { token: tokenRes.data.token } });
    sockets.push(viaToken);
    await new Promise((r) => viaToken.once("connect", r));
    const tokenJoin = await joinAs(viaToken, tokenSide, "Hana");
    check("Socket token: identifies the user without a cookie (they're the host)", tokenJoin.status === "joined" && tokenJoin.hostId === viaToken.id);
    const claims = tokenJoin.media?.token ? JSON.parse(Buffer.from(tokenJoin.media.token.split(".")[1], "base64url").toString()) : null;
    check("LiveKit: the join reply carries a media token for this meeting and this socket", /^wss?:\/\//.test(tokenJoin.media?.url ?? "") && claims?.sub === viaToken.id && claims?.video?.room === tokenSide && claims.video.roomJoin === true, tokenJoin.media ? JSON.stringify(claims?.video) : "no media (is LiveKit configured in server/.env?)");
    check("LiveKit: the token can't send data messages or change metadata, and expires soon", claims?.video?.canPublishData === false && claims.video.canUpdateOwnMetadata === false && claims.exp - Date.now() / 1000 <= 15 * 60);
    const freshToken = await new Promise((resolve) => viaToken.emit("media-token", resolve));
    check("LiveKit: members can get a fresh token", typeof freshToken?.token === "string");
    const badToken = connectSocket(SERVER, { transports: ["websocket"], forceNew: true, auth: { token: "nope" } });
    sockets.push(badToken);
    await new Promise((r) => badToken.once("connect", r));
    const badJoin = await joinAs(badToken, tokenSide, "Mallory");
    check("Socket token: a bad token just means guest", badJoin.status === "joined" && badJoin.hostId === viaToken.id);
    badToken.emit("leave-room");
    await sleep(200);
    const leftToken = await new Promise((resolve) => badToken.emit("media-token", resolve));
    check("LiveKit: nobody outside the meeting gets a token", leftToken === null);
    viaToken.disconnect();
    badToken.disconnect();

    // Screen share lock, chat rules and hands (as before, now in a real meeting).
    const firstShare = await ask(h, "start-share");
    const secondShare = await ask(g1, "start-share");
    check("Server: only one person can share at a time", firstShare.ok && !secondShare.ok && secondShare.sharerName === "Hana", JSON.stringify(secondShare));
    const tooLong = await ask(h, "chat-send", { text: "x".repeat(1001) });
    const empty = await ask(h, "chat-send", { text: "   " });
    check("Server: rejects empty and over-long chat messages", tooLong.error === "too-long" && empty.error === "empty");
    let limited = null;
    for (let i = 0; i < 11; i++) limited = await ask(h, "chat-send", { text: `burst ${i}` });
    check("Server: rate-limits chat floods", limited.error === "rate-limited");
    const hand = await ask(g1, "set-hand", { raised: true });
    const handAgain = await ask(g1, "set-hand", { raised: true });
    check("Server: raising an already-raised hand keeps its place in line", typeof hand === "number" && hand === handAgain);

    // --- Guests can't do host things ---
    h.log.length = 0;
    const attempts = {
      mute: await ask(g1, "host:mute", { peerId: h.id }),
      remove: await ask(g1, "host:remove", { peerId: h.id }),
      lock: await ask(g1, "host:set-locked", { locked: true }),
      waitingRoom: await ask(g1, "host:set-waiting-room", { enabled: true }),
      admit: await ask(g1, "host:admit", { peerId: h.id }),
      deny: await ask(g1, "host:deny", { peerId: h.id }),
      end: await ask(g1, "host:end-meeting", {}),
    };
    const refused = Object.values(attempts).every((r) => r.ok === false && r.error === "not-host");
    check("Host rules: a guest's mute/remove/lock/waiting-room/admit/deny/end are all refused", refused, JSON.stringify(attempts));
    await sleep(300);
    const hState = await joinAs(h, code, "Hana"); // same room: just reports the current state
    check("Host rules: ...and nothing happened (host not muted or removed, room unchanged)",
      !got(h, "muted-by-host") && !got(h, "removed") && !got(h, "settings-changed") && !got(h, "meeting-ended") &&
      hState.status === "joined" && !hState.settings.locked && !hState.settings.waitingRoomEnabled &&
      (await http(`/api/meetings/${code}`)).data.ended === false);
    const outsider = await open(ursula.cookie);
    check("Host rules: someone outside the meeting can't act on it", (await ask(outsider, "host:end-meeting", {})).error === "not-in-room");

    // --- Mute ---
    const selfMute = await ask(h, "host:mute", { peerId: h.id });
    const mutedEvent = nextEvent(g1, "muted-by-host");
    const mute = await ask(h, "host:mute", { peerId: g1.id });
    check("Host: mute tells the participant to mute", mute.ok && !!(await mutedEvent) && selfMute.error === "invalid-target");
    const unmuted = nextEvent(h, "peer-updated");
    g1.emit("update-state", { audioEnabled: true });
    check("Host: ...and they can unmute themselves", (await unmuted)?.audioEnabled === true);

    // --- Host leaves: the role passes on, frees the share slot, and comes back to the owner ---
    const hostToGus = nextEvent(g1, "host-changed");
    const shareFreed = nextEvent(g1, "share-changed");
    h.emit("leave-room");
    check("Host transfer: when the host leaves, the next participant becomes host", (await hostToGus)?.hostId === g1.id);
    check("Server: presenter leaving frees the share slot", (await shareFreed)?.sharerId === null);
    check("Host transfer: the new host can use host controls", (await ask(g1, "host:set-locked", { locked: false })).ok === true);
    const hostBack = nextEvent(g1, "host-changed");
    const back = await joinAs(h, code, "Hana");
    check("Host transfer: the creator takes the host role back on rejoining", back.status === "joined" && back.hostId === h.id && (await hostBack)?.hostId === h.id);
    check("Host transfer: ...and the guest can't use host controls any more", (await ask(g1, "host:set-locked", { locked: true })).error === "not-host");

    // --- Lock ---
    const lockedEvent = nextEvent(g1, "settings-changed");
    await ask(h, "host:set-locked", { locked: true });
    check("Lock: everyone sees the meeting is locked", (await lockedEvent)?.locked === true);
    g1.emit("leave-room");
    await sleep(200);
    const g2 = await open();
    const lockedGuest = await joinAs(g2, code, "Greta");
    const lockedUser = await joinAs(outsider, code, "Ursula");
    check("Lock: new guests and signed-in users are kept out", lockedGuest.error === "locked" && lockedUser.error === "locked");
    await ask(h, "host:set-locked", { locked: false });

    // --- Waiting room ---
    await ask(h, "host:set-waiting-room", { enabled: true });
    const listForHost = nextEvent(h, "waiting-list");
    const g2Wait = await joinAs(g2, code, "Greta");
    const list = await listForHost;
    check("Waiting room: newcomers wait (with no media token) and the host sees them", g2Wait.status === "waiting" && !g2Wait.media && list?.waiting.some((w) => w.id === g2.id && w.name === "Greta" && !w.signedIn));
    const waitingHistory = await ask(g2, "chat-history");
    const selfAdmit = await ask(g2, "host:admit", { peerId: g2.id });
    check("Waiting room: someone waiting can't read the chat or let themselves in", waitingHistory.length === 0 && selfAdmit.error === "not-in-room");
    const denied = nextEvent(g2, "denied");
    await ask(h, "host:deny", { peerId: g2.id });
    check("Waiting room: deny turns them away", !!(await denied));
    const g3 = await open();
    await joinAs(g3, code, "Gil");
    const admitted = nextEvent(g3, "admitted");
    const admit = await ask(h, "host:admit", { peerId: g3.id });
    const g3Join = (await admitted) && (await joinAs(g3, code, "Gil"));
    check("Waiting room: admit lets them in", admit.ok && g3Join?.status === "joined");
    await ask(h, "host:set-waiting-room", { enabled: false });

    // --- Remove ---
    const removedEvent = nextEvent(g3, "removed");
    const leftEvent = nextEvent(h, "user-left");
    const remove = await ask(h, "host:remove", { peerId: g3.id });
    check("Remove: the participant is told and dropped for everyone", remove.ok && !!(await removedEvent) && (await leftEvent)?.socketId === g3.id);
    check("Remove: they can't rejoin on the same connection", (await joinAs(g3, code, "Gil")).error === "removed");
    await joinAs(outsider, code, "Ursula");
    await ask(h, "host:remove", { peerId: outsider.id });
    const ursulaAgain = await open(ursula.cookie);
    check("Remove: a removed account can't rejoin from a new connection", (await joinAs(ursulaAgain, code, "Ursula")).error === "removed");

    // --- Chat is stored: empty the meeting, come back, history is still there ---
    h.emit("leave-room");
    await sleep(300);
    const h2 = await open(hana.cookie);
    await joinAs(h2, code, "Hana");
    const history = await ask(h2, "chat-history");
    check("Chat: messages are saved and come back after everyone has left", history.length === 10 && history[0].text === "burst 0" && history[0].senderName === "Hana", `${history.length} messages`);

    // --- End meeting ---
    const g5 = await open();
    await joinAs(g5, code, "Gwen");
    await ask(h2, "host:set-waiting-room", { enabled: true });
    const g6 = await open();
    const g6Wait = await joinAs(g6, code, "Gio");
    const endedForGuest = nextEvent(g5, "meeting-ended");
    const endedForWaiting = nextEvent(g6, "meeting-ended");
    const end = await ask(h2, "host:end-meeting", {});
    check("End: the host ends it for everyone, including the waiting room",
      g6Wait.status === "waiting" && end.ok && !!(await endedForGuest) && !!(await endedForWaiting));
    const afterEnd = await joinAs(g5, code, "Gwen");
    const lookupAfter = await http(`/api/meetings/${code}`);
    check("End: nobody can join an ended meeting", afterEnd.error === "ended" && lookupAfter.data.ended === true);
  } finally {
    sockets.forEach((s) => s.disconnect());
  }
  return hana;
}

let browser;
try {
  const hana = await serverChecks();
  const errorRooms = {
    denied: await createMeeting(hana.cookie),
    inUse: await createMeeting(hana.cookie),
    noCam: await createMeeting(hana.cookie),
  };

  browser = await launch(["--use-fake-ui-for-media-stream"]);
  // Alice signs in in the main profile; guests use a separate (incognito) profile with no session.
  const guest = await browser.createBrowserContext();
  const a = await newPage(browser, "A");

  // ---------- Sign up, then create a meeting ----------
  await a.goto(`${BASE}/`);
  const guestHome = await waitText(a, "to start a meeting");
  check("Home asks guests to log in before starting a meeting", guestHome && !(await text(a)).includes("New meeting"));
  await a.goto(`${BASE}/signup`);
  await a.waitForSelector("input[name=email]");
  await a.type("input[name=name]", "Alice");
  await a.type("input[name=email]", emailFor("alice"));
  await a.type("input[name=password]", "short");
  await a.bringToFront(); await a.click("button[type=submit]");
  check("Sign up: explains what's wrong with the form", await waitText(a, "Use at least 8 characters."));
  await a.$eval("input[name=password]", (i) => { i.select(); });
  await a.type("input[name=password]", PASSWORD);
  await a.bringToFront(); await a.click("button[type=submit]");
  const signedIn = await a.waitForFunction(() => location.pathname === "/" && document.querySelector("[data-testid=account]")?.innerText.includes("Alice"), POLL).then(() => true, () => false);
  check("Sign up logs you in and the header shows your name", signedIn && (await waitText(a, "Log out")));
  await a.reload();
  check("The session survives a reload (httpOnly cookie)", await a.waitForSelector("[data-testid=account]", POLL).then(() => true, () => false));
  await a.bringToFront(); await a.click("button ::-p-text(New meeting)");
  await a.waitForFunction(() => location.pathname.startsWith("/room/"), POLL);
  room = await a.evaluate(() => location.pathname.split("/")[2]);
  check("New meeting creates a meeting on the server and opens it", /^[a-z]{3}-[a-z]{4}-[a-z]{3}$/.test(room), room);

  // ---------- Lobby ----------
  await a.waitForSelector("::-p-text(Ready to join?)");
  const lobbyText = await text(a);
  check("Visiting /room/:id shows the lobby, not the meeting", !lobbyText.includes("Waiting for others") && lobbyText.includes("Join now"));
  check("The lobby tells the creator they're the host", lobbyText.includes("You're the host of this meeting."));
  await a.waitForSelector("input[autocomplete=name]");
  check("Your name starts as your account name", (await a.$eval("input[autocomplete=name]", (i) => i.value)) === "Alice");
  await a.$eval("input[autocomplete=name]", (i) => i.select());
  await a.keyboard.press("Backspace");
  check("Join is disabled until a name is entered", await a.waitForFunction(() => document.querySelector("button[type=submit]").disabled, POLL).then(() => true, () => false));

  await a.waitForFunction(() => document.querySelector("video")?.videoWidth > 0, POLL);
  check("Live camera preview plays", true);
  check("Preview is muted and mirrored", await a.$eval("video", (v) => v.muted && v.className.includes("-scale-x-100")));

  await a.waitForFunction(() => document.querySelector("select[data-device-kind=videoinput]")?.options.length >= 2, POLL);
  const lists = await a.evaluate(() => Object.fromEntries(
    ["videoinput", "audioinput", "audiooutput"].map((k) => [k, [...document.querySelector(`select[data-device-kind=${k}]`).options].map((o) => o.text)]),
  ));
  check("Camera picker lists devices", lists.videoinput.includes("fake_device_2"), lists.videoinput.join(", "));
  check("Mic picker lists devices", lists.audioinput.includes("Fake Audio Input 2"), lists.audioinput.join(", "));
  check("Speaker picker lists devices", lists.audiooutput.includes("Fake Audio Output 1"), lists.audiooutput.join(", "));

  // The fake mic beeps briefly about once a second, so record the meter's peak over a few seconds
  // rather than sampling it.
  const peak = await a.evaluate(() => new Promise((resolve) => {
    const meter = document.querySelector("[data-testid=mic-meter]");
    let max = 0;
    const observer = new MutationObserver(() => { max = Math.max(max, Number(meter.dataset.level)); });
    observer.observe(meter, { attributes: true, attributeFilter: ["data-level"] });
    setTimeout(() => { observer.disconnect(); resolve(max); }, 4000);
  }));
  check("Mic level meter moves with input", peak > 0.3, `peak level ${peak.toFixed(2)}`);

  await a.type("input[autocomplete=name]", "Alice");
  await a.reload();
  await a.waitForSelector("input[autocomplete=name]");
  await a.waitForFunction(() => document.querySelector("video")?.videoWidth > 0, POLL);
  check("Display name is remembered across reloads", (await a.$eval("input[autocomplete=name]", (i) => i.value)) === "Alice");

  await a.waitForFunction(() => document.querySelector("select[data-device-kind=videoinput]")?.options.length >= 2, POLL);
  await selectByLabel(a, "videoinput", "fake_device_2");
  const previewCam = await a.waitForFunction(() => {
    const t = document.querySelector("video").srcObject?.getVideoTracks()[0];
    return t?.label === "fake_device_2" && t.readyState === "live" && t.label;
  }, POLL).then((h) => h.jsonValue(), () => "timeout");
  check("Choosing a camera in the lobby switches the preview", previewCam === "fake_device_2", previewCam);
  const oldCamStopped = await a.evaluate(() => window.__tracks.filter((t) => t.kind === "video" && t.label === "fake_device_0").every((t) => t.readyState === "ended"));
  check("Previous camera is released after switching", oldCamStopped);

  await a.bringToFront(); await a.click("button[aria-label=Mute]");
  check("Mic can be muted in the lobby", await a.evaluate(() => document.body.innerText.includes("mic off and camera on")));
  await a.bringToFront(); await a.click("button[type=submit]");
  await a.waitForSelector("::-p-text(Waiting for others...)", POLL);
  check("Join now enters the meeting", true);
  check("Joined with the camera chosen in the lobby", (await a.$eval("video", (v) => v.srcObject.getVideoTracks()[0]?.label)) === "fake_device_2");

  // ---------- Second participant ----------
  const b = await newPage(guest, "B");
  await b.goto(`${BASE}/room/${room}`);
  await b.waitForSelector("input[autocomplete=name]");
  check("Guests can open the invite link and see who hosts", (await text(b)).includes("Hosted by Alice"));
  await b.evaluate(() => localStorage.setItem("huddlr:displayName", "Bob"));
  await b.reload();
  await b.waitForFunction(() => document.querySelector("input[autocomplete=name]")?.value === "Bob" && document.querySelector("video")?.videoWidth > 0, POLL);
  await b.bringToFront(); await b.click("button[aria-label='Stop video']");
  await b.waitForFunction(() => window.__tracks.filter((t) => t.kind === "video").every((t) => t.readyState === "ended"), POLL);
  check("Turning the camera off in the lobby releases it (light off)", true);
  await b.bringToFront(); await b.click("button[type=submit]");

  await a.waitForFunction(() => document.body.innerText.includes("Bob"), POLL);
  await b.waitForFunction(() => document.body.innerText.includes("Alice"), POLL);
  check("Both see each other's display names", true);
  await a.waitForFunction(() => window.__pcs.some((p) => p.connectionState === "connected"), POLL);
  await b.waitForFunction(() => window.__pcs.some((p) => p.connectionState === "connected"), POLL);
  await sleep(2500);

  const bobTile = await a.evaluate(() => {
    const v = document.querySelectorAll("video")[1];
    return { hidden: v.className.includes("invisible"), hasAvatar: v.parentElement.innerText.includes("B") };
  });
  check("A sees Bob with camera off (avatar shown)", bobTile.hidden && bobTile.hasAvatar, JSON.stringify(bobTile));
  const aliceMuted = await b.evaluate(() => document.querySelectorAll("video")[1].parentElement.innerText.includes("Muted:"));
  check("B sees Alice's muted-mic badge", aliceMuted);
  const bGetsVideo = await until(async () => (await inbound(b)).frames > 0);
  check("B receives Alice's video", bGetsVideo, JSON.stringify(await inbound(b)));
  const aGetsAudio = await until(async () => (await inbound(a)).audioBytes > 0);
  check("A receives Bob's audio", aGetsAudio, JSON.stringify(await inbound(a)));

  // ---------- Switching devices mid-call ----------
  const offersBefore = { a: await a.evaluate(() => window.__offers), b: await b.evaluate(() => window.__offers) };
  const pcBefore = await a.evaluate(() => window.__pcs.length);

  await a.bringToFront(); await a.click("button ::-p-text(Settings)");
  await a.waitForSelector("dialog[open] select[data-device-kind=videoinput]");
  await selectByLabel(a, "videoinput", "fake_device_0");
  await selectByLabel(a, "audioinput", "Fake Audio Input 2");
  const sinkId = await selectByLabel(a, "audiooutput", "Fake Audio Output 1");
  const switched = await a.waitForFunction(() => {
    const live = window.__pcs.flatMap((pc) => (pc.connectionState === "closed" ? [] : pc.getSenders())).map((s) => s.track).filter((t) => t?.readyState === "live");
    return live.some((t) => t.label === "fake_device_0") && live.some((t) => t.label === "Fake Audio Input 2");
  }, POLL).then(() => true, () => false);
  check("Settings switches camera + mic on the live connection", switched, JSON.stringify(await sending(a)));
  const offersAfterSwitch = { a: await a.evaluate(() => window.__offers), b: await b.evaluate(() => window.__offers) };
  const sameConn = await a.evaluate(() => window.__pcs.filter((p) => p.connectionState !== "closed").every((p) => p.connectionState === "connected"));
  check("Switching devices keeps the same connections, with no renegotiation",
    sameConn && (await a.evaluate(() => window.__pcs.length)) === pcBefore && offersAfterSwitch.a === offersBefore.a && offersAfterSwitch.b === offersBefore.b,
    JSON.stringify({ offersBefore, offersAfterSwitch }));
  const framesBefore = (await inbound(b)).frames;
  const keepsGoing = await until(async () => (await inbound(b)).frames > framesBefore + 20);
  check("B keeps receiving video after the switch", keepsGoing, `${framesBefore} → ${(await inbound(b)).frames}`);
  const tileSink = await a.evaluate(() => document.querySelectorAll("video")[1].sinkId);
  check("Speaker choice routes remote audio (setSinkId)", tileSink === sinkId, tileSink);
  await a.bringToFront(); await a.keyboard.press("Escape");
  await a.waitForFunction(() => !document.querySelector("dialog[open]"), POLL);
  check("Settings dialog closes with Esc", true);

  // ---------- Toggling mid-call ----------
  await b.bringToFront(); await b.click("button[aria-label='Start video']");
  const bobVideo = await a.waitForFunction(() => {
    const v = document.querySelectorAll("video")[1];
    return !v.className.includes("invisible") && v.videoWidth > 0;
  }, POLL).then(() => true, () => false);
  check("Bob turns camera on mid-call and Alice sees it", bobVideo);
  await a.bringToFront(); await a.click("button[aria-label=Unmute]");
  const unmuted = await b.waitForFunction(() => !document.querySelectorAll("video")[1].parentElement.innerText.includes("Muted:"), POLL).then(() => true, () => false);
  check("Alice unmutes and Bob's view updates", unmuted);

  // ---------- Unplugging the camera ----------
  await a.evaluate(() => {
    const t = window.__pcs.flatMap((pc) => (pc.connectionState === "closed" ? [] : pc.getSenders())).map((s) => s.track)
      .find((t) => t?.kind === "video" && t.readyState === "live" && t.label.startsWith("fake_device"));
    window.__unplugged = t;
    t.stop();
    t.dispatchEvent(new Event("ended")); // what the browser fires when a device disappears
  });
  const recovered = await a.waitForFunction(() => window.__pcs.some((pc) => pc.connectionState !== "closed" && pc.getSenders().some((s) => {
    const t = s.track;
    return t && t !== window.__unplugged && t.kind === "video" && t.readyState === "live" && t.label.startsWith("fake_device");
  })), POLL).then(() => true, () => false);
  const bobStillSeesAlice = await b.waitForFunction(() => document.querySelector("[data-tile=Alice] video")?.videoWidth > 0, POLL).then(() => true, () => false);
  check("Unplugged camera: falls back to another device, call continues", recovered && bobStillSeesAlice, String(await cameraSent(a)));

  // ---------- Room full ----------
  const c = await newPage(guest, "C");
  await c.goto(`${BASE}/room/${room}`);
  await c.waitForFunction(() => document.querySelector("video")?.videoWidth > 0, POLL);
  await c.bringToFront(); await c.click("button[type=submit]");
  const full = await c.waitForSelector("::-p-text(This meeting is full)", POLL).then(() => true, () => false);
  check("A third person sees 'This meeting is full'", full);
  const cLive = await c.waitForFunction(() => window.__tracks.every((t) => t.readyState === "ended"), POLL).then(() => true, () => false);
  check("...and their camera and mic are released", cLive);
  await c.close();

  // ---------- Leave ----------
  await a.bringToFront(); await a.click("button ::-p-text(Leave)");
  await a.waitForFunction(() => location.pathname === "/", POLL);
  const aAfter = await a.evaluate(() => ({
    pcs: window.__pcs.map((p) => p.connectionState),
    live: window.__tracks.filter((t) => t.readyState === "live").length,
  }));
  check("Leaving closes connections and stops all media", aAfter.pcs.every((s) => s === "closed") && aAfter.live === 0, JSON.stringify(aAfter));
  const bWaiting = await b.waitForSelector("::-p-text(Waiting for others...)", POLL).then(() => true, () => false);
  check("Bob sees 'Waiting for others...'", bWaiting);

  // ---------- Rejoin, then the other tab closes ----------
  await a.goto(`${BASE}/room/${room}`);
  await a.waitForFunction(() => document.querySelector("input[autocomplete=name]")?.value === "Alice", POLL);
  await a.waitForFunction(() => document.querySelector("video")?.videoWidth > 0, POLL);
  await a.bringToFront(); await a.click("button[type=submit]");
  const reconnected = await Promise.all([a, b].map((p) =>
    p.waitForFunction(() => document.querySelectorAll("video").length === 2 && window.__pcs.some((pc) => pc.connectionState === "connected"), { polling: 250, timeout: 30000 })
      .then(() => true, () => false)));
  const rejoinDetail = async (p) => p.evaluate(() => ({ videos: document.querySelectorAll("video").length, pcs: window.__pcs.map((pc) => pc.connectionState), error: document.querySelector("[data-testid=media-error]")?.innerText }));
  check("Alice can rejoin and both reconnect", reconnected.every(Boolean), JSON.stringify({ a: await rejoinDetail(a), b: await rejoinDetail(b) }));
  // ---------- Collaboration: share while others chat, raise hands and talk ----------
  await a.bringToFront(); await a.click("button[aria-label=Present]");
  const aPresenting = await a.waitForSelector("::-p-text(You're presenting to everyone)", POLL).then(() => true, () => false);
  check("Present: sharer sees they're presenting", aPresenting);
  await b.bringToFront();
  const bSpotlight = await b.waitForFunction(() => {
    const tile = document.querySelector("[data-tile=\"Alice's screen\"] video");
    return document.body.innerText.includes("Alice is presenting") && tile?.videoWidth > 0;
  }, POLL).then(() => true, () => false);
  check("Present: others see the shared screen in the spotlight", bSpotlight);
  const strip = await b.evaluate(() => ["Bob (You)", "Alice"].every((l) => document.querySelector(`[data-tile="${l}"]`)));
  check("Present: camera tiles move to the side strip", strip);
  const bShareBtn = await b.$eval("button[aria-label=Present]", (el) => ({ disabled: el.disabled, title: el.title }));
  check("Present: others can't share at the same time", bShareBtn.disabled && bShareBtn.title === "Alice is presenting", JSON.stringify(bShareBtn));
  const aSlots = await sending(a);
  check("Present: camera keeps running alongside the screen track",
    aSlots.video.some((l) => l.startsWith("fake_device")) && aSlots.video.some((l) => /screen/i.test(l)), JSON.stringify(aSlots));

  // Chat while presenting.
  await a.bringToFront(); await a.click("button[aria-label=Chat]");
  await a.waitForSelector("textarea[aria-label=Message]");
  await a.type("textarea[aria-label=Message]", "Line one");
  await a.keyboard.down("Shift"); await a.keyboard.press("Enter"); await a.keyboard.up("Shift");
  const multiline = await a.$eval("textarea[aria-label=Message]", (t) => t.value.includes("\n"));
  check("Chat: Shift+Enter adds a new line", multiline);
  await a.type("textarea[aria-label=Message]", "slides at https://example.com/deck.");
  await a.keyboard.press("Enter");
  const sent = await a.waitForFunction(() => document.querySelector("[role=log]")?.innerText.includes("slides at"), POLL).then(() => true, () => false);
  check("Chat: Enter sends the message", sent && (await a.$eval("textarea[aria-label=Message]", (t) => t.value)) === "");
  const badge = await b.waitForFunction(() => document.querySelector("[data-testid=chat-unread]")?.textContent, POLL).then((h) => h.jsonValue(), () => null);
  check("Chat: unread badge shows on the closed chat button", badge === "1", `badge ${badge}`);
  await b.bringToFront(); await b.click("button[aria-label^=Chat]");
  const received = await b.waitForFunction(() => {
    const msg = document.querySelector("[role=log] [data-chat-message]");
    const link = msg?.querySelector("a");
    return msg && { text: msg.innerText, href: link?.href, target: link?.target, time: !!msg.querySelector("time") };
  }, POLL).then((h) => h.jsonValue(), () => null);
  check("Chat: message shows sender name and time", received?.text.startsWith("Alice") && received.time, JSON.stringify(received?.text));
  check("Chat: links are clickable, trailing punctuation left out", received?.href === "https://example.com/deck" && received.target === "_blank", received?.href);
  check("Chat: badge clears when the panel opens", await b.waitForFunction(() => !document.querySelector("[data-testid=chat-unread]"), POLL).then(() => true, () => false));
  for (let i = 1; i <= 8; i++) {
    // Long enough to wrap, so the log overflows and has to scroll.
    await a.evaluate((i) => {
      const box = document.querySelector("textarea[aria-label=Message]");
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
      setter.call(box, `message ${i}: ` + "a fairly long line of chat text to fill the panel ".repeat(4));
      box.dispatchEvent(new Event("input", { bubbles: true }));
    }, i);
    await a.keyboard.press("Enter");
  }
  await b.bringToFront();
  const scrolled = await b.waitForFunction(() => {
    const log = document.querySelector("[role=log]");
    return log.innerText.includes("message 8") && log.scrollHeight > log.clientHeight && log.scrollHeight - log.scrollTop - log.clientHeight < 4;
  }, POLL).then(() => true, () => false);
  const scrollInfo = await b.evaluate(() => {
    const log = document.querySelector("[role=log]");
    return { scrollHeight: log.scrollHeight, scrollTop: Math.round(log.scrollTop), clientHeight: log.clientHeight, has8: log.innerText.includes("message 8") };
  });
  check("Chat: auto-scrolls to the newest message", scrolled, JSON.stringify(scrollInfo));

  // Raise hands: Bob first, then Alice.
  await b.click("button[aria-label='Raise hand']");
  await b.waitForFunction(() => document.querySelector("[data-tile='Bob (You)']")?.innerText.includes("Hand raised"), POLL);
  await sleep(50);
  await a.bringToFront(); await a.click("button[aria-label='Raise hand']");
  await a.click("button[aria-label^=People]");
  const order = await a.waitForFunction(() => {
    const rows = [...document.querySelectorAll("li[data-participant]")];
    const hands = rows.filter((r) => r.innerText.includes("Hand raised")).map((r) => r.dataset.participant);
    return hands.length === 2 && hands;
  }, POLL).then((h) => h.jsonValue(), () => null);
  check("Hands: people list orders raised hands by time", JSON.stringify(order) === JSON.stringify(["Bob", "Alice"]), JSON.stringify(order));
  const bobHandOnTile = await a.evaluate(() => document.querySelector("[data-tile=Bob]")?.innerText.includes("Hand raised"));
  check("Hands: raised hand shows on the tile", bobHandOnTile);
  const statusIcons = await a.$$eval("li[data-participant]", (rows) => rows.map((r) => r.innerText.replace(/\s+/g, " ")));
  check("People: lists everyone with mic and camera status", statusIcons.length === 2 && statusIcons.every((t) => /Mic on|Muted/.test(t) && /Camera on|Camera off/.test(t)), JSON.stringify(statusIcons));
  await a.click("button[aria-label='Lower hand']");
  const lowered = await a.waitForFunction(() => !document.querySelector("[data-tile='Alice (You)']")?.innerText.includes("Hand raised"), POLL).then(() => true, () => false);
  const bobStillUp = await b.waitForFunction(() => !document.querySelector("[data-tile=Alice]")?.innerText.includes("Hand raised"), POLL).then(() => true, () => false);
  check("Hands: lowering updates for everyone; others stay raised", lowered && bobStillUp && (await a.evaluate(() => document.querySelector("[data-tile=Bob]").innerText.includes("Hand raised"))));

  // Active speaker: only one person's mic open at a time.
  const setMic = async (page, on) => {
    const label = on ? "Unmute" : "Mute";
    if (await page.$(`button[aria-label=${label}]`)) { await page.bringToFront(); await page.click(`button[aria-label=${label}]`); }
  };
  await setMic(b, false);
  await setMic(a, true);
  await b.bringToFront();
  const aliceSpeaking = await b.waitForFunction(() =>
    document.querySelector("[data-tile=Alice]")?.dataset.speaking && !document.querySelector("[data-tile='Bob (You)']")?.dataset.speaking, POLL)
    .then(() => true, () => false);
  check("Speaker: the talking person's tile is highlighted", aliceSpeaking);
  await setMic(a, false);
  await setMic(b, true);
  await b.bringToFront();
  const bobSpeaking = await b.waitForFunction(() =>
    document.querySelector("[data-tile='Bob (You)']")?.dataset.speaking && !document.querySelector("[data-tile=Alice]")?.dataset.speaking, POLL)
    .then(() => true, () => false);
  check("Speaker: the highlight moves when someone else talks", bobSpeaking);
  check("Speaker: still presenting throughout", await b.evaluate(() => document.body.innerText.includes("Alice is presenting")));

  // Stop with the browser's own "Stop sharing" button (it ends the track).
  await a.evaluate(() => {
    const t = window.__pcs.flatMap((pc) => (pc.connectionState === "closed" ? [] : pc.getSenders())).map((s) => s.track)
      .find((t) => t?.kind === "video" && t.readyState === "live" && /screen/i.test(t.label));
    t.stop();
    t.dispatchEvent(new Event("ended"));
  });
  const aStopped = await a.waitForFunction(() => !document.body.innerText.includes("presenting to everyone"), POLL).then(() => true, () => false);
  await b.bringToFront();
  const bStopped = await b.waitForFunction(() => !document.body.innerText.includes("is presenting") && !document.querySelector("[data-tile=\"Alice's screen\"]"), POLL).then(() => true, () => false);
  check("Stop sharing (browser button): spotlight closes for everyone", aStopped && bStopped);
  const afterStop = await sending(a);
  check("Stop sharing: camera is unaffected", afterStop.video.some((l) => l.startsWith("fake_device")) && !afterStop.video.some((l) => /screen/i.test(l)), JSON.stringify(afterStop));
  check("Present: Bob can share once Alice has stopped", !(await b.$eval("button[aria-label=Present]", (el) => el.disabled)));

  // ---------- Reliability ----------
  const quality = await a.waitForSelector("[data-tile=Bob] [data-quality]", POLL).then((el) => el.evaluate((e) => ({ level: e.dataset.quality, title: e.title })), () => null);
  check("Quality: Bob's tile shows connection quality from LiveKit's stats", ["good", "fair", "poor"].includes(quality?.level) && /packet loss/.test(quality.title), JSON.stringify(quality));

  // Alice's connection to LiveKit drops and comes back, as on a network change.
  await a.evaluate(() => {
    window.__sawReconnecting = false;
    new MutationObserver(() => {
      if (document.querySelector("[data-tile=Bob]")?.innerText.includes("Reconnecting…")) window.__sawReconnecting = true;
    }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
  });
  await a.evaluate(() => window.__livekitRoom.simulateScenario("full-reconnect"));
  const lkRecovered = await a.waitForFunction(() => {
    const tile = document.querySelector("[data-tile=Bob]");
    return window.__sawReconnecting && tile?.dataset.connection === "connected" && tile.querySelector("video")?.videoWidth > 0;
  }, { polling: 250, timeout: 30000 }).then(() => true, () => false);
  check("LiveKit drop: Reconnecting… shows on the tile, then the call recovers", lkRecovered, JSON.stringify(await a.evaluate(() => ({ saw: window.__sawReconnecting, state: document.querySelector("[data-tile=Bob]")?.dataset.connection }))));
  // Alice republishes after the drop, so Bob's frame count can restart: count from the latest sample.
  let lastFrames = (await inbound(b)).frames;
  let gained = 0;
  const bobStillGets = await until(async () => {
    const now = (await inbound(b)).frames;
    gained += Math.max(0, now - lastFrames);
    lastFrames = now;
    return gained > 10;
  });
  check("LiveKit drop: Bob keeps receiving Alice's video", bobStillGets, `${gained} new frames`);

  // Networks that block direct connections: everything goes through LiveKit's TURN servers.
  // Bob's LiveKit connection drops for good; he gets a fresh token and rejoins relay-only.
  await b.evaluate(() => { localStorage.setItem("huddlr:forceRelay", "1"); void window.__livekitRoom.disconnect(false); });
  const overRelay = await b.waitForFunction(() => {
    const tile = document.querySelector("[data-tile=Alice]");
    return tile?.dataset.connection === "connected" && tile.querySelector("video")?.videoWidth > 0 && /TURN relay/.test(tile.querySelector("[data-quality]")?.title ?? "");
  }, { polling: 500, timeout: 60000 }).then(() => true, () => false);
  const relayDetail = await b.evaluate(async () => {
    const tile = document.querySelector("[data-tile=Alice]");
    const pairs = [];
    for (const pc of window.__pcs) {
      if (pc.connectionState === "closed") continue;
      const stats = await pc.getStats();
      stats.forEach((r) => {
        if (r.type === "transport" && r.selectedCandidatePairId) {
          const local = stats.get(stats.get(r.selectedCandidatePairId)?.localCandidateId);
          pairs.push(`${local?.candidateType}/${local?.relayProtocol ?? local?.protocol}`);
        }
      });
    }
    return { title: tile?.querySelector("[data-quality]")?.title, state: tile?.dataset.connection, pairs };
  });
  check("Strict networks: media relayed through TURN, the call still works",
    overRelay && relayDetail.pairs.length > 0 && relayDetail.pairs.every((p) => p.startsWith("relay")), JSON.stringify(relayDetail));
  const aliceSeesRelayedBob = await a.waitForFunction(() => document.querySelector("[data-tile=Bob] video")?.videoWidth > 0, POLL).then(() => true, () => false);
  check("Strict networks: Alice sees Bob again too", aliceSeesRelayedBob);
  await b.evaluate(() => localStorage.removeItem("huddlr:forceRelay"));

  // Drop Bob's server connection: he rejoins and the call is rebuilt.
  const bobPcsBefore = await b.evaluate(() => window.__pcs.length);
  await b.evaluate(() => window.__socket.io.engine.close());
  const rebuilt = await b.waitForFunction(
    (n) => window.__pcs.length > n && window.__pcs.slice(n).some((pc) => pc.connectionState === "connected"),
    { polling: 250, timeout: 20000 }, bobPcsBefore,
  ).then(() => true, () => false);
  check("Socket drop: Bob rejoins automatically and the connection is rebuilt", rebuilt);
  const aliceSeesBob = await a.waitForFunction(() => {
    const tile = document.querySelector("[data-tile=Bob]");
    const v = tile?.querySelector("video");
    return tile?.dataset.connection === "connected" && v && v.videoWidth > 0;
  }, POLL).then(() => true, () => false);
  check("Socket drop: Alice sees Bob again, with video", aliceSeesBob, JSON.stringify(await a.evaluate(() => {
    const tile = document.querySelector("[data-tile=Bob]");
    const v = tile?.querySelector("video");
    return { state: tile?.dataset.connection, width: v?.videoWidth, tracks: v?.srcObject?.getTracks().map((t) => `${t.kind}:${t.readyState}`), remotes: [...(window.__livekitRoom?.remoteParticipants.values() ?? [])].map((p) => `${p.identity}:${[...p.trackPublications.values()].map((t) => t.source + (t.track ? "+" : "-")).join(",")}`) };
  })) + " bob sends " + JSON.stringify(await sending(b)));
  check("Socket drop: the server-reconnecting notice is gone", !(await b.$("[data-testid=server-reconnecting]")));

  await b.close({ runBeforeUnload: true });
  const aWaiting = await a.waitForSelector("::-p-text(Waiting for others...)", { polling: 250, timeout: 5000 }).then(() => true, () => false);
  check("Closing Bob's tab removes him for Alice right away", aWaiting);

  // ---------- Host controls in the browser ----------
  const joinAsGuest = async (label, name, page) => {
    const p = page ?? (await newPage(guest, label));
    await p.goto(`${BASE}/room/${room}`);
    await p.waitForSelector("input[autocomplete=name]", POLL);
    await p.evaluate((n) => localStorage.setItem("huddlr:displayName", n), name);
    await p.reload();
    await p.waitForFunction((n) => document.querySelector("input[autocomplete=name]")?.value === n && document.querySelector("video")?.videoWidth > 0, POLL, name);
    await p.bringToFront(); await p.click("button[type=submit]");
    return p;
  };
  const toggleSwitch = async (page, label, want) => {
    await page.bringToFront(); await page.click(`button[role=switch][aria-label='${label}']`);
    return page.waitForFunction((l, w) => document.querySelector(`button[role=switch][aria-label='${l}']`)?.getAttribute("aria-checked") === String(w), POLL, label, want).then(() => true, () => false);
  };

  const bob = await joinAsGuest("B2", "Bob");
  await a.waitForFunction(() => document.querySelectorAll("video").length === 2, POLL);
  await openPanel(bob, "People");
  const bobView = await bob.waitForFunction(() => {
    const alice = document.querySelector("[data-participant=Alice]");
    return alice?.querySelector("[data-testid=host-badge]") && document.querySelector("[data-participant=Bob]")?.innerText.includes("Guest") &&
      !document.querySelector("[aria-label='Host controls']") && !document.querySelector("button[aria-label^='Remove '], button[aria-label^='Mute ']");
  }, POLL).then(() => true, () => false);
  check("Host UI: guests see who the host is but get no host controls", bobView);
  await openPanel(a, "People");
  check("Host UI: the host sees host controls", await a.waitForSelector("[aria-label='Host controls']", POLL).then(() => true, () => false));

  await a.bringToFront(); await a.click("button[aria-label='Mute Bob']");
  const bobMuted = await bob.waitForFunction(() =>
    document.body.innerText.includes("The host muted you") &&
    window.__tracks.filter((t) => t.kind === "audio" && t.readyState === "live").every((t) => !t.enabled), POLL).then(() => true, () => false);
  const aliceSeesMuted = await a.waitForFunction(() => document.querySelector("[data-participant=Bob]")?.innerText.includes("Muted"), POLL).then(() => true, () => false);
  check("Host UI: muting a guest turns their mic off and tells them", bobMuted && aliceSeesMuted);
  await bob.bringToFront(); await bob.click("button[aria-label=Unmute]");
  const bobBack = await a.waitForFunction(() => document.querySelector("[data-participant=Bob]")?.innerText.includes("Mic on"), POLL).then(() => true, () => false);
  check("Host UI: ...and they can unmute themselves", bobBack);

  await a.bringToFront(); await a.click("button[aria-label='Remove Bob']");
  await clickButton(a, "li[data-participant=Bob]", "Remove");
  const bobRemoved = await waitText(bob, "You were removed from the meeting");
  check("Host UI: removing a guest sends them out", bobRemoved && (await waitText(a, "Waiting for others...")));
  check("Host UI: ...and releases their camera and mic", await allMediaStopped(bob));
  await bob.close();

  check("Host UI: lock the meeting", (await toggleSwitch(a, "Lock meeting", true)) && (await a.$("[data-testid=locked-badge]")) !== null);
  const carol = await joinAsGuest("C2", "Carol");
  check("Host UI: a locked meeting turns newcomers away", await waitText(carol, "This meeting is locked"));
  check("Host UI: unlock the meeting", await toggleSwitch(a, "Lock meeting", false));

  check("Host UI: turn on the waiting room", await toggleSwitch(a, "Waiting room", true));
  await joinAsGuest("C2", "Carol", carol);
  const carolWaits = await waitText(carol, "Waiting for the host to let you in");
  const hostSeesWaiting = await a.waitForFunction(() =>
    document.querySelector("[data-testid=people-waiting]")?.innerText === "1" && document.querySelector("[data-waiting=Carol]"), POLL).then(() => true, () => false);
  check("Waiting room UI: the guest waits; the host gets a badge and the list", carolWaits && hostSeesWaiting);
  await a.bringToFront(); await a.click("button[aria-label='Deny Carol']");
  check("Waiting room UI: deny", await waitText(carol, "You weren't let in"));
  await joinAsGuest("C2", "Carol", carol);
  await waitText(carol, "Waiting for the host to let you in");
  await a.waitForSelector("button[aria-label='Admit Carol']", POLL);
  await a.bringToFront(); await a.click("button[aria-label='Admit Carol']");
  const carolIn = await Promise.all([
    carol.waitForFunction(() => document.querySelectorAll("video").length === 2 && document.body.innerText.includes("Alice"), POLL).then(() => true, () => false),
    a.waitForFunction(() => document.querySelectorAll("video").length === 2 && !document.querySelector("[data-testid=people-waiting]"), POLL).then(() => true, () => false),
  ]);
  check("Waiting room UI: admit lets them in", carolIn.every(Boolean));
  await toggleSwitch(a, "Waiting room", false);

  await a.bringToFront(); await a.click("button ::-p-text(Leave)");
  await a.waitForFunction(() => location.pathname === "/", POLL);
  const carolHosts = await carol.waitForFunction(() => document.body.innerText.includes("You're the host") && document.body.innerText.includes("you're the host now"), POLL).then(() => true, () => false);
  check("Host UI: when the host leaves, the guest becomes host and is told", carolHosts);
  await a.goto(`${BASE}/room/${room}`);
  await a.waitForFunction(() => document.querySelector("video")?.videoWidth > 0 && !document.querySelector("button[type=submit]").disabled, POLL);
  await a.bringToFront(); await a.click("button[type=submit]");
  const hostBack = await Promise.all([
    a.waitForFunction(() => document.body.innerText.includes("You're the host") && !document.body.innerText.includes("Ready to join?"), POLL).then(() => true, () => false),
    carol.waitForFunction(() => !document.body.innerText.includes("You're the host"), POLL).then(() => true, () => false),
  ]);
  check("Host UI: the creator gets the host role back on rejoining", hostBack.every(Boolean));

  await openPanel(a, "People");
  await clickButton(a, "[aria-label='Host controls']", "End meeting for everyone");
  await clickButton(a, "[aria-label='Host controls']", "End for everyone");
  const ended = await Promise.all([waitText(carol, "This meeting has ended"), waitText(a, "You ended the meeting for everyone.")]);
  check("Host UI: end the meeting for everyone", ended.every(Boolean));
  check("Host UI: ...everyone's camera and mic are released", (await allMediaStopped(carol)) && (await allMediaStopped(a)));
  await carol.reload();
  check("An ended meeting's link says it has ended", await waitText(carol, "This meeting has ended"));

  // ---------- Log out and back in ----------
  await a.goto(`${BASE}/`);
  await a.waitForSelector("[data-testid=account]", POLL);
  await a.bringToFront(); await a.click("button ::-p-text(Log out)");
  const loggedOut = await a.waitForFunction(() => !document.querySelector("[data-testid=account]") && document.body.innerText.includes("to start a meeting"), POLL).then(() => true, () => false);
  check("Log out: back to a guest", loggedOut);
  await a.goto(`${BASE}/login`);
  await a.waitForSelector("input[name=email]");
  await a.type("input[name=email]", emailFor("alice"));
  await a.type("input[name=password]", "not my password");
  await a.bringToFront(); await a.click("button[type=submit]");
  check("Log in: a wrong password is refused", await waitText(a, "Incorrect email or password."));
  await a.$eval("input[name=password]", (i) => i.select());
  await a.type("input[name=password]", PASSWORD);
  await a.bringToFront(); await a.click("button[type=submit]");
  const loggedIn = await a.waitForFunction(() => location.pathname === "/" && document.querySelector("[data-testid=account]")?.innerText.includes("Alice"), POLL).then(() => true, () => false);
  check("Log in: the right password signs you back in", loggedIn);
  await browser.close();

  // ---------- Error states ----------
  // Permission denied, then granted, then "Try again".
  browser = await launch();
  const cdp = await browser.target().createCDPSession();
  const setPerm = (setting) => Promise.all(["camera", "microphone"].map((name) =>
    cdp.send("Browser.setPermission", { origin: BASE, permission: { name }, setting })));
  await setPerm("denied");
  const d = await newPage(browser, "D");
  await d.goto(`${BASE}/room/${errorRooms.denied}`);
  const deniedMsg = await d.waitForSelector("::-p-text(Camera and microphone access is blocked)", POLL).then(() => true, () => false);
  check("Permission denied: clear message", deniedMsg);
  await setPerm("granted");
  await d.bringToFront(); await d.click("button ::-p-text(Try again)");
  const afterRetry = await d.waitForFunction(() => document.querySelector("video")?.videoWidth > 0 && !document.querySelector("[role=alert]"), POLL).then(() => true, () => false);
  check("Permission denied: Try again works once allowed", afterRetry);
  await browser.close();

  browser = await launch(["--use-fake-ui-for-media-stream"]);
  // Camera in use by another app.
  const e = await newPage(browser, "E");
  await e.evaluateOnNewDocument(() => { window.__fail.video = "NotReadableError"; });
  await e.goto(`${BASE}/room/${errorRooms.inUse}`);
  const inUse = await e.waitForSelector("::-p-text(camera is being used by another app)", POLL).then(() => true, () => false);
  const micStillWorks = await e.evaluate(() => window.__tracks.some((t) => t.kind === "audio" && t.readyState === "live"));
  check("Camera in use: clear message, mic still works", inUse && micStillWorks);
  await e.evaluate(() => { window.__fail.video = null; });
  await e.bringToFront(); await e.click("[role=alert] button ::-p-text(Try again)");
  const camBack = await e.waitForFunction(() => document.querySelector("video")?.videoWidth > 0, POLL).then(() => true, () => false);
  check("Camera in use: Try again recovers", camBack);

  // No camera at all, then one is plugged in (devicechange).
  const f = await newPage(browser, "F");
  await f.evaluateOnNewDocument(() => { window.__fail.video = "NotFoundError"; window.__hideCams = true; });
  await f.goto(`${BASE}/room/${errorRooms.noCam}`);
  const noCam = await f.waitForSelector("::-p-text(No camera found)", POLL).then(() => true, () => false);
  check("No camera: clear message", noCam);
  await sleep(1500);
  const attemptsBefore = await f.evaluate(() => window.__tracks.length);
  await sleep(1500);
  check("No camera: no retry loop while nothing changes", (await f.evaluate(() => window.__tracks.length)) === attemptsBefore);
  await f.evaluate(() => {
    window.__fail.video = null;
    window.__hideCams = false;
    navigator.mediaDevices.dispatchEvent(new Event("devicechange"));
  });
  const plugged = await f.waitForFunction(() => document.querySelector("video")?.videoWidth > 0 && !document.body.innerText.includes("No camera found"), POLL).then(() => true, () => false);
  check("Plugging a camera in (devicechange) recovers automatically", plugged);
} catch (err) {
  check("Unexpected error", false, err.stack);
} finally {
  await browser?.close().catch(() => {});
  const failed = results.filter((r) => !r).length;
  console.log(failed ? `\n${failed} of ${results.length} checks failed` : `\nAll ${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
}
