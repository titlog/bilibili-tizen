/* 播放面板「画质」(11-08, from PRs #11 / #18): a cap for the video on screen
 * only. Runs the real settings.js and app.js functions in a sandbox:
 *   - the choices are one per distinct outcome, named by the tier the video gets;
 *   - the pick reaches Settings.qnCap() (player.js builds the manifest under it)
 *     but never the settings page's saved cap, and never another video;
 *   - a prefetch asked under another cap is not used;
 *   - 「4K SDR 增强」 (#26) stands beside 4K on the episodes that have it, and a
 *     pick made in a season goes on to its other episodes, and nowhere else.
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
        picked: function () { return pickedChoice(videoQualityChoices()); },
        keepSeasonQn: keepSeasonQn,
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

/* 「SDR增强」 (#26): beside 4K, which then goes by the web's name for it. */
const ladder = [122, 120, 112, 80, 64, 32, 16];
S.set("maxQn", 120);
T.setPlaying({ detail: { bvid: "ep1", epId: 1, seasonId: 9 }, tiers: ladder });
assert.equal(names(T.choices()), "120=4K 超高清 122=4K SDR 增强 112=1080P+ 80=1080P 64=720P 32=480P");
assert.equal(T.picked(), "0");
T.setPlaying({ detail: { bvid: "ep2", epId: 2, seasonId: 9 }, tiers: ladder.slice(1) });
assert.equal(names(T.choices()), "120=4K 112=1080P+ 80=1080P 64=720P 32=480P", "no such tier: nothing changes");
unusableNow = [120];
T.setPlaying({ detail: { bvid: "ep1", epId: 1, seasonId: 9 }, tiers: ladder });
assert.ok(!/SDR|4K/.test(names(T.choices())), "a set that cannot play 4K is not offered its other look");
unusableNow = [122];
assert.equal(names(T.choices()), "120=4K 112=1080P+ 80=1080P 64=720P 32=480P", "nor one whose player dropped it");
unusableNow = [];
/* The pick reaches player.js, and the settings page cannot hold it. */
T.setVideoQn("ep1", 122, 9);
assert.equal(S.qnCap(), 122); assert.equal(S.savedQnCap(), 120);
assert.ok(S.qnSteps().indexOf(122) < 0);
assert.equal(T.picked(), "122");
/* The next episode of the season: kept, and asked for. */
T.keepSeasonQn({ bvid: "ep2", epId: 2, seasonId: 9 });
T.setPlaying({ detail: { bvid: "ep2", epId: 2, seasonId: 9 }, tiers: ladder.slice(1) });
assert.equal(T.qnCap(), 122); assert.equal(S.qnCap(), 122);
assert.equal(T.picked(), "120", "an episode without it: what is lit is what plays");
T.setPlaying({ detail: { bvid: "ep3", epId: 3, seasonId: 9 }, tiers: ladder });
T.keepSeasonQn({ bvid: "ep3", epId: 3, seasonId: 9 });
assert.equal(T.picked(), "122", "and the one after that has it again");
/* Anything else drops it: another season, an upload, and a pick made on an
 * upload never goes anywhere. */
T.keepSeasonQn({ bvid: "ep9", epId: 90, seasonId: 10 });
assert.equal(S.qnCap(), 120, "another season");
T.setVideoQn("ep1", 32, 9); T.keepSeasonQn({ bvid: "ep2", epId: 2, seasonId: 9 });
assert.equal(S.qnCap(), 32, "any pick, not only the new one");
T.keepSeasonQn({ bvid: "BVa" });
assert.equal(S.qnCap(), 120, "an upload in between");
T.setVideoQn("BVa", 32); T.keepSeasonQn({ bvid: "BVb" });
assert.equal(S.qnCap(), 120, "an upload's pick is that upload's");
T.setVideoQn("BVa", 32); T.keepSeasonQn({ bvid: "BVa" });
assert.equal(S.qnCap(), 32, "the same video again (the reopen that applies the pick)");
T.keepSeasonQn(null);
assert.equal(S.qnCap(), 120);
S.set("maxQn", 80);

console.log("✓ video quality: choices per outcome, the pick reaches player.js and not the settings page, stale prefetch dropped, dropped tiers not offered; SDR 增强 beside 4K, a season keeps its pick");

/* ---- player.js: which of Shaka's two Tizen gates dropped the top tier, said once ---- */
{
  const logs = [], events = [], limits = [];
  let variants = [], sized = () => true;
  class FakeShaka {
    static isBrowserSupported() { return true; }
    attach() {} configure() {} setMaxHardwareResolution(w, h) { limits.push(w + "x" + h); } getConfiguration() { return { streaming: { retryParameters: {} } }; }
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

  /* The panel limit on a Tizen 5.5: Shaka takes the 4K variant out of its
   * manifest without asking the decoder, which would have said yes (12-31, the
   * vendored Shaka on a desktop; uhd-verify runs the real one). */
  variants = [variant(80, 1080, true), variant(64, 720, true)];
  c.Player.startTiming(); c.Player.playDash(dash(), 0); await flush();
  const line = logs.find((l) => /^画质：清单最高 qn120/.test(l)) || "";
  assert.match(line, /^画质：清单最高 qn120（3840x2160 hvc1\.2\.4\.L153\.90），播放器能用的最高 qn80（1920x1080）；超过面板分辨率上限 qn120（没有 systeminfo\.getMaxVideoResolution，is8KPanelSupported=false，isUdPanelSupported 抛错（SecurityError Permission denied） → Shaka 按 1920x1080）；带尺寸问解码器：3840x2160 hvc1\.2\.4\.L153\.90@30 14200kbps=是$/, line);
  assert.deepEqual([...c.Player.unusableQns()], [120]);
  assert.deepEqual(JSON.parse(JSON.stringify(events.find((e) => e.k === "tiercap").d)), { dropped: [120], kept: 80 });
  /* Same video, same answer: not logged again. */
  c.Player.playDash(dash(), 0); await flush();
  assert.equal(logs.filter((l) => /^画质：清单最高/.test(l)).length, 1, "said once per video");
  assert.ok(logs.some((l) => /^4K：电视答不上面板分辨率（.*SecurityError.*Tizen 6\.0 以下内存小，不放开$/.test(l)), "and why this set is left at 1080P");
  /* Within the limit, refused by the decoder; and a low tier with more bits
   * than the one above it, which Shaka leaves out by itself (c645he9a). */
  variants = [variant(64, 720, true)];
  sized = (q) => !/width=1920/.test(q);
  const d2 = dash(); d2.video = d2.video.filter((v) => v.id !== 120 && v.codecs[0] === "h");
  d2.video.push(rep(16, "hvc1.1.6.L63.90", 640, 360, 2500000));
  d2.video[0].urls = ["https://upos-hz-mirrorakam.akamaized.net/y/80" + Q];
  c.Player.stop(); c.Player.playDash(Object.assign(d2, { cid: 2 }), 0); await flush();
  assert.ok(logs.some((l) => /^画质：清单最高 qn80.*播放器能用的最高 qn64（1280x720）；解码器说放不了 qn80；Shaka 挑档时去掉 qn16（码率不比上一档低）；带尺寸问解码器：1920x1080 .*=否$/.test(l)),
            logs.filter((l) => /^画质：/.test(l)).join(" | "));
  /* A later manifest whose 4K tier Shaka keeps clears the lesson. */
  variants = [variant(120, 2160, true), variant(80, 1080, true), variant(64, 720, true), variant(16, 360, true)];
  const d3 = dash(); d3.video.push(rep(16, "hvc1.1.6.L63.90", 640, 360, 300000));
  c.Player.stop(); c.Player.playDash(d3, 0); await flush();
  assert.deepEqual([...c.Player.unusableQns()], []);
  assert.deepEqual(limits, [], "a Tizen 5.5 keeps Shaka's own limit");
  /* The same set as a Tizen 6.5 whose decoder takes 4K: the limit is lifted for
   * a video and put back for a live room, which shares the player (12-31). */
  c.navigator.userAgent = "Mozilla/5.0 (SMART-TV; LINUX; Tizen 6.5)";
  sized = (q) => !/width=99999/.test(q);
  assert.equal(c.Player.uhd(true).on, true);
  limits.length = 0;
  c.Player.playDash(dash(), 0); await flush();
  assert.equal(limits.at(-1), "3840x2160");
  c.Player.stop(); c.Player.playLive("https://live.test/index.m3u8"); await flush();
  assert.equal(limits.at(-1), "1920x1080", "a live room must keep the old limit");
  c.Player.stop(); c.Player.playDash(dash(), 0); await flush();
  assert.equal(limits.at(-1), "3840x2160", "and the next video gets it again");
  /* The badge before the first switch — the only one a one-tier manifest ever
   * gets — names the look the manifest carries (#26). bilibili lists 122 first. */
  const looks = { video: [rep(122, "avc1.640033", 3840, 2160, 21e6), rep(120, "avc1.640033", 3840, 2160, 20e6), rep(80, "avc1.640032", 1920, 1080, 6e6)] };
  assert.equal(c.Player.pickDashVideo(looks).id, 120);
  c.Settings.setVideoQnCap(122);
  assert.equal(c.Player.pickDashVideo(looks).id, 122);
  c.Settings.setVideoQnCap(0);
  console.log("✓ 4K on old Tizen: the dropped tier and what dropped it (the panel limit with the probe's steps, the decoder, Shaka's own choice), said once; a kept 4K clears it");
}
