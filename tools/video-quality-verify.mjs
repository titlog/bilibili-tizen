/* 播放面板「画质」(11-08, from PRs #11 / #18): a cap for the video on screen
 * only. Runs the real settings.js and app.js functions in a sandbox:
 *   - the choices are one per distinct outcome, named by the tier the video gets;
 *   - the pick reaches Settings.qnCap() (player.js builds the manifest under it)
 *     but never the settings page's saved cap, and never another video;
 *   - a prefetch asked under another cap is not used.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const read = (f) => fs.readFileSync(fileURLToPath(new URL("../app/js/" + f, import.meta.url)), "utf8");
const app = read("app.js");
const anchor = "    window.onload = function () {";
assert.equal(app.split(anchor).length, 2, "app.js test hook location changed");
const hooked = app.replace(anchor, `
    window.__qualityTest = {
        choices: videoQualityChoices,
        setVideoQn: setVideoQn,
        qnCap: qnCap,
        qnCapFor: qnCapFor,
        setPlaying: function (p) { playing = p; },
        putPrefetch: function (key, e) { prefetched[key] = e; },
        takePrefetch: takePrefetch,
        prefetchKey: prefetchKey
    };
` + anchor);

const store = {};
const logged = [];
let unusableNow = [];
const sandbox = {
  window: {}, console, Date, Math, JSON, String, Number, Array, Object, RegExp,
  parseInt, parseFloat, isFinite, setTimeout, clearTimeout,
  localStorage: { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } },
  document: { getElementById: () => null, addEventListener: () => {}, body: {} },
  HoldSpeed: { create: () => ({ key: () => false, begin() {}, cancel() {}, interrupt() {} }) }, /* hold-speed-verify drives the real one */
  Nav: { onKey: () => {}, onBack: () => {} },
  Player: { on: () => {}, unusableQns: () => unusableNow },
  Accounts: { activeId: () => "person-1" },
  Diag: { record: (kind, detail) => { logged.push(kind + ": " + detail); }, plain: (d) => d },
  REPORT_TO: "",
};
vm.createContext(sandbox);
vm.runInContext(read("settings.js"), sandbox, { filename: "settings.js" });
vm.runInContext(hooked, sandbox, { filename: "app.js" });
const T = sandbox.window.__qualityTest;
const S = sandbox.Settings;
const names = (list) => list.map((c) => c.value + "=" + c.label).join(" ");

/* One per outcome: 4K's step gets 1080P60 here; 1080P+'s and 1080P's both get
 * 1080P, so it is offered once, as the lower cap. */
T.setPlaying({ detail: { bvid: "BVa" }, tiers: [116, 80, 64, 32, 16] });
assert.equal(names(T.choices()), "120=1080P60 80=1080P 64=720P 32=480P");
/* A single-file video: its accept list. */
T.setPlaying({ detail: { bvid: "BVa" }, accept: [64, 32, 16] });
assert.equal(names(T.choices()), "64=720P 32=480P");
/* Nothing known yet: the settings page's steps. */
T.setPlaying({ detail: { bvid: "BVa" } });
assert.equal(T.choices().length, 5);

/* The pick: the playing video's cap and Settings.qnCap(), not the saved one,
 * not another video's. */
S.set("maxQn", 80);
T.setPlaying({ detail: { bvid: "BVa" } });
T.setVideoQn("BVa", 32);
assert.equal(T.qnCap(), 32);
assert.equal(S.qnCap(), 32, "player.js reads Settings.qnCap(): it must see the pick");
assert.equal(S.savedQnCap(), 80, "the settings page's cap must not move");
assert.equal(T.qnCapFor("BVb"), 80, "another video is asked for under the saved cap");
T.setVideoQn("", 0);
assert.equal(S.qnCap(), 80, "back to 自动: the saved cap again");
assert.equal(T.qnCap(), 80);

/* A prefetch made before the pick is that cap's answer: not used after it. */
T.setVideoQn("BVa", 32);
T.putPrefetch(T.prefetchKey("BVa", 1), { at: Date.now(), qn: 80 });
assert.equal(T.takePrefetch("BVa", 1), null, "a prefetch asked under qn80 must not serve a qn32 pick");
assert.ok(logged.some((l) => /不是现在的 qn32/.test(l)), "and the log says why");
T.putPrefetch(T.prefetchKey("BVa", 2), { at: Date.now(), qn: 32 });
assert.ok(T.takePrefetch("BVa", 2), "a prefetch under the same cap is used");
T.putPrefetch(T.prefetchKey("BVb", 3), { at: Date.now(), qn: 80 });
assert.ok(T.takePrefetch("BVb", 3), "another video's prefetch under the saved cap is used");
T.setVideoQn("", 0);

/* Tiers this set's player dropped are not offered (k3rpfhtm, 12-13): 4K was
 * picked six times and played 1080P each time. */
unusableNow = [120];
T.setPlaying({ detail: { bvid: "BVa" }, tiers: [120, 116, 112, 80, 64, 32, 16] });
assert.equal(names(T.choices()), "120=1080P60 112=1080P+ 80=1080P 64=720P 32=480P", "no 4K, its step maps to the best usable tier");
unusableNow = [120, 116, 112, 80, 64, 32, 16];
assert.equal(T.choices().length, 5, "a list emptied by it is ignored (as if unknown)");
unusableNow = [];

console.log("✓ video quality: choices per outcome, the pick reaches player.js and not the settings page, stale prefetch dropped, dropped tiers not offered");

/* ---- player.js: which of Shaka's two Tizen gates dropped the top tier, said once ---- */
{
  const logs = [], events = [];
  let variants = [], sized = () => true;
  class FakeShaka {
    static isBrowserSupported() { return true; }
    attach() {} configure() {} getConfiguration() { return { streaming: { retryParameters: {} } }; }
    addEventListener() {}
    getNetworkingEngine() { return { registerRequestFilter() {}, registerResponseFilter() {} }; }
    load() { return Promise.resolve(); } unload() { return Promise.resolve(); }
    getVariantTracks() { return []; } getManifest() { return { variants }; }
    getBufferedInfo() { return { video: [], audio: [] }; } seekRange() { return { start: 0, end: 0 }; }
    getStats() { return {}; } isBuffering() { return false; } trickPlay() {} cancelTrickPlay() {}
  }
  const node = () => ({ className: "", style: {}, listeners: {}, addEventListener() {}, removeEventListener() {}, removeAttribute() {},
                        setAttribute() {}, load() {}, pause() {}, play() { return Promise.resolve(); }, appendChild() {},
                        buffered: { length: 0 }, querySelector: () => null, querySelectorAll: () => [] });
  const nodes = {};
  const c = vm.createContext({
    console, Promise, Math, JSON, String, Number, Array, Object, RegExp, Error, isFinite, parseInt, parseFloat,
    encodeURIComponent, decodeURIComponent, Date, setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    document: { getElementById: (id) => (nodes[id] ||= node()), body: node(), hidden: false, addEventListener() {},
                querySelector: () => null, querySelectorAll: () => [], createElement: node },
    navigator: { userAgent: "Mozilla/5.0 (SMART-TV; LINUX; Tizen 5.5)" }, REPORT_TO: "", SELFTEST: false,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    Blob: class {}, URL: { createObjectURL: () => "blob:x", revokeObjectURL() {} },
    MediaSource: { isTypeSupported: (q) => (/width=/.test(q) ? sized(q) : true) },
    XMLHttpRequest: class { open() {} send() {} setRequestHeader() {} },
    performance: { getEntriesByType: () => [] },
    Diag: { record: (k, l) => logs.push(l), plain: (x) => x, priv: (x) => x },
    Auth: { isLoggedIn: () => true, accessKey: () => "k" },
    webapis: { productinfo: { is8KPanelSupported() { return false; },
                              isUdPanelSupported() { const e = new Error("Permission denied"); e.name = "SecurityError"; throw e; } } },
    shaka: { Player: FakeShaka, polyfill: { installAll() {} }, net: { NetworkingEngine: { RequestType: { MANIFEST: 0, SEGMENT: 1 } } } },
  });
  c.window = c; c.addEventListener = () => {};
  for (const f of ["settings.js", "mpd.js", "player.js"]) { vm.runInContext(read(f), c, { filename: f }); }
  c.Player.on((k, d) => { if (k === "log") { logs.push(d); } else { events.push({ k, d }); } });
  const Q = ".m4s?deadline=4102444800&upsig=x";
  const rep = (id, codecs, w, h, bw) => ({ id, codecs, bandwidth: bw, width: w, height: h, frameRate: "29.970",
    urls: ["https://upos-hz-mirrorakam.akamaized.net/x/" + id + Q], segments: { init: "0-900", index: "901-1200" } });
  const dash = () => ({ duration: 600, deadline: 4102444800,
    video: [rep(120, "hvc1.2.4.L153.90", 3840, 2160, 14200000), rep(80, "hvc1.1.6.L120.90", 1920, 1080, 5300000),
            rep(64, "hvc1.1.6.L93.90", 1280, 720, 2400000), rep(80, "avc1.640032", 1920, 1080, 6000000)],
    audio: [{ id: 30280, codecs: "mp4a.40.2", bandwidth: 320000, urls: ["https://upos-hz-mirrorakam.akamaized.net/a" + Q], segments: { init: "0-900", index: "901-1200" } }] });
  const flush = async () => { for (let i = 0; i < 60; i++) { await Promise.resolve(); } };
  const variant = (id, h, allowed) => ({ video: { originalId: String(id), height: h }, allowedByApplication: allowed });

  /* The hardware cap: the 4K variant is still in Shaka's manifest, not allowed. */
  variants = [variant(120, 2160, false), variant(80, 1080, true), variant(64, 720, true)];
  c.Player.startTiming(); c.Player.playDash(dash(), 0); await flush();
  const line = logs.find((l) => /^画质：清单最高 qn120/.test(l)) || "";
  assert.match(line, /^画质：清单最高 qn120（3840x2160 hvc1\.2\.4\.L153\.90），播放器能用的最高 qn80（1920x1080）；被硬件分辨率上限挡住 qn120（没有 systeminfo\.getMaxVideoResolution，is8KPanelSupported=false，isUdPanelSupported 抛错（SecurityError Permission denied） → Shaka 按 1920x1080）；带尺寸问解码器：3840x2160 hvc1\.2\.4\.L153\.90@30 14200kbps=是$/, line);
  assert.deepEqual([...c.Player.unusableQns()], [120]);
  assert.deepEqual(JSON.parse(JSON.stringify(events.find((e) => e.k === "tiercap").d)), { dropped: [120], kept: 80 });
  /* Same video, same answer: not logged again. */
  c.Player.playDash(dash(), 0); await flush();
  assert.equal(logs.filter((l) => /^画质：清单最高/.test(l)).length, 1, "said once per video");
  /* The decoder gate: the variant is gone from Shaka's manifest. */
  variants = [variant(80, 1080, true), variant(64, 720, true)];
  sized = () => false;
  const d2 = dash(); d2.video[0].urls = ["https://upos-hz-mirrorakam.akamaized.net/y/120" + Q];
  c.Player.stop(); c.Player.playDash(Object.assign(d2, { cid: 2 }), 0); await flush();
  assert.ok(logs.some((l) => /^画质：清单最高 qn120.*播放器能用的最高 qn80（1920x1080）；解码问询说不行、整条删掉 qn120；带尺寸问解码器：3840x2160 .*=否$/.test(l)),
            logs.filter((l) => /^画质：/.test(l)).join(" | "));
  /* A later manifest whose 4K tier Shaka keeps clears the lesson. */
  variants = [variant(120, 2160, true), variant(80, 1080, true), variant(64, 720, true)];
  c.Player.stop(); c.Player.playDash(dash(), 0); await flush();
  assert.deepEqual([...c.Player.unusableQns()], []);
  console.log("✓ 4K on old Tizen: the dropped tier, which gate dropped it (hardware cap with the probe's steps, or the decoder question), said once; a kept 4K clears it");
}
