/**
 * End-to-end test for the lobby and 1-to-1 calls.
 *
 * Drives a real Chrome with fake camera/mic devices against the running dev servers.
 * Run `npm run dev` first, then `npm run test:e2e`.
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
const results = [];
const check = (name, ok, detail = "") => {
  results.push(!!ok);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
};
const room = `test-${Date.now().toString(36)}`;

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
const selectByLabel = (page, kind, label) =>
  page.evaluate((kind, label) => {
    const sel = document.querySelector(`dialog[open] select[data-device-kind=${kind}]`) ?? document.querySelector(`select[data-device-kind=${kind}]`);
    const opt = [...sel.options].find((o) => o.text === label);
    if (!opt) throw new Error(`no option ${label}`);
    sel.value = opt.value;
    sel.dispatchEvent(new Event("change", { bubbles: true }));
    return opt.value;
  }, kind, label);
const senderLabels = (page) =>
  page.evaluate(() => {
    const pc = window.__pcs.find((p) => p.connectionState === "connected");
    return pc ? Object.fromEntries(pc.getTransceivers().map((t, i) => [["audio", "video", "screen"][i], t.sender.track?.label ?? null])) : null;
  });
const inbound = (page) =>
  page.evaluate(async () => {
    const pc = window.__pcs.find((p) => p.connectionState === "connected");
    if (!pc) return null;
    const out = { audioBytes: 0, frames: 0 };
    (await pc.getStats()).forEach((r) => {
      if (r.type === "inbound-rtp" && r.kind === "audio") out.audioBytes = r.bytesReceived;
      if (r.type === "inbound-rtp" && r.kind === "video") out.frames = Math.max(out.frames, r.framesDecoded ?? 0);
    });
    return out;
  });

await assertServerUp();
console.log(`Testing ${BASE} with ${CHROME}
`);


// ---------- Server rules, checked over raw Socket.IO ----------
async function serverChecks() {
  const open = () =>
    new Promise((resolve, reject) => {
      const s = connectSocket(SERVER, { transports: ["websocket"], forceNew: true });
      s.once("connect", () => resolve(s));
      s.once("connect_error", reject);
    });
  const ask = (s, event, ...args) => new Promise((resolve) => s.emit(event, ...args, resolve));
  const roomId = `${room}-proto`;
  const [x, y, z] = await Promise.all([open(), open(), open()]);
  try {
    await ask(x, "join-room", { roomId, name: "Xavier", audioEnabled: true, videoEnabled: true });
    const firstShare = await ask(x, "start-share");
    const yJoin = await ask(y, "join-room", { roomId, name: "Yolanda", audioEnabled: true, videoEnabled: true });
    check("Server: a late joiner learns who is presenting", yJoin.ok && yJoin.sharerId === x.id);
    const secondShare = await ask(y, "start-share");
    check("Server: only one person can share at a time", firstShare.ok && !secondShare.ok && secondShare.sharerName === "Xavier", JSON.stringify(secondShare));

    const tooLong = await ask(x, "chat-send", { text: "x".repeat(1001) });
    const empty = await ask(x, "chat-send", { text: "   " });
    check("Server: rejects empty and over-long chat messages", tooLong.error === "too-long" && empty.error === "empty");
    let limited = null;
    for (let i = 0; i < 11; i++) limited = await ask(x, "chat-send", { text: `burst ${i}` });
    check("Server: rate-limits chat floods", limited.error === "rate-limited");

    const yHand = await ask(y, "set-hand", { raised: true });
    const yHandAgain = await ask(y, "set-hand", { raised: true });
    check("Server: raising an already-raised hand keeps its place in line", typeof yHand === "number" && yHand === yHandAgain);

    x.emit("leave-room");
    await new Promise((r) => setTimeout(r, 200));
    const zJoin = await ask(z, "join-room", { roomId, name: "Zed", audioEnabled: true, videoEnabled: true });
    check("Server: presenter leaving frees the share slot", zJoin.ok && zJoin.sharerId === null);
    const history = await ask(z, "chat-history");
    check("Server: late joiners get earlier chat messages", history.length === 10 && history[0].senderName === "Xavier", `${history.length} messages`);
  } finally {
    [x, y, z].forEach((s) => s.disconnect());
  }
}

let browser;
try {
  await serverChecks();

  browser = await launch(["--use-fake-ui-for-media-stream"]);
  const a = await newPage(browser, "A");

  // ---------- Lobby ----------
  await a.goto(`${BASE}/room/${room}`);
  await a.waitForSelector("::-p-text(Ready to join?)");
  const lobbyText = await text(a);
  check("Visiting /room/:id shows the lobby, not the meeting", !lobbyText.includes("Waiting for others") && lobbyText.includes("Join now"));
  check("Join is disabled until a name is entered", await a.$eval("button[type=submit]", (b) => b.disabled));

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
  const b = await newPage(browser, "B");
  await b.goto(`${BASE}/room/${room}`);
  await b.waitForSelector("input[autocomplete=name]");
  await b.evaluate(() => localStorage.setItem("huddlr:displayName", "Bob")); // same profile as A, so set B's own name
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
  const sB1 = await inbound(b);
  check("B receives Alice's video", sB1?.frames > 0, JSON.stringify(sB1));
  const sA1 = await inbound(a);
  check("A receives Bob's audio", sA1?.audioBytes > 0, JSON.stringify(sA1));

  // ---------- Switching devices mid-call ----------
  const offersBefore = { a: await a.evaluate(() => window.__offers), b: await b.evaluate(() => window.__offers) };
  const pcBefore = await a.evaluate(() => { window.__pcMark = window.__pcs.find((p) => p.connectionState === "connected"); return window.__pcs.length; });

  await a.bringToFront(); await a.click("button ::-p-text(Settings)");
  await a.waitForSelector("dialog[open] select[data-device-kind=videoinput]");
  await selectByLabel(a, "videoinput", "fake_device_0");
  await selectByLabel(a, "audioinput", "Fake Audio Input 2");
  const sinkId = await selectByLabel(a, "audiooutput", "Fake Audio Output 1");
  const switched = await a.waitForFunction(() => {
    const pc = window.__pcMark;
    const labels = Object.fromEntries(pc.getTransceivers().map((t, i) => [["audio", "video", "screen"][i], t.sender.track?.label]));
    return labels.video === "fake_device_0" && labels.audio === "Fake Audio Input 2" && labels;
  }, POLL).then((h) => h.jsonValue(), () => null);
  check("Settings switches camera + mic on the live connection", !!switched, JSON.stringify(switched ?? (await senderLabels(a))));
  const sameConn = await a.evaluate(() => window.__pcMark.connectionState === "connected");
  check("Same peer connection stays connected", sameConn && (await a.evaluate(() => window.__pcs.length)) === pcBefore);
  const framesBefore = (await inbound(b)).frames;
  await sleep(2000);
  const framesAfter = (await inbound(b)).frames;
  check("B keeps receiving video after the switch", framesAfter > framesBefore + 20, `${framesBefore} → ${framesAfter}`);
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
  const offersAfter = { a: await a.evaluate(() => window.__offers), b: await b.evaluate(() => window.__offers) };
  check("No renegotiation for any switch or toggle", offersAfter.a === offersBefore.a && offersAfter.b === offersBefore.b, JSON.stringify({ offersBefore, offersAfter }));

  // ---------- Unplugging the camera ----------
  await a.evaluate(() => {
    const t = window.__pcMark.getTransceivers()[1].sender.track;
    window.__unplugged = t;
    t.stop();
    t.dispatchEvent(new Event("ended")); // what the browser fires when a device disappears
  });
  const recovered = await a.waitForFunction(() => {
    const t = window.__pcMark.getTransceivers()[1].sender.track;
    return t && t !== window.__unplugged && t.readyState === "live";
  }, POLL).then(() => true, () => false);
  check("Unplugged camera: falls back to another device, call continues", recovered && (await a.evaluate(() => window.__pcMark.connectionState)) === "connected");

  // ---------- Room full ----------
  const c = await newPage(browser, "C");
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
  // Both tabs share one browser profile, so Bob's saved name replaced Alice's.
  await a.evaluate(() => localStorage.setItem("huddlr:displayName", "Alice"));
  await a.reload();
  await a.waitForFunction(() => document.querySelector("input[autocomplete=name]")?.value === "Alice", POLL);
  await a.waitForFunction(() => document.querySelector("video")?.videoWidth > 0, POLL);
  await a.bringToFront(); await a.click("button[type=submit]");
  const reconnected = await Promise.all([a, b].map((p) =>
    p.waitForFunction(() => document.querySelectorAll("video").length === 2 && window.__pcs.some((pc) => pc.connectionState === "connected"), POLL)
      .then(() => true, () => false)));
  check("Alice can rejoin and both reconnect", reconnected.every(Boolean));
  // ---------- Collaboration: share while others chat, raise hands and talk ----------
  const offersBeforeShare = await Promise.all([a, b].map((p) => p.evaluate(() => window.__offers)));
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
  const aSlots = await a.evaluate(() => {
    const pc = window.__pcs.find((p) => p.connectionState === "connected");
    const [, cam, scr] = pc.getTransceivers();
    return { camera: cam.sender.track?.readyState, screen: scr.sender.track?.label ?? null };
  });
  check("Present: camera keeps running alongside the screen track", aSlots.camera === "live" && /screen/.test(aSlots.screen ?? ""), JSON.stringify(aSlots));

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
  check("Chat: badge clears when the panel opens", !(await b.$("[data-testid=chat-unread]")));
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
  await a.click("button[aria-label=People]");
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
    const pc = window.__pcs.find((p) => p.connectionState === "connected");
    const t = pc.getTransceivers()[2].sender.track;
    t.stop();
    t.dispatchEvent(new Event("ended"));
  });
  const aStopped = await a.waitForFunction(() => !document.body.innerText.includes("presenting to everyone"), POLL).then(() => true, () => false);
  await b.bringToFront();
  const bStopped = await b.waitForFunction(() => !document.body.innerText.includes("is presenting") && !document.querySelector("[data-tile=\"Alice's screen\"]"), POLL).then(() => true, () => false);
  check("Stop sharing (browser button): spotlight closes for everyone", aStopped && bStopped);
  const afterStop = await a.evaluate(() => {
    const pc = window.__pcs.find((p) => p.connectionState === "connected");
    const [, cam, scr] = pc.getTransceivers();
    return { camera: cam.sender.track?.readyState, screen: scr.sender.track };
  });
  check("Stop sharing: camera is unaffected", afterStop.camera === "live" && afterStop.screen === null, JSON.stringify(afterStop));
  const offersAfterShare = await Promise.all([a, b].map((p) => p.evaluate(() => window.__offers)));
  check("Sharing needs no renegotiation", JSON.stringify(offersBeforeShare) === JSON.stringify(offersAfterShare));
  check("Present: Bob can share once Alice has stopped", !(await b.$eval("button[aria-label=Present]", (el) => el.disabled)));

  await b.close();
  const aWaiting = await a.waitForSelector("::-p-text(Waiting for others...)", POLL).then(() => true, () => false);
  check("Closing Bob's tab removes him for Alice", aWaiting);
  await browser.close();

  // ---------- Error states ----------
  // Permission denied, then granted, then "Try again".
  browser = await launch();
  const cdp = await browser.target().createCDPSession();
  const setPerm = (setting) => Promise.all(["camera", "microphone"].map((name) =>
    cdp.send("Browser.setPermission", { origin: BASE, permission: { name }, setting })));
  await setPerm("denied");
  const d = await newPage(browser, "D");
  await d.goto(`${BASE}/room/${room}-denied`);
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
  await e.goto(`${BASE}/room/${room}-inuse`);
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
  await f.goto(`${BASE}/room/${room}-nocam`);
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
