/* A tier is not given up over a full buffer (2027-01-02, issue #26: 「4K 會突然
 * 掉幀至 1080，甚至 720」 on a gigabit line).
 *
 *   node tools/tier-verify.mjs            the vendored Shaka's own choice of tier
 *                                         under player.js, fake clock; in check.sh
 *   node tools/tier-verify.mjs --browser  real Chrome, real playback from this
 *                                         machine, slowed down on cue, with and
 *                                         without the rule (a minute and a quarter)
 *   node tools/tier-verify.mjs --serve    the same files in real 4K for a
 *                                         television (zsh tools/deploy.sh --dip), port 8104
 *
 * The last two want ffmpeg with x265; --browser the Playwright Chrome. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import vm from "node:vm";

const APP = fileURLToPath(new URL("../app/", import.meta.url)), read = (f) => fs.readFileSync(APP + f, "utf8");
const serve = process.argv.includes("--serve"), browser = process.argv.includes("--browser");
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

if (!serve && !browser) { await inNode(); process.exit(0); }

/* ---------------- the real SimpleAbrManager, a fake everything else ---------------- */
async function inNode() {
  let now = 1_800_000_000_000, n = 0, cfg = null;
  const logs = [], nodes = {};
  const node = (id) => (nodes[id] ||= { id, style: {}, className: "", currentTime: 100, duration: 2000, readyState: 4, playbackRate: 1, seeking: false, paused: false, ahead: 0,
    get buffered() { return { length: 1, start: () => this.currentTime - 10, end: () => this.currentTime + this.ahead }; },
    addEventListener() {}, removeEventListener() {}, removeAttribute() {}, setAttribute() {}, load() {}, pause() {}, play: () => Promise.resolve(), appendChild() {}, canPlayType: () => "" });
  const c = vm.createContext({
    console, Promise, navigator: { userAgent: "Chrome/120", onLine: true }, location: { protocol: "http:", href: "http://x/" }, REPORT_TO: "", SELFTEST: false,
    document: { getElementById: node, body: node("body"), createElement: () => node("x" + (++n)), addEventListener() {}, querySelectorAll: () => [] },
    Date: class extends Date { constructor(...a) { super(...(a.length ? a : [now])); } static now() { return now; } },
    setTimeout: () => ++n, clearTimeout() {}, setInterval: () => ++n, clearInterval() {}, performance: { getEntriesByType: () => [] },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} }, URL: { createObjectURL: () => "blob:x", revokeObjectURL() {} }, Blob: class {},
    MediaSource: { isTypeSupported: () => true }, XMLHttpRequest: class { open() {} send() {} setRequestHeader() {} },
    Diag: { record: (k, l) => logs.push(l), plain: (x) => x, priv: (x) => x }, Auth: { isLoggedIn: () => false, accessKey: () => "" }, API: { reachable() {} },
  });
  c.window = c.self = c; c.addEventListener = () => {};
  vm.runInContext(read("vendor/shaka-player.compiled.js"), c, { filename: "shaka" });
  const Manager = c.shaka.abr.SimpleAbrManager;
  c.shaka.polyfill.installAll = () => {};
  c.shaka.Player = class {
    static isBrowserSupported() { return true; }
    attach() {} configure(x) { if (x && x.abrFactory) { cfg = x; } } getConfiguration() { return { streaming: { retryParameters: {} } }; } addEventListener() {}
    getNetworkingEngine() { return { registerRequestFilter() {}, registerResponseFilter() {} }; }
    load() { return Promise.resolve(); } unload() { return Promise.resolve(); } getVariantTracks() { return []; } getManifest() { return null; } getStats() { return {}; } setMaxHardwareResolution() {}
  };
  for (const f of ["settings.js", "mpd.js", "player.js"]) { vm.runInContext(read("js/" + f), c, { filename: f }); }
  c.Player.on((k, d) => { if (k === "log") { logs.push(d); } });

  const ABR = { enabled: true, useNetworkInformation: true, defaultBandwidthEstimate: 6e6, switchInterval: 8, bandwidthUpgradeTarget: .85, bandwidthDowngradeTarget: .95, cacheLoadThreshold: 20, minTimeToSwitch: 0,
    restrictions: { minWidth: 0, maxWidth: Infinity, minHeight: 0, maxHeight: Infinity, minPixels: 0, maxPixels: Infinity, minFrameRate: 0, maxFrameRate: Infinity, minBandwidth: 0, maxBandwidth: Infinity, minChannelsCount: 0, maxChannelsCount: Infinity },
    advanced: { minTotalBytes: 128000, minBytes: 16000, fastHalfLife: 2, slowHalfLife: 5 } };
  const v = node("html5-video"), all = [[64, 1280, 720, 0.8e6], [80, 1920, 1080, 2.6e6], [120, 3840, 2160, 7.2e6]].map(([id, width, height, bandwidth]) => ({ id, bandwidth, video: { width, height }, audio: {} }));
  /* A video open at 4K over a good link; `top` is what its best tier claims. */
  function open(own = true, top = 7.2e6) {
    const r = (id, w, h, bw, f) => ({ id, codecs: "hev1.1.6.L150.90", width: w, height: h, frameRate: "25", bandwidth: bw, urls: ["https://a/upgcxcode/1/1/1/1-1-" + f + ".m4s?x=1"], segments: { init: "0-9", index: "10-99" } });
    c.Player.stop();
    c.Player.playDash({ duration: 2000, video: [r(120, 3840, 2160, top, "120"), r(80, 1920, 1080, 2.6e6, "80"), { ...r(80, 1920, 1080, 3e6, "81"), codecs: "avc1.640032" }], audio: [{ ...r(30280, 0, 0, 128000, "a"), codecs: "mp4a.40.2" }] }, 0);
    assert.ok(cfg && cfg.abrFactory, "player.js hands Shaka its own manager");
    const m = own ? cfg.abrFactory() : new Manager(), got = [];
    m.configure(ABR); m.init((x) => got.push(x.video.height)); m.setVariants(all); m.enable();
    v.playbackRate = 1; v.ahead = 83;
    const feed = (mbit, secs) => { for (let i = 0; i < secs * 2; i++) { now += 500; m.segmentDownloaded(500, mbit * 1e6 / 8 / 2, true); } };
    m.chooseVariant(); feed(30, 20); got.length = 0; logs.length = 0;
    const at = () => got.at(-1) || 2160;
    return { m, got, feed, at };
  }
  let checks = 0; const check = (s) => { checks++; console.log("  ✓ " + s); };

  let p = open(false); p.feed(1, 10); assert.ok(p.at() < 2160, "Shaka alone gives 4K up with 83 s in the buffer — or this check shows nothing");
  p = open(); p.feed(1, 30); assert.equal(p.at(), 2160, "83 s ahead: " + p.got);
  assert.equal(logs.filter((l) => /^画质先不降：网速估 \d+kbps，前方缓冲 83s，原来那档要 7200kbps$/.test(l)).length, 1, logs.join("\n"));
  check("前方还有 83 秒缓冲、网速掉到 1 Mbit/s：留在 4K，日志一行（Shaka 自己会掉）");
  v.ahead = 19; p.feed(1, 10); assert.ok(p.at() < 2160, "19 s ahead: " + p.got);
  assert.match(c.Player.loweredBy(), /^网速估 \d+kbps，前方缓冲 19s$/);
  v.ahead = 60; p.feed(30, 40); assert.equal(p.at(), 2160, "back up: " + p.got);
  check("缓冲不到 20 秒照降，写明为什么；网速回来就升回 4K");
  p = open(); v.ahead = 30; v.playbackRate = 2; p.feed(1, 10); assert.ok(p.at() < 2160, "30 s at 2x is 15: " + p.got);
  check("2 倍速下 30 秒缓冲只算 15 秒");
  p = open(); p.m.setVariants(all.slice(0, 2)); p.feed(30, 10); assert.equal(p.at(), 1080, String(p.got));
  assert.match(c.Player.loweredBy(), /^原来那档暂时取不到，/);
  check("那一档不在了（Shaka 停用了它）：缓冲再多也换");
  p = open(true, 20e6); v.ahead = 17; p.feed(1, 10); assert.equal(p.at(), 2160, "a 32 s goal holds from 16: " + p.got);
  v.ahead = 15; p.feed(1, 10); assert.ok(p.at() < 2160, String(p.got));
  check("20 Mbit/s 的 4K 缓冲目标只有 32 秒：一半以上就不降");
  p = open(); p.m.stop(); p.m.init(() => {}); p.m.setVariants(all); logs.length = 0; p.feed(1, 5);
  p.m.chooseVariant(); assert.ok(p.m.chooseVariant().video.height < 2160, "the next video starts from its own choice");
  check("下一个视频不受上一个的档影响");
  console.log("ok — " + checks + " 项");
}

/* ---------------- files, and a server that slows down on cue ---------------- */
const run = promisify(execFile), SCALE = serve ? 1 : 4, LOOPS = 15;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tier-"));
process.on("exit", () => fs.rmSync(dir, { recursive: true, force: true }));
process.on("SIGINT", () => process.exit(0)); process.on("SIGTERM", () => process.exit(0));
const MP4 = ["-movflags", "+frag_keyframe+empty_moov+default_base_moof+global_sidx"];
const TIERS = [[120, 3840, 2160, 6000], [112, 1920, 1080, 2100], [80, 1920, 1080, 1300], [64, 1280, 720, 700]];
await Promise.all(TIERS.map(async ([id, w, h, k]) => {
  await run("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `testsrc2=size=${w / SCALE}x${h / SCALE}:rate=25`, "-t", "12", "-c:v", "libx265", "-preset", "ultrafast",
    "-x265-params", `log-level=error:keyint=100:min-keyint=100:scenecut=0:open-gop=0:bframes=0:pools=3:strict-cbr=1:vbv-maxrate=${k}:vbv-bufsize=${k}`, "-b:v", k + "k", "-tag:v", "hvc1", "-pix_fmt", "yuv420p", `${dir}/s${id}.mp4`]);
  await run("ffmpeg", ["-v", "error", "-y", "-stream_loop", String(LOOPS - 1), "-i", `${dir}/s${id}.mp4`, "-c", "copy", "-tag:v", "hvc1", ...MP4, `${dir}/${id}.mp4`]);
}).concat(run("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100", "-t", String(12 * LOOPS), "-c:a", "aac", "-b:a", "128k", "-frag_duration", "4000000", ...MP4, `${dir}/a.mp4`])));
const files = {};
for (const f of [...TIERS.map((t) => String(t[0])), "a"]) {
  const d = fs.readFileSync(`${dir}/${f}.mp4`), at = {};
  for (let p = 0; p < d.length && !(at.moov && at.sidx);) { const len = d.readUInt32BE(p); at[d.toString("latin1", p + 4, p + 8)] = [p, len]; p += len; }
  files[f] = { d, bw: Math.round(d.length * 8 / (12 * LOOPS)), segments: { init: "0-" + (at.moov[0] + at.moov[1] - 1), index: at.sidx[0] + "-" + (at.sidx[0] + at.sidx[1] - 1) } };
}
console.log("各档 kbps：" + Object.entries(files).map(([k, x]) => k + "=" + Math.round(x.bw / 1000)).join(" "));
const PAGE = `<video id="html5-video" muted></video><script>var REPORT_TO="",SELFTEST=false,logs=[],Diag={record:function(k,l){logs.push(l)},plain:function(x){return x},priv:function(x){return x}},Auth={isLoggedIn:function(){return false},accessKey:function(){return ""}};</script>
<script src="/vendor/shaka-player.compiled.js"></script><script src="/js/settings.js"></script><script src="/js/mpd.js"></script><script src="/js/player.js"></script><script>Player.on(function(k,d){if(k==="log"){logs.push(d)}});</script>`;
/* /rate?x=0.6: from now on 0.6 times what the 4K file needs. */
async function server(port) {
  const s = { x: 3, asked: [] };
  const srv = http.createServer(async (q, r) => {
    const u = new URL(q.url, "http://" + q.headers.host), f = path.basename(u.pathname, ".mp4");
    const head = { "access-control-allow-origin": "*", "access-control-allow-headers": "range", "access-control-expose-headers": "content-range,content-length" };
    if (q.method === "OPTIONS") { r.writeHead(204, head); return r.end(); }
    if (u.pathname === "/rate") { s.x = Number(u.searchParams.get("x")) || 3; console.log("    线路 = 4K 所需的 " + s.x + " 倍"); r.writeHead(200, head); return r.end("ok"); }
    if (u.pathname === "/sets.json") { r.writeHead(200, { ...head, "content-type": "application/json" }); return r.end(JSON.stringify({ good: dash("http://" + q.headers.host) })); }
    if (/^\/(js|vendor)\/[\w.-]+$/.test(u.pathname)) { r.writeHead(200, { "content-type": "text/javascript" }); return r.end(read(u.pathname.slice(1))); }
    if (!u.pathname.startsWith("/m/") || !files[f]) { r.writeHead(200, { ...head, "content-type": "text/html; charset=utf-8" }); return r.end(PAGE); }
    const d = files[f].d, m = /bytes=(\d+)-(\d*)/.exec(q.headers.range || "bytes=0-"), a = +m[1], b = Math.min(m[2] ? +m[2] : Infinity, d.length - 1);
    if (f !== "a" && b - a > 20000) { s.asked.push(f); }
    r.writeHead(206, { ...head, "content-type": "video/mp4", "content-range": `bytes ${a}-${b}/${d.length}`, "content-length": b - a + 1 });
    await sleep(40);
    for (let p = a; p <= b && !r.destroyed;) { const n = Math.min(Math.round(s.x * files["120"].bw / 8 * 0.05), b - p + 1); r.write(d.subarray(p, p + n)); p += n; await sleep(50); }
    r.end();
  });
  await new Promise((ok) => srv.listen(port || 0, ok));
  s.base = "http://127.0.0.1:" + srv.address().port; s.close = () => { srv.closeAllConnections(); srv.close(); };
  return s;
}
function dash(base) {
  const rep = (f, x) => ({ ...x, bandwidth: files[f].bw, urls: [`${base}/m/${f}.mp4`], segments: files[f].segments });
  return { duration: 12 * LOOPS, video: TIERS.map(([id, w, h]) => rep(String(id), { id, codecs: id === 120 ? "hvc1.1.6.L150.90" : "hvc1.1.6.L120.90", width: w, height: h, frameRate: "25" })),
    audio: [rep("a", { id: 30280, codecs: "mp4a.40.2" })] };
}
if (serve) { await server(8104); console.log("测试片在 http://<这台电脑>:8104/sets.json，等电视来拿"); await new Promise(() => {}); }

const { chromium } = createRequire(os.homedir() + "/code/tizen/douyin-tizen/spike/desktop-harness/package.json")("playwright-core");
const br = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required", "--disable-background-timer-throttling", "--disable-renderer-backgrounding"],
  executablePath: os.homedir() + "/Library/Caches/ms-playwright/chromium-1217/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing" });
/* `rates`: [second, times the 4K rate]. What was on screen each second, and how long it stood still. */
async function watch({ own = true, rates, secs }) {
  const s = await server(), ctx = await br.newContext(), pg = await ctx.newPage(); let threw = "";
  pg.on("pageerror", (e) => { threw = threw || e.message; });
  if (!own) { await pg.route("**/js/player.js", (r) => r.fulfill({ contentType: "text/javascript", body: read("js/player.js").replace("abrFactory: tierKeeper,", "") })); }
  await pg.goto(s.base + "/"); await pg.evaluate((d) => Player.playDash(d, 0), dash(s.base));
  const o = { seen: [], odd: 0, still: 0, aheadAt: [] }; let last = -1;
  for (let t = 0; t < secs; t++) {
    for (const [at, x] of rates) { if (at === t) { s.x = x; } }
    await sleep(1000);
    const q = await pg.evaluate(() => { const v = document.getElementById("html5-video"); return { t: v.currentTime, h: Player.shownHeight(), el: v.videoHeight, a: v.buffered.length ? v.buffered.end(v.buffered.length - 1) - v.currentTime : 0 }; });
    if (t > 3 && q.t - last < 0.3) { o.still++; } last = q.t; o.seen.push(q.h); if (q.h !== q.el * SCALE) { o.odd++; } o.aheadAt.push(Math.round(q.a));
  }
  o.logs = await pg.evaluate(() => logs); o.asked = s.asked; o.threw = threw; o.why = await pg.evaluate(() => Player.loweredBy());
  await ctx.close(); s.close(); return o;
}
/* Early, with half a minute in hand: what was fetched low is seen when the buffer gets there. */
const dip = [[14, 0.6], [29, 3]], slow = [[14, 0.35]], secs = 66;
const [was, is, gone, lasting] = await Promise.all([watch({ own: false, rates: dip, secs }), watch({ rates: dip, secs }), watch({ own: false, rates: slow, secs }), watch({ rates: slow, secs })]);
await br.close();
let failed = 0;
const low = (o) => o.seen.slice(5).filter((h) => h && h < 2160).length, tell = (o) => `低于 4K ${low(o)} 秒，停住 ${o.still} 秒，和 videoHeight 不一样 ${o.odd} 秒，出事时缓冲 ${o.aheadAt[13]} 秒；` + o.logs.filter((l) => /画质先不降|画质切到/.test(l)).join(" | ") + (o.threw ? " 报错 " + o.threw : "");
const check = (ok, name, o) => { if (!ok) { failed++; } console.log((ok ? "  ✓ " : "  ✗ ") + name + " — " + tell(o)); };
check(low(was) > 0, "没有这条规矩：线路慢 15 秒就掉", was);
check(!low(is) && !is.still && !is.threw && is.logs.some((l) => /画质先不降/.test(l)), "有：一直是 4K，没停过", is);
check(low(gone) > 0 && !gone.still, "没有这条规矩：线路一直慢", gone);
check(lasting.asked.some((f) => f !== "120") && low(lasting) > 0 && !lasting.still && /前方缓冲/.test(lasting.why), "有：一直慢就照样降，没停过", lasting);
/* A second at each change of tier is the sampling; the first two are the start. */
check([was, is, gone, lasting].every((o) => o.odd <= 2 + o.logs.filter((l) => /画质切到/.test(l)).length), "shownHeight() 说的就是屏幕上的（在这里 videoHeight 是准的，电视上不是）", was);
process.exit(failed ? 1 : 0);
