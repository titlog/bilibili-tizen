/* 自动连播 (#25, 2026-12-14): a part, or an episode of a 合集 / 番剧, goes
 * straight on to the next one when it ends — no chooser, no countdown — and
 * the next one is prefetched in this one's last 20 seconds instead of during
 * a countdown that no longer happens.
 *
 *   - beginAutoNext: the next part / 合集 / 番剧 episode is played on the spot;
 *     自动连播 off, the all-night limit and a recommendation still get the
 *     chooser (the last with its countdown);
 *   - prefetchSeriesNext: once, in the last 20 seconds, only when steady and
 *     only when the next one will start by itself; never for 番剧;
 *   - prefetchCard: a near-end prefetch goes out while the video plays, and
 *     the next part of the same bvid is not turned away as 「刚播过」;
 *   - player.js: the rest of the file in the buffer counts as steady.
 *
 * Real settings.js, episode-nav.js and app.js functions through a test hook,
 * the rest stubbed; player.js with a fake Shaka for the last one.
 *
 *   node tools/autonext-verify.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const read = (f) => fs.readFileSync(new URL("../app/js/" + f, import.meta.url), "utf8");
let checks = 0;
function check(name) { checks++; console.log("  ✓ " + name); }

const app = read("app.js");
const anchor = "    window.onload = function () {";
assert.equal(app.split(anchor).length, 2, "app.js test hook location changed");
const hooked = app.replace(anchor, `
    window.__autoNextTest = {
        begin: beginAutoNext,
        seriesNext: seriesNext,
        nearEnd: prefetchSeriesNext,
        realPrefetchCard: prefetchCard,
        setPlaying: function (p) { playing = p; },
        setPlay: function (fn) { play = fn; },
        setPrefetchCard: function (fn) { prefetchCard = fn; },
        setReport: function (fn) { report = fn; },
        setUnattended: function (n) { autoplaysSinceKey = n; },
        unattended: function () { return autoplaysSinceKey; },
        pending: function () { return pendingNext; },
        timer: function () { return nextTimer; },
        cancel: cancelNext,
        setJustPlayed: function (b) { justPlayed = b; },
        resetPrefetch: function () { clearTimeout(prefetchTimer); prefetched = {}; prefetchTimes = []; lastPrefetchAt = 0; lastSkip = null; },
        lastSkip: function () { return lastSkip; },
        stub: function (o) {
            closeOptions = o.closeOptions; cancelScrub = o.cancelScrub; showPlayerUi = o.showPlayerUi;
            stopPlayback = o.stopPlayback; paintNextupUp = o.paintNextupUp; nextupGrid = o.nextupGrid;
        }
    };
` + anchor);

const store = {}, logged = [], nodes = new Map(), focused = [], api = [];
const node = (id) => {
  if (!nodes.has(id)) nodes.set(id, { id, className: "hidden", textContent: "", innerHTML: "", style: {}, src: "", scrollTop: 0 });
  return nodes.get(id);
};
let steady = true;
const sandbox = {
  window: {}, console, Date, Math, JSON, String, Number, Array, Object, RegExp,
  parseInt, parseFloat, isFinite, setTimeout, clearTimeout, setInterval, clearInterval,
  localStorage: { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } },
  document: { getElementById: node, addEventListener: () => {}, body: {} },
  HoldSpeed: { create: () => ({ key: () => false, begin() {}, cancel() {}, interrupt() {} }) },
  Nav: { onKey: () => {}, onBack: () => {}, focus: (n) => focused.push(n.id), current: () => null },
  Player: { on: () => {}, stop: () => {}, steady: () => steady, steadyWhy: () => (steady ? "" : "前方缓冲只有 3.0s"),
            strongHint: () => 0, unusableQns: () => [] },
  Accounts: { activeId: () => "person-1" },
  API: {
    view: (bvid, ok) => ok({ bvid, aid: 9, cid: 99, title: "related" }),
    playurlDash: (bvid, cid) => api.push("dash " + bvid + " " + cid),
    playurlProgressive: (bvid, cid) => api.push("prog " + bvid + " " + cid),
    playerV2: (bvid, cid) => api.push("v2 " + bvid + " " + cid),
  },
  EpisodeNav: null,
  Diag: { record: (kind, detail) => logged.push(kind + ": " + detail), plain: (d) => d, priv: (d) => d, incident() {} },
  REPORT_TO: "",
};
vm.createContext(sandbox);
vm.runInContext(read("settings.js"), sandbox, { filename: "settings.js" });
vm.runInContext(read("episode-nav.js"), sandbox, { filename: "episode-nav.js" });
vm.runInContext(hooked, sandbox, { filename: "app.js" });
const T = sandbox.window.__autoNextTest;
const S = sandbox.Settings;

let played = null, stopped = 0, prefetchAsk = [];
T.setPlay((detail, cid) => { played = { bvid: detail.bvid, epId: detail.epId || 0, cid }; });
T.setReport((kind, detail) => logged.push(kind + ": " + detail));
T.stub({
  closeOptions() {}, cancelScrub() {}, showPlayerUi() {}, stopPlayback() { stopped++; },
  paintNextupUp: () => false, nextupGrid: { reset() {}, clear() {} },
});
const realPrefetch = T.realPrefetchCard;
T.setPrefetchCard((v, eager, nearEnd) => { prefetchAsk.push({ bvid: v.bvid, cid: v.cid, eager: !!eager, nearEnd: !!nearEnd }); });

const parts = { bvid: "BV1", aid: 1, title: "parts", pages: [{ cid: 11, page: 1, part: "上" }, { cid: 12, page: 2, part: "下" }] };
const season = { id: 5, title: "合集", episodes: [{ bvid: "BV1", aid: 1, cid: 11, title: "一" }, { bvid: "BV2", aid: 2, cid: 21, title: "二" }] };
const pgcSeason = { seasonId: 9, title: "番剧", episodes: [{ epId: 1, bvid: "BVp", cid: 31, title: "1" }, { epId: 2, bvid: "BVp", cid: 32, title: "2" }],
                    sections: [], seasons: [] };
const session = (detail, cid) => ({ detail, cid });
const reset = () => { played = null; stopped = 0; prefetchAsk = []; focused.length = 0; logged.length = 0; node("nextup").className = "hidden scroll"; };
const chooserUp = () => !/hidden/.test(node("nextup").className);

/* ---- which one is next, and what kind ---- */
{
  T.setPlaying(session(parts, 11));
  const p = T.seriesNext(parts, 11);
  assert.equal(p.series, "part"); assert.equal(p.cid, 12); assert.equal(p.title, "P2  下");
  assert.equal(T.seriesNext(parts, 12), null, "the last part, no 合集: nothing");
  const one = { bvid: "BV1", aid: 1, pages: [{ cid: 11, page: 1 }], season };
  T.setPlaying(session(one, 11));
  const s = T.seriesNext(one, 11);
  assert.equal(s.series, "season"); assert.equal(s.detail.bvid, "BV2"); assert.equal(s.cid, 21);
  assert.match(s.title, /^合集第 2 集/);
  const ep = { epId: 1, bvid: "BVp", season: pgcSeason, pages: [{ cid: 31 }] };
  T.setPlaying(session(ep, 31));
  const g = T.seriesNext(ep, 31);
  assert.equal(g.series, "pgc"); assert.equal(g.detail.epId, 2); assert.equal(g.cid, 32);
  check("下一 P、合集下一集、番剧下一集，各自标着是哪种");
}

/* ---- straight on: no chooser, no countdown ---- */
{
  S.set("autoplayNext", true);
  for (const [detail, cid, want, words] of [
    [parts, 11, { bvid: "BV1", epId: 0, cid: 12 }, /直接接着放下一 P，不倒计时/],
    [{ bvid: "BV1", aid: 1, pages: [{ cid: 11, page: 1 }], season }, 11, { bvid: "BV2", epId: 0, cid: 21 }, /直接接着放合集下一集/],
    [{ epId: 1, bvid: "BVp", season: pgcSeason, pages: [{ cid: 31 }] }, 31, { bvid: "BVp", epId: 2, cid: 32 }, /直接接着放番剧下一集/],
  ]) {
    reset(); T.setUnattended(0);
    T.setPlaying(session(detail, cid));
    T.begin();
    assert.deepEqual(played, want);
    assert.equal(chooserUp(), false, "no chooser on screen");
    assert.equal(focused.length, 0, "nothing focused on a chooser");
    assert.equal(T.timer(), null, "no countdown");
    assert.equal(T.pending(), null);
    assert.equal(T.unattended(), 1, "counts towards the all-night limit");
    assert.ok(logged.some((l) => words.test(l)), logged.join(" | "));
  }
  check("分 P、合集、番剧：播完直接放下一段，不出「即将播放」、不倒计时");
}

/* ---- still the chooser ---- */
{
  reset(); T.setUnattended(0);
  S.set("autoplayNext", false);
  T.setPlaying(session(parts, 11));
  T.begin();
  assert.equal(played, null); assert.ok(chooserUp()); assert.deepEqual(focused, ["nextup-go"]);
  assert.match(node("nextup-hint").textContent, /自动播放已关闭/); assert.equal(T.timer(), null);
  assert.equal(T.pending().cid, 12);
  T.cancel();
  check("自动连播关着：下一 P 照旧停在「即将播放」，不倒计时，等观众按");

  reset(); S.set("autoplayNext", true); T.setUnattended(100);
  T.setPlaying(session(parts, 11));
  T.begin();
  assert.equal(played, null); assert.ok(chooserUp()); assert.match(node("nextup-hint").textContent, /还在看吗/);
  T.cancel();
  check("连着自动播了 100 个没人按键：下一 P 也停下来问还在看吗");

  reset(); T.setUnattended(0);
  T.setPlaying(session({ bvid: "BV7", aid: 7, pages: [{ cid: 71, page: 1 }], related: [{ bvid: "BV8" }] }, 71));
  T.begin();
  assert.equal(played, null); assert.ok(chooserUp());
  assert.notEqual(T.timer(), null, "a recommendation keeps its countdown");
  assert.match(node("nextup-hint").innerHTML, /秒后开始/);
  T.cancel();
  check("相关推荐：照旧出「即将播放」和 8 秒倒计时");

  reset(); T.setUnattended(0);
  sandbox.window.__stSeriesChooser = true;
  T.setPlaying(session(parts, 11));
  T.begin();
  assert.equal(played, null); assert.ok(chooserUp()); assert.notEqual(T.timer(), null);
  T.cancel();
  delete sandbox.window.__stSeriesChooser;
  check("自测的 __stSeriesChooser：分 P 也出倒计时界面（测选择界面的那几步用）");
}

/* ---- the last 20 seconds ---- */
{
  const DUR = 300000;
  const fresh = (detail, cid) => { const s = session(detail, cid); T.setPlaying(s); return s; };
  reset(); S.set("autoplayNext", true); T.setUnattended(0); steady = true;
  fresh(parts, 11);
  T.nearEnd(DUR - 30000, DUR);
  assert.equal(prefetchAsk.length, 0, "30 s from the end: not yet");
  T.nearEnd(DUR - 15000, DUR);
  assert.deepEqual(prefetchAsk, [{ bvid: "BV1", cid: 12, eager: false, nearEnd: true }]);
  T.nearEnd(DUR - 14000, DUR);
  assert.equal(prefetchAsk.length, 1, "once a session");
  assert.ok(logged.some((l) => /片尾还剩 15 秒，预取下一 P BV1 cid 12/.test(l)));
  assert.deepEqual(JSON.parse(JSON.stringify(sandbox.window.__stSeriesAsked())), { bvid: "BV1", cid: 12 });
  check("片尾 20 秒里预取下一 P，一次");

  reset(); steady = false; fresh(parts, 11);
  T.nearEnd(DUR - 15000, DUR);
  assert.equal(prefetchAsk.length, 0, "not while the player is not steady");
  steady = true;
  T.nearEnd(DUR - 14000, DUR);
  assert.equal(prefetchAsk.length, 1, "asked once it is");
  check("播放器不稳时先不预取，稳了再问");

  reset(); fresh({ bvid: "BV1", aid: 1, pages: [{ cid: 11, page: 1 }], season }, 11);
  T.nearEnd(DUR - 10000, DUR);
  assert.deepEqual(prefetchAsk, [{ bvid: "BV2", cid: 21, eager: false, nearEnd: true }]);
  check("合集：预取的是下一集");

  for (const [why, setup] of [
    ["自动连播关着", () => { S.set("autoplayNext", false); fresh(parts, 11); }],
    ["all-night limit", () => { T.setUnattended(100); fresh(parts, 11); }],
    ["番剧", () => { fresh({ epId: 1, bvid: "BVp", season: pgcSeason, pages: [{ cid: 31 }] }, 31); }],
    ["last part", () => { fresh(parts, 12); }],
    ["a single video", () => { fresh({ bvid: "BV7", pages: [{ cid: 71 }] }, 71); }],
  ]) {
    reset(); S.set("autoplayNext", true); T.setUnattended(0); steady = true;
    setup();
    T.nearEnd(DUR - 10000, DUR);
    assert.equal(prefetchAsk.length, 0, why);
  }
  T.setUnattended(0); S.set("autoplayNext", true);
  check("自动连播关着、连播到上限、番剧、最后一 P、单个视频：不预取");
}

/* ---- prefetchCard itself ---- */
{
  T.setPrefetchCard(realPrefetch);
  const ask = (v, eager, nearEnd) => { T.resetPrefetch(); api.length = 0; realPrefetch(v, eager, nearEnd); return api.slice(); };
  T.setPlaying(session(parts, 11));
  T.setJustPlayed("BV1");
  steady = true;
  assert.deepEqual(ask({ bvid: "BV1", cid: 12, aid: 1 }, false, true), ["dash BV1 12", "prog BV1 12", "v2 BV1 12"],
    "near the end: goes out while the video plays, the same bvid's next part included");
  steady = false;
  assert.deepEqual(ask({ bvid: "BV1", cid: 12, aid: 1 }, false, true), [], "not while unsteady");
  steady = true;
  assert.deepEqual(ask({ bvid: "BV1", cid: 12, aid: 1 }, false, false), [], "an ordinary dwell during playback: no (panel shut)");
  T.setPlaying(null);
  assert.deepEqual(ask({ bvid: "BV1", cid: 11, aid: 1 }), [], "the ring back on the card just left");
  assert.equal(T.lastSkip().why, "刚播过");
  assert.deepEqual(ask({ bvid: "BV1", cid: 12, aid: 1 }, true), ["dash BV1 12", "prog BV1 12", "v2 BV1 12"],
    "the chooser's queued P2 (自动连播 off) is asked about, not turned away as 刚播过");
  T.resetPrefetch();
  check("预取：片尾那次播放中照发；同一个 bvid 的下一 P 不当「刚播过」");
}

/* ---- player.js: the rest of the file in the buffer is steady ---- */
{
  const els = new Map();
  const elNode = (id) => {
    if (!els.has(id)) els.set(id, { id, className: "", style: {}, textContent: "", listeners: {}, currentTime: 0, duration: 0,
      readyState: 4, paused: false, buffered: { length: 0, start: () => 0, end: () => 0 },
      addEventListener(k, fn) { (this.listeners[k] ||= []).push(fn); }, removeEventListener() {},
      fire(k) { for (const fn of this.listeners[k] || []) fn({}); }, removeAttribute() {}, setAttribute() {}, load() {},
      pause() {}, play() { return Promise.resolve(); }, appendChild() {}, querySelector: () => null, querySelectorAll: () => [] });
    return els.get(id);
  };
  class FakeShaka {
    static isBrowserSupported() { return true; }
    attach() {} configure() {} getConfiguration() { return { streaming: { retryParameters: {} } }; }
    addEventListener() {} getNetworkingEngine() { return { registerRequestFilter() {}, registerResponseFilter() {} }; }
    load() { return Promise.resolve(); } unload() { return Promise.resolve(); }
    getVariantTracks() { return []; } getManifest() { return null; } getBufferedInfo() { return { video: [], audio: [] }; }
    seekRange() { return { start: 0, end: 0 }; } getStats() { return {}; } isBuffering() { return false; }
  }
  const c = vm.createContext({
    console, Promise, Math, JSON, String, Number, Array, Object, RegExp, Error, isFinite, parseInt, parseFloat,
    encodeURIComponent, decodeURIComponent, Date,
    document: { getElementById: elNode, body: elNode("body"), hidden: false, addEventListener() {}, querySelector: () => null,
                querySelectorAll: () => [], createElement: () => elNode("x" + Math.random()) },
    navigator: { userAgent: "test" }, REPORT_TO: "", SELFTEST: false,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    Blob: class {}, URL: { createObjectURL: () => "blob:x", revokeObjectURL() {} },
    MediaSource: { isTypeSupported: () => true }, XMLHttpRequest: class { open() {} send() {} setRequestHeader() {} },
    performance: { getEntriesByType: () => [] },
    Diag: { record() {}, plain: (s) => s, priv: (s) => s }, Auth: { isLoggedIn: () => false, accessKey: () => "" },
    API: { reachable() {} },
    shaka: { Player: FakeShaka, polyfill: { installAll() {} }, net: { NetworkingEngine: { RequestType: { MANIFEST: 0, SEGMENT: 1 } } } },
  });
  c.window = c; c.addEventListener = () => {};
  vm.runInContext(read("settings.js"), c);
  vm.runInContext(read("mpd.js"), c);
  vm.runInContext(read("player.js"), c, { filename: "player.js" });
  c.Player.on(() => {});
  const url = "https://upos-sz-mirrorcosov.bilivideo.com/upgcxcode/1/2/3/3-1-";
  const rep = (id, codecs, file, extra) => Object.assign({ id, codecs, bandwidth: 1000000, width: 1920, height: 1080, frameRate: "25",
    urls: [url + file + ".m4s?deadline=4102444800&upsig=x"], segments: { init: "0-900", index: "901-1200" } }, extra);
  c.Player.playDash({ duration: 300, deadline: 4102444800, video: [rep(80, "avc1.640032", "30080")],
                      audio: [rep(30280, "mp4a.40.2", "30280", { width: 0, height: 0 })] }, 0);
  for (let i = 0; i < 8; i++) await Promise.resolve();
  const v = elNode("html5-video");
  const buffered = (a, b) => { v.buffered = { length: 1, start: () => a, end: () => b }; };
  v.duration = 300;
  v.currentTime = 100; buffered(0, 150);
  assert.equal(c.Player.steadyWhy(), "", "50 s ahead");
  v.currentTime = 100; buffered(0, 110);
  assert.match(c.Player.steadyWhy(), /前方缓冲只有 10\.0s/);
  v.currentTime = 285; buffered(0, 299.6);
  assert.equal(c.Player.steadyWhy(), "", "15 s left and all of it in the buffer");
  v.currentTime = 285; buffered(0, 290);
  assert.match(c.Player.steadyWhy(), /前方缓冲只有 5\.0s/, "15 s left, 5 in the buffer");
  v.currentTime = 299.2; buffered(0, 0);
  assert.notEqual(c.Player.steadyWhy(), "", "nothing buffered is never steady");
  check("播放器：剩下的全在缓冲里也算稳（片尾 20 秒不可能有 20 秒前方缓冲）");
}

console.log("autonext-verify: " + checks + " checks passed");
