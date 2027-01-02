/* 自动连播 (#25, 2026-12-14): a part, or an episode of a 合集 / 番剧, goes
 * straight on to the next one when it ends — no chooser, no countdown — and
 * the next one is prefetched in this one's last 20 seconds instead of during
 * a countdown that no longer happens.
 *
 *   - beginAutoNext: the next part / 合集 / 番剧 episode is played on the spot;
 *     自动连播 off, the all-night limit and a recommendation still get the
 *     chooser (the last with its countdown);
 *   - prefetchSeriesNext: once, in the last 20 seconds, only when steady and
 *     only when the next one will start by itself;
 *   - prefetchEpisode (2027-01-02, #26): 番剧's — from ninety seconds out, once
 *     the rest is in the buffer: addresses, headers and first segments; a 403
 *     goes to the strong token once; leaving drops it;
 *   - player.js: a request for bytes in memory is answered from there, by path
 *     and range, with the network's address behind it;
 *   - makeFare / endFare: a stop is not a seek, a pause, a night's standby or
 *     the television's own network; a picture that fell below its best is
 *     counted with the reason; what is bad enough goes to Diag.slow;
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
        takePrefetch: takePrefetch,
        setVideoQn: setVideoQn,
        setRefused: function (at) { webRefusedAt = at; },
        dropOpening: dropEpisodeOpening,
        makeFare: makeFare,
        startFare: startFare,
        endFare: endFare,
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
/* for the 番剧 half: what is buffered, who is signed in, and a CDN whose files
 * are a 100-byte header, a sidx, and segments of a given size */
let rest = true, nowQn = 120, signedIn = true, resumeAt = 0, segSize = 3000000;
const holds = [], xhrs = [], slow = [];
const INDEX_FROM = 100, INDEX_TO = 100 + 32 + 12 * 4 - 1;
function bytesOf(url, a, b) {
  const buf = new ArrayBuffer(b - a + 1);
  if (a === 0 && b === INDEX_TO) {
    const d = new DataView(buf), p = INDEX_FROM, size = 32 + 12 * 4;
    d.setUint32(p, size); [..."sidx"].forEach((c, i) => d.setUint8(p + 4 + i, c.charCodeAt(0)));
    d.setUint32(p + 16, 1000); d.setUint32(p + 24, 0); d.setUint16(p + 30, 4);
    for (let i = 0; i < 4; i++) { d.setUint32(p + 32 + i * 12, segSize + i); d.setUint32(p + 36 + i * 12, 20000); }
  }
  return buf;
}
const sandbox = {
  window: {}, console, Date, Math, JSON, String, Number, Array, Object, RegExp,
  parseInt, parseFloat, isFinite, clearTimeout, setInterval, clearInterval,
  /* unref: the opening's five-minute clean-up must not keep this process up */
  setTimeout: (fn, ms) => { const t = setTimeout(fn, ms); if (ms > 60000) t.unref(); return t; },
  localStorage: { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } },
  document: { getElementById: node, addEventListener: () => {}, body: {} },
  HoldSpeed: { create: () => ({ key: () => false, begin() {}, cancel() {}, interrupt() {} }) },
  Nav: { onKey: () => {}, onBack: () => {}, focus: (n) => focused.push(n.id), current: () => null },
  Player: { on: () => {}, stop: () => {}, steady: () => steady, steadyWhy: () => (steady ? "" : "前方缓冲只有 3.0s"),
            strongHint: () => 0, unusableQns: () => [], appSeeks: () => 0, shownHeight: () => 0, loweredBy: () => "", restBuffered: () => rest, nowQn: () => nowQn,
            hold: (url, from, data) => holds.push({ file: url.split("?")[0].split("/").pop(), strong: /android/.test(url), from, size: data.byteLength }),
            dropHeld: () => { const n = holds.length; holds.length = 0; return { n, bytes: 0 }; } },
  Auth: { isLoggedIn: () => signedIn, accessKey: () => (signedIn ? "k" : "") },
  Resume: { positionMs: () => resumeAt },
  ArrayBuffer, DataView, Uint8Array,
  XMLHttpRequest: class {
    open(m, url) { this.url = url; } setRequestHeader(k, v) { this.range = v; }
    send() {
      xhrs.push(this);
      const [a, b] = /bytes=(\d+)-(\d+)/.exec(this.range).slice(1).map(Number);
      this.from = a; this.to = b;
      this.answer = (status) => { this.status = status || 206; this.response = this.status === 206 ? bytesOf(this.url, a, b) : null; this.onloadend(); };
    }
  },
  Accounts: { activeId: () => "person-1" },
  API: {
    view: (bvid, ok) => ok({ bvid, aid: 9, cid: 99, title: "related" }),
    playurlDash: (bvid, cid) => api.push("dash " + bvid + " " + cid),
    playurlProgressive: (bvid, cid) => api.push("prog " + bvid + " " + cid),
    playerV2: (bvid, cid) => api.push("v2 " + bvid + " " + cid),
  },
  EpisodeNav: null,
  Diag: { record: (kind, detail) => logged.push(kind + ": " + detail), plain: (d) => d, priv: (d) => d, incident() {}, slow: (why) => slow.push(why) },
  REPORT_TO: "",
};
vm.createContext(sandbox);
vm.runInContext(read("settings.js"), sandbox, { filename: "settings.js" });
vm.runInContext(read("episode-nav.js"), sandbox, { filename: "episode-nav.js" });
vm.runInContext(read("mpd.js"), sandbox, { filename: "mpd.js" });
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
    ["last part", () => { fresh(parts, 12); }],
    ["a single video", () => { fresh({ bvid: "BV7", pages: [{ cid: 71 }] }, 71); }],
  ]) {
    reset(); S.set("autoplayNext", true); T.setUnattended(0); steady = true;
    setup();
    T.nearEnd(DUR - 10000, DUR);
    assert.equal(prefetchAsk.length, 0, why);
  }
  T.setUnattended(0); S.set("autoplayNext", true);
  check("自动连播关着、连播到上限、最后一 P、单个视频：不预取");
}

/* ---- 番剧: the next episode's opening ---- */
{
  const DUR = 1200000, tick = () => new Promise((ok) => setTimeout(ok, 5));
  const season3 = { seasonId: 9, title: "番剧", episodes: [1, 2, 3].map((n) => ({ epId: n, bvid: "ep" + n, aid: n, cid: 30 + n, title: String(n) })), sections: [], seasons: [] };
  const epAt = (n) => ({ epId: n, bvid: "ep" + n, seasonId: 9, season: season3, pages: [{ cid: 30 + n }] });
  const rep = (id, kind, strong) => ({ id, codecs: kind === "a" ? "mp4a.40.2" : "hvc1.1.6.L153.90", bandwidth: id * 1000,
    urls: ["https://cdn.test/" + kind + id + ".m4s?platform=" + (strong ? "android" : "pc")], segments: { init: "0-99", index: INDEX_FROM + "-" + INDEX_TO } });
  const dash = (strong) => ({ video: [rep(122, "v", strong), rep(120, "v", strong), rep(112, "v", strong), rep(80, "v", strong)], audio: [rep(30280, "a", strong)] });
  sandbox.MediaSource = { isTypeSupported: () => true };
  const asked = [];
  let webOk = null;
  const plainDash = sandbox.API.playurlDash;
  sandbox.API.playurlDash = (bvid, cid, qn, ok, fail, epId) => { asked.push("web ep" + epId + " qn" + qn); webOk = ok; };
  sandbox.API.playurlPgcStrong = (epId, cid, qn, ok) => { asked.push("strong ep" + epId + " qn" + qn); ok(dash(true)); };
  const open = (o = {}) => {
    reset(); T.resetPrefetch(); T.dropOpening(); asked.length = xhrs.length = holds.length = 0; webOk = null;
    S.set("autoplayNext", true); S.set("maxQn", 120); T.setUnattended(0); T.setRefused(0); T.setVideoQn("", 0);
    rest = true; nowQn = 120; signedIn = true; resumeAt = 0; segSize = 3000000;
    Object.assign(sandbox.window, { __stNoEpisodePreload: false });
    T.setPlaying(session(epAt(o.ep || 1), 30 + (o.ep || 1)));
  };
  const ranges = () => xhrs.map((x) => x.url.split("/").pop().split("?")[0] + " " + x.from + "-" + x.to);

  open(); T.nearEnd(DUR - 100000, DUR);
  assert.deepEqual(asked, [], "100 s out: not yet");
  rest = false; T.nearEnd(DUR - 60000, DUR);
  assert.deepEqual(asked, [], "this episode still has bytes to fetch: the link is its own");
  rest = true; T.nearEnd(DUR - 59000, DUR); T.nearEnd(DUR - 58000, DUR);
  assert.deepEqual(asked, ["web ep2 qn120"], "once");
  assert.equal(xhrs.length, 0, "nothing to fetch before the addresses are in");
  webOk(dash(false)); await tick();
  assert.deepEqual(ranges(), ["v120.m4s 0-" + INDEX_TO, "a30280.m4s 0-" + INDEX_TO], "the files it opens first: 4K in its ordinary look");
  xhrs[0].answer(); xhrs[1].answer();
  const first = INDEX_TO + 1;
  assert.deepEqual(ranges().slice(2), ["v120.m4s " + first + "-" + (first + segSize - 1), "a30280.m4s " + first + "-" + (first + segSize - 1)]);
  xhrs[2].answer(); xhrs[3].answer();
  assert.deepEqual(holds.map((h) => h.file + "@" + h.from), ["v120.m4s@0", "a30280.m4s@0", "v120.m4s@" + first, "a30280.m4s@" + first]);
  assert.ok(logged.some((l) => /下一集的开头载好了：.*视频 qn120 2930KB/.test(l)), logged.join("|"));
  const e = T.takePrefetch("ep2", 32);
  assert.ok(e && e.epId === 2 && e.dash.ok, "and play() is handed the addresses");
  check("番剧：剩下的都进了缓冲、最多提前 90 秒，预载下一集的地址、文件头和第一段，一次");

  open(); nowQn = 80; T.nearEnd(DUR - 50000, DUR); webOk(dash(false)); await tick();
  assert.match(ranges()[0], /^v80\.m4s /, "playing at 1080P: the next one opens there too");
  open(); T.setVideoQn("ep1", 122, 9); nowQn = 122; T.nearEnd(DUR - 50000, DUR);
  assert.deepEqual(asked, ["web ep2 qn122"], "a season's pick is what the next episode is asked under");
  webOk(dash(false)); await tick();
  assert.match(ranges()[0], /^v122\.m4s /);
  open(); resumeAt = 45000; T.nearEnd(DUR - 50000, DUR); webOk(dash(false)); await tick();
  xhrs[0].answer();
  assert.equal(ranges()[2], "v120.m4s " + (first + 2 * segSize + 1) + "-" + (first + 3 * segSize + 2), "watched to 0:45 before: the third segment");
  check("番剧：取的是现在放的那档、选过的画质、上次看到的那一段");

  open(); T.nearEnd(DUR - 50000, DUR); webOk(dash(false)); await tick();
  xhrs[0].answer(403); xhrs[1].answer(403); await tick();
  assert.deepEqual(asked, ["web ep2 qn120", "strong ep2 qn120"], "refused: the strong token, once");
  assert.equal(xhrs.length, 4); xhrs[2].answer(); xhrs[3].answer(); xhrs[4].answer(); xhrs[5].answer();
  assert.equal(holds.length, 4); assert.ok(holds.every((h) => h.strong));
  assert.ok(T.takePrefetch("ep2", 32).strong.ok, "and play() gets the strong manifest");
  open(); T.setRefused(Date.now()); T.nearEnd(DUR - 50000, DUR); await tick();
  assert.deepEqual(asked, ["web ep2 qn120", "strong ep2 qn120"], "refused lately: the strong one at once");
  assert.ok(xhrs.length === 2 && xhrs.every((x) => /android/.test(x.url)));
  open(); signedIn = false; T.nearEnd(DUR - 50000, DUR); webOk(dash(false)); await tick();
  xhrs[0].answer(403); await tick();
  assert.deepEqual(asked, ["web ep2 qn120"], "nobody signed in: nothing to trade up to");
  check("番剧：预载时被拒就换强令牌，一次；没登录就算了");

  open(); T.nearEnd(DUR - 50000, DUR); webOk(dash(false)); await tick(); xhrs[0].answer();
  T.dropOpening(); xhrs[1].answer(); xhrs[2].answer();
  assert.equal(holds.length, 0, "left: what was held is dropped and what was on its way is not kept");
  open(); segSize = 9 * 1024 * 1024; T.nearEnd(DUR - 50000, DUR); webOk(dash(false)); await tick(); xhrs[0].answer();
  assert.equal(xhrs.length, 2, "a segment over 8 MB stays on the network");
  for (const [why, setup] of [["自动连播关着", () => S.set("autoplayNext", false)], ["all-night limit", () => T.setUnattended(100)],
                              ["last episode", () => T.setPlaying(session(epAt(3), 33))]]) {
    open(); setup(); T.nearEnd(DUR - 50000, DUR); assert.deepEqual(asked, [], why);
  }
  S.set("autoplayNext", true); T.setUnattended(0); T.setVideoQn("", 0); T.dropOpening();
  sandbox.API.playurlDash = plainDash;
  check("番剧：退出就扔掉，太大的不放内存，自动连播关着 / 到上限 / 最后一集不预载");
}

/* ---- how a playback went ---- */
{
  let at = 0, seeks = 0;
  const run = (f, n, o) => { for (let i = 0; i < n; i++) { at += o.every || 1000; if (o.move) { pos += o.move; } f.tick(at, { shown: true, hidden: false, paused: false, offline: false, left: 1e9, seeks, pos, net: () => "3840x2160 估 5230kbps", ...o }); } };
  let pos = 0;
  const begin = () => { const f = T.makeFare("BVx", seeks); pos = 0; return f; };
  let f = begin();
  run(f, 2, { shown: false }); f.picture(2400); run(f, 60, { move: 1000 }); run(f, 4, {}); run(f, 30, { move: 1000 }); run(f, 2, {}); run(f, 5, { move: 1000 });
  assert.match(f.line(), /^小结 BVx：开播 2\.4 秒，看了 9\d 秒，中途停 2 次共 6 秒（最长 4 秒：3840x2160 估 5230kbps）$/);
  assert.equal(f.bad(), "", "two stops, six seconds: in the log, not sent");
  f = begin(); f.picture(1000); run(f, 5, { move: 1000 });
  for (let i = 0; i < 3; i++) { run(f, 1, {}); run(f, 20, { move: 1000 }); }
  assert.equal(f.bad(), "播放卡：中途停 3 次共 3 秒");
  f = begin(); f.picture(1000); run(f, 5, { move: 1000 }); run(f, 15, {});
  assert.equal(f.bad(), "播放卡：中途停 1 次共 15 秒", "left during it: counted all the same");
  f = begin(); run(f, 12, { shown: false }); f.picture(12300);
  assert.equal(f.bad(), "播放卡：开播等了 12 秒");
  f = begin(); run(f, 11, { shown: false });
  assert.equal(f.bad(), "播放卡：等了 11 秒没出画面");
  check("小结：开播、停几次、多久；停三次、共 15 秒、开播 10 秒才算明显");

  f = begin(); f.picture(1000); run(f, 5, { move: 1000 });
  seeks++; pos = 600000; run(f, 3, {}); run(f, 1, { move: 120 }); run(f, 5, {}); run(f, 5, { move: 1000 });   /* a seek, its wait, the step over the gap */
  run(f, 40, { paused: true }); run(f, 5, { move: 1000 });                          /* a pause */
  run(f, 20, { offline: true }); run(f, 5, { move: 1000 });                         /* the set's own network */
  at += 8 * 3600000; run(f, 1, { hidden: true }); run(f, 5, { move: 1000 });        /* a night in standby */
  run(f, 30, { left: 900 });                                                        /* the last frame */
  run(f, 6, { every: 100 });                                                        /* timers catching up */
  assert.equal(f.stops, 0, f.line()); assert.equal(f.bad(), "");
  assert.match(f.line(), /中途停 0 次共 0 秒，拖进度等了 8 秒，等电视的网络 20 秒$/);
  f = begin(); run(f, 2, { shown: false }); f.picture(2000); pos = 250; run(f, 1, {}); run(f, 5, { move: 1000 });
  assert.equal(f.stops, 0, "the second the picture came in is not a stop: " + f.line());
  f = begin(); run(f, 2, { shown: false }); seeks++; f.picture(2000); run(f, 9, {}); run(f, 3, { move: 1000 });
  assert.equal(f.stops, 0, "a seek before the first picture was counted: " + f.line());
  f = begin(); run(f, 3, { shown: false }); at += 8 * 3600000; f.picture(8 * 3600000);
  assert.equal(f.bad(), "", "slept on the spinner: the ticks count, not the clock");
  check("小结：拖进度、暂停、断网、待机、片尾最后一帧都不算停");

  const why = () => "网速估 3100kbps，前方缓冲 12s";
  const show = (f, n, height) => run(f, n, { move: 1000, height, lowered: why });
  f = begin(); f.picture(1000); show(f, 1, 720); show(f, 5, 720); show(f, 5, 1080); show(f, 30, 2160);
  assert.doesNotMatch(f.line(), /画质/, "starting low and climbing is no fall");
  show(f, 8, 1080); show(f, 4, 720); show(f, 20, 2160); show(f, 10, 1080); run(f, 3, { height: 1080 }); show(f, 5, 2160);
  assert.match(f.line(), /，画质从 2160 掉 2 次共 22 秒（最低 720；最后一次：网速估 3100kbps，前方缓冲 12s）$/);
  assert.equal(f.bad(), "", "twice, 22 seconds: in the log, not sent");
  show(f, 1, 1080); show(f, 1, 2160);
  assert.equal(f.bad(), "播放卡：4K 掉档 3 次共 23 秒，最低 720");
  f = begin(); f.picture(1000); show(f, 5, 2160); show(f, 60, 1080);
  assert.equal(f.bad(), "播放卡：4K 掉档 1 次共 60 秒，最低 1080");
  f = begin(); f.picture(1000); show(f, 5, 1080); show(f, 90, 720); show(f, 3, 0);
  assert.match(f.line(), /画质从 1080 掉 1 次共 90 秒/); assert.equal(f.bad(), "", "only falls from 4K are sent");
  f = begin(); f.picture(1000); show(f, 5, 1080); show(f, 90, 1078);
  assert.doesNotMatch(f.line(), /画质/, "1078 is 1080's other tier");
  check("小结：画质掉过几次、多久、最低到哪、为什么；从低往高升不算；4K 掉三次或共一分钟才传");

  logged.length = slow.length = 0;
  T.startFare("BVy"); T.endFare();
  assert.equal(logged.length, 0, "opened and left at once: no line");
  assert.deepEqual(slow, []);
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
  const filters = [], schemes = {};
  class FakeShaka {
    static isBrowserSupported() { return true; }
    attach() {} configure() {} getConfiguration() { return { streaming: { retryParameters: {} } }; }
    addEventListener() {} getNetworkingEngine() { return { registerRequestFilter(fn) { filters.push(fn); }, registerResponseFilter() {} }; }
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
    shaka: { Player: FakeShaka, polyfill: { installAll() {} },
             net: { NetworkingEngine: { RequestType: { MANIFEST: 0, SEGMENT: 1 }, registerScheme(name, fn) { schemes[name] = fn; } } },
             util: { AbortableOperation: class { constructor(promise) { this.promise = promise; } }, Error: class {} } },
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

  v.currentTime = 250; buffered(0, 280);
  assert.equal(c.Player.restBuffered(), false, "thirty seconds ahead is steady, and is not the rest");
  buffered(200, 299.4);
  assert.equal(c.Player.restBuffered(), true);

  const ask = (uri, range) => { const r = { uris: [uri, "https://b.test/second"], headers: { Range: range } }; filters[0](1, r); return r; };
  const bytes = new Uint8Array(1000).map((_, i) => i % 251);
  c.Player.hold("https://a.test/upgcxcode/9/9-1-30120.m4s?platform=pc&upsig=1", 5000, bytes.buffer);
  let r = ask("https://other.test/upgcxcode/9/9-1-30120.m4s?platform=android&upsig=2", "bytes=5100-5299");
  assert.match(r.uris[0], /^held:/); assert.equal(r.uris.length, 3, "the network stays behind it");
  const got = await schemes.held(r.uris[0]).promise;
  assert.deepEqual([...new Uint8Array(got.data)], [...bytes.slice(100, 300)]);
  assert.equal(got.fromCache, true); assert.equal(got.headers["content-range"].split("/")[0], "bytes 5100-5299");
  assert.match(got.uri, /^https:\/\/other\.test\//, "the log still names the host that was asked");
  await assert.rejects(schemes.held(r.uris[0]).promise, "answered once: a retry goes to the next address");
  for (const [uri, range] of [["https://a.test/upgcxcode/9/9-1-30080.m4s", "bytes=5100-5299"], ["https://a.test/upgcxcode/9/9-1-30120.m4s", "bytes=5100-6000"],
                              ["https://a.test/upgcxcode/9/9-1-30120.m4s", "bytes=4999-5100"], ["https://a.test/upgcxcode/9/9-1-30120.m4s", ""]]) {
    assert.equal(ask(uri, range).uris[0], uri, "another file, past the end, before the start, no range: the network's");
  }
  assert.equal(c.Player.dropHeld().n, 1);
  assert.match(ask("https://a.test/upgcxcode/9/9-1-30120.m4s", "bytes=5100-5299").uris[0], /^https:/, "dropped");
  check("播放器：内存里有的按文件和字节范围给，只给一次，网络地址排在后面；没有的照旧");
}

console.log("autonext-verify: " + checks + " checks passed");
