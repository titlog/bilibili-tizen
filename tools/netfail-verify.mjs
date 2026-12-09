/* What the player and app.js do when a request gets no answer, a mint hangs,
 * or bilibili's video file stops early (12-09, three diagnostic uploads):
 *
 *   - 2reyf972 / hfydwkys: the set's network went mid-video; Shaka's 1002s
 *     (no HTTP status) walked the refusal ladder — 「音轨 … 被 403」, every
 *     family and tier, the in-place restart, the durl — and the exit said
 *     CONNECTION_FAILED. Now: is bilibili reachable at all? No → wait for the
 *     network and carry on where it was; never back → 「网络卡住（电视连不上网」,
 *     final in app.js. Yes → the ladder as the 1.6.4 hang path (no excision,
 *     named 网络卡住). Real 403s keep their ladder.
 *   - 8es2b2k4: the strong-token mint hung twenty seconds with the network
 *     gone and was asked again for twenty-two more. Now a hung mint is asked
 *     again only when bilibili answers; a quick failure as before.
 *   - 7ckfdszb: every video file indexed to 316.5 s of a 1901 s video; the
 *     ladder and restart rebuilt at 316.1 s for four minutes, then 「403」.
 *     Now: one other file (avc1), then 「画面只到 5:16」 and out.
 *   - ged5b88d: a video deleted during a five-day suspend — the refetch's -404
 *     is said as that, not uploaded.
 *
 * Real settings.js, mpd.js and player.js with a fake Shaka, a fake clock and a
 * fake API.reachable; app.js's real handlers with the rest stubbed.
 *
 *   node tools/netfail-verify.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const source = (name) => fs.readFileSync(new URL("../app/js/" + name, import.meta.url), "utf8");
const flush = async () => { for (let i = 0; i < 8; i++) { await Promise.resolve(); } };
let checks = 0;
function check(name) { checks++; console.log("✓ " + name); }

const AKAM = "https://upos-hz-mirrorakam.akamaized.net/upgcxcode/53/29/439/439-1-";
const COSOV = "https://upos-sz-mirrorcosov.bilivideo.com/upgcxcode/53/29/439/439-1-";
const Q = ".m4s?deadline=4102444800&os=akam&upsig=x";
function rep(id, codecs, file, extra) {
  return Object.assign({ id, codecs, bandwidth: 1000000, width: 1920, height: 1080, frameRate: "25",
    urls: [AKAM + file + Q, COSOV + file + Q], segments: { init: "0-900", index: "901-1200" } }, extra);
}
function dashFixture() {
  return {
    duration: 1901, deadline: 4102444800,
    video: [rep(80, "hev1.1.6.L120.90", "30077"), rep(80, "avc1.640032", "30080"), rep(64, "avc1.640028", "30064", { width: 1280, height: 720 }),
            rep(32, "avc1.64001F", "30032", { width: 852, height: 480 })],
    audio: [rep(30280, "mp4a.40.2", "30280", { width: 0, height: 0 })],
  };
}

function player() {
  let now = 1_800_000_000_000, nextId = 0;
  const timers = new Map(), logs = [], events = [];
  const nodes = new Map();
  function node(id) {
    if (!nodes.has(id)) {
      const n = { id, className: "", style: {}, textContent: "", listeners: {}, currentTime: 0, duration: 0, readyState: 4,
        paused: false, buffered: { length: 0, start: () => 0, end: () => 0 },
        addEventListener(k, fn) { (this.listeners[k] ||= []).push(fn); }, removeEventListener() {},
        fire(k) { for (const fn of this.listeners[k] || []) fn({}); },
        removeAttribute() {}, setAttribute() {}, load() {}, pause() { this.paused = true; }, play() { this.paused = false; return Promise.resolve(); },
        appendChild() {}, querySelector: () => null, querySelectorAll: () => [] };
      nodes.set(id, n);
    }
    return nodes.get(id);
  }
  const sh = { loads: [], loadResults: [], retries: 0, handlers: {}, tracks: [], manifest: null };
  class FakeShaka {
    static isBrowserSupported() { return true; }
    attach() {} configure() {} getConfiguration() { return { streaming: { retryParameters: {} } }; }
    addEventListener(k, fn) { sh.handlers[k] = fn; }
    getNetworkingEngine() { return { registerRequestFilter() {}, registerResponseFilter() {} }; }
    load(url, at) { sh.loads.push({ at }); const r = sh.loadResults.shift(); return r ? Promise.reject(r) : Promise.resolve(); }
    unload() { return Promise.resolve(); }
    retryStreaming() { sh.retries++; return true; }
    getVariantTracks() { return sh.tracks; }
    getManifest() { return sh.manifest; }
    getBufferedInfo() { return { video: [], audio: [] }; }
    seekRange() { return { start: 0, end: 0 }; }
    getStats() { return {}; }
    isBuffering() { return false; }
    trickPlay() {} cancelTrickPlay() {}
  }
  const reach = { answers: [], asked: 0 };
  const c = vm.createContext({
    console, Promise, Math, JSON, String, Number, Array, Object, RegExp, Error, isFinite, parseInt, parseFloat,
    encodeURIComponent, decodeURIComponent,
    document: { getElementById: node, body: node("body"), hidden: false, addEventListener() {}, querySelector: () => null,
                querySelectorAll: () => [], createElement: () => node("x" + (++nextId)) },
    navigator: { userAgent: "test" }, REPORT_TO: "", SELFTEST: false,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    Date: class extends Date { constructor(...a) { super(...(a.length ? a : [now])); } static now() { return now; } },
    setTimeout: (fn, ms = 0) => { const id = ++nextId; timers.set(id, { fn, at: now + ms }); return id; },
    clearTimeout: (id) => timers.delete(id),
    setInterval: (fn, ms) => { const id = ++nextId; timers.set(id, { fn, at: now + ms, every: ms }); return id; },
    clearInterval: (id) => timers.delete(id),
    Blob: class {}, URL: { createObjectURL: () => "blob:x", revokeObjectURL() {} },
    MediaSource: { isTypeSupported: () => true },
    XMLHttpRequest: class { open() {} send() {} setRequestHeader() {} },
    performance: { getEntriesByType: () => [] },
    Diag: { record: (k, l) => logs.push(l), plain: (s) => s, priv: (s) => s },
    Auth: { isLoggedIn: () => false, accessKey: () => "" },
    API: { reachable(cb) { reach.asked++; const up = reach.answers.length ? reach.answers.shift() : true;
                           c.setTimeout(() => cb(up, up ? "HTTP 200" : "HTTP 0", 30), 30); } },
    shaka: { Player: FakeShaka, polyfill: { installAll() {} }, net: { NetworkingEngine: { RequestType: { MANIFEST: 0, SEGMENT: 1 } } } },
  });
  c.window = c;
  c.addEventListener = () => {};
  vm.runInContext(source("settings.js"), c);
  vm.runInContext(source("mpd.js"), c);
  vm.runInContext(source("player.js"), c, { filename: "player.js" });
  /* An error is the app's to answer, and every answer starts by tearing the
   * player down (Player.stop): done here, or the watchdog of a dead session
   * would keep firing into the test. */
  c.Player.on((kind, data) => {
    if (kind === "log") { logs.push(data); return; }
    events.push({ kind, data });
    if (kind === "error") { c.setTimeout(() => c.Player.stop(), 0); }
  });
  const v = node("html5-video");
  async function advance(ms) {
    const end = now + ms;
    for (;;) {
      await flush();
      const due = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      now = due[1].at;
      if (due[1].every) { due[1].at = now + due[1].every; } else { timers.delete(due[0]); }
      due[1].fn();
    }
    now = end;
    await flush();
  }
  async function start() {
    c.Player.startTiming();
    c.Player.playDash(dashFixture(), 0);
    await flush();
    v.currentTime = 30; v.duration = 1901;
    v.fire("playing");
    v.fire("timeupdate");
  }
  const err = (code, file, extra) => ({ detail: Object.assign({ category: 1, code, severity: 2, data: [AKAM + file + Q, {}, 1] }, extra) });
  return { c, sh, reach, logs, events, v, advance, start, err,
    errors: () => events.filter((e) => e.kind === "error").map((e) => e.data),
    saw: (re) => logs.some((l) => re.test(l)) };
}

/* ---- the network goes mid-video and comes back ---- */
{
  const h = player();
  await h.start();
  assert.equal(h.sh.loads.length, 1);
  h.reach.answers = [false, false, false, true];
  h.sh.handlers.error(h.err(1002, "30077"));
  await h.advance(20000);   /* frozen picture: the watchdog would fire at 15 s */
  assert.ok(h.saw(/播放中：文件 439-1-30077\.m4s 连接断了、没有 HTTP 状态（code=1002）.*没被拒，是没连上/), "named as no answer");
  assert.ok(h.saw(/电视这会儿连不上网 —— 等网络回来/));
  assert.ok(h.saw(/网络回来了（等了 \d+ 秒，问了 4 次）/));
  assert.equal(h.sh.retries, 1, "carried on streaming where it was");
  assert.equal(h.sh.loads.length, 1, "no rebuild, no ladder");
  assert.ok(!h.saw(/被 403|(?<!没)被拒|卡住 1\d 秒无错误/), "no refusal words, the watchdog stood down: " + h.logs.filter((l) => /被 403|(?<!没)被拒|卡住 1\d 秒无错误/.test(l)).join(" | "));
  assert.deepEqual(h.errors(), []);
  check("offline mid-video: waits for the network (watchdog quiet), carries on streaming, no ladder, no 403");
}

/* ---- …and never comes back ---- */
{
  const h = player();
  await h.start();
  h.reach.answers = Array(60).fill(false);
  h.sh.handlers.error(h.err(1002, "30280"));
  await h.advance(30000);
  assert.deepEqual(h.errors(), [], "at least NET_WAIT");
  await h.advance(15000);
  assert.equal(h.errors().length, 1);
  assert.match(h.errors()[0], /^网络卡住（电视连不上网：连接断了、没有 HTTP 状态（code=1002），等了 4\d 秒没恢复）$/);
  assert.equal(h.sh.loads.length, 1);
  assert.ok(!h.saw(/音轨 .* 被 403/), "12-04's 「音轨 30280 被 403」 is gone");
  check("offline for good: 网络卡住（电视连不上网…） after the wait, no ladder");
}

/* ---- the buffer still playing keeps the wait going ---- */
{
  const h = player();
  await h.start();
  h.reach.answers = Array(60).fill(false);
  h.sh.handlers.error(h.err(1003, "30077"));
  for (let i = 0; i < 20; i++) { h.v.currentTime += 3; await h.advance(3000); }   /* 60 s of buffer */
  assert.deepEqual(h.errors(), [], "still playing: still waiting");
  await h.advance(20000);
  assert.match(h.errors()[0], /^网络卡住（电视连不上网：请求超时（code=1003），等了 [78]\d 秒没恢复）$/);
  check("offline while the buffer plays: waits it out (1003 too), then 网络卡住");
}

/* ---- online: the CDN host, not the network — the hang ladder, nothing excised ---- */
{
  const h = player();
  await h.start();
  h.reach.answers = [true, true];
  h.sh.handlers.error(h.err(1002, "30077"));
  await h.advance(100);
  assert.equal(h.sh.retries, 1, "first: one retry, as before");
  assert.ok(h.saw(/B 站接口答了（HTTP 200，30ms）：电视在线，是视频服务器这一路没连上/));
  h.sh.handlers.error(h.err(1002, "30077"));
  await h.advance(100);
  assert.equal(h.sh.loads.length, 2, "second: the ladder rebuilds");
  assert.ok(h.saw(/网络卡住（视频服务器连不上：连接断了、没有 HTTP 状态（code=1002））（|网络卡住（视频服务器连不上：连接断了、没有 HTTP 状态（code=1002）），从 \d+s 用 \S+ 原样重载一次，镜像改从 upos-sz-mirrorcosov/));
  assert.ok(!h.saw(/剔出清单|被 403/));
  check("online: retry once, then the ladder from another mirror, nothing excised, named 网络卡住");
}

/* ---- a load that gets no answer, offline then back ---- */
{
  const h = player();
  const e = h.err(1002, "30080").detail;
  h.sh.loadResults = [e];
  h.reach.answers = [false, true];
  h.c.Player.startTiming();
  h.c.Player.playDash(dashFixture(), 5000);
  await h.advance(4000);
  assert.ok(h.saw(/^加载：文件 439-1-30080\.m4s 连接断了/));
  assert.ok(h.saw(/网络回来了，按原样重新加载/));
  assert.equal(h.sh.loads.length, 2);
  assert.equal(h.sh.loads[1].at, 5, "from where it was");
  assert.ok(!h.saw(/首次加载被拒|加载连续被拒|压到 qn/));
  check("load with no answer while offline: waits, then the same load again (same family, tier, position)");
}

/* ---- a load that keeps getting no answer while bilibili answers ---- */
{
  const h = player();
  const e = h.err(1002, "30080").detail;
  h.sh.loadResults = Array(12).fill(e);
  h.reach.answers = Array(12).fill(true);
  h.c.Player.startTiming();
  h.c.Player.playDash(dashFixture(), 0);
  await h.advance(30000);
  assert.ok(h.saw(/首次加载没连上（code=1002.*），3 秒后重来一次（镜像改从 upos-sz-mirrorcosov\.bilivideo\.com 出发）/));
  assert.ok(h.saw(/加载连续没连上（code=1002.*），从 qn\d+ 再压到 qn\d+ 试一次/));
  assert.ok(!h.saw(/(?<!没)被拒/), "no refusal words");
  const errs = h.errors();
  assert.equal(errs.length, 1, JSON.stringify(errs));
  assert.equal(errs[0], "网络卡住（视频服务器连不上：连接断了、没有 HTTP 状态（code=1002）），加载阶梯用尽");
  check("load with no answer while online: mirror rotated, the ladder in the network's words, exit 网络卡住");
}

/* ---- a real refusal on load is still a refusal ---- */
{
  const h = player();
  h.sh.loadResults = [h.err(1001, "30080", { data: [AKAM + "30080" + Q, 403, "", {}, 1] }).detail];
  h.c.Player.startTiming();
  h.c.Player.playDash(dashFixture(), 0);
  await h.advance(100);
  assert.equal(h.reach.asked, 0, "no reachability question for a 403");
  assert.ok(h.saw(/镜像 upos-hz-mirrorakam\.akamaized\.net 返回 403/));
  check("a load 403 keeps its own path (no reachability probe)");
}

/* ---- bilibili's video file ends at 316.5 s of 1901 s ---- */
{
  const h = player();
  await h.start();
  const index = (end) => ({
    find: (t) => (t < end ? Math.floor(t / 5) : null),
    get: (pos) => ({ getEndTime: () => Math.min(end, (pos + 1) * 5) }),
  });
  h.sh.tracks = [{ active: true, videoId: 7 }];
  h.sh.manifest = { variants: [{ video: { id: 7, segmentIndex: index(316.5) } }] };
  h.v.currentTime = 316.1;
  h.v.fire("timeupdate");
  await h.advance(16000);
  assert.ok(h.saw(/视频这一路（hev1）的分段索引只到 316\.5s（5:16），标的时长 1901\.0s（31:41）.*换 avc1/));
  assert.equal(h.sh.loads.length, 2, "one other file");
  await h.advance(16000);
  assert.ok(h.saw(/（hev1 也一样） —— B 站那边的文件就到这儿，不再重建/));
  assert.deepEqual(h.errors(), ["画面只到 5:16（标的时长 31:41）"]);
  assert.equal(h.sh.loads.length, 2, "no ladder after that");
  assert.ok(!h.saw(/走重载阶梯/));
  /* An index that runs on is the old stall. */
  const h2 = player();
  await h2.start();
  h2.sh.tracks = [{ active: true, videoId: 7 }];
  h2.sh.manifest = { variants: [{ video: { id: 7, segmentIndex: index(1901) } }] };
  h2.v.currentTime = 316.1;
  h2.v.fire("timeupdate");
  await h2.advance(16000);
  assert.ok(h2.saw(/卡住 15 秒无错误也无进展，当作断连，走重载阶梯/));
  assert.ok(!h2.saw(/分段索引只到/));
  check("short video index: avc1 once, then 「画面只到 5:16（标的时长 31:41）」 — no ladder; a full index is the old stall");
}

/* ======== app.js ======== */
function app() {
  const src = source("app.js");
  const anchor = "    window.onload = function () {";
  assert.equal(src.split(anchor).length, 2, "app.js test hook location changed");
  const hooked = src.replace(anchor, `
    window.__netTest = {
        mint: mintStrong,
        setPlaying: function (p) { playing = p; },
        stub: function (o) { trouble = o.trouble; toast = o.toast; report = o.report; failOut = o.failOut; askLogin = o.askLogin; }
    };
` + anchor);
  let now = 1_800_000_000_000, nextId = 0;
  const timers = new Map(), nodes = new Proxy({}, { get: (t, id) => (t[id] = t[id] || { className: "", textContent: "", style: {} }) });
  const out = { troubles: [], toasts: [], lines: [], failOuts: 0, reach: [], strong: [] };
  let handler = null;
  const sandbox = {
    window: {}, console, Math, JSON, String, Number, Array, Object, RegExp, Error, parseInt, parseFloat, isFinite,
    Date: class extends Date { constructor(...a) { super(...(a.length ? a : [now])); } },
    setTimeout: (fn, ms = 0) => { const id = ++nextId; timers.set(id, { fn, at: now + ms }); return id; },
    clearTimeout: (id) => timers.delete(id),
    document: { getElementById: (id) => nodes[id], addEventListener() {}, body: {}, querySelector: () => null },
    localStorage: { getItem: () => null, setItem() {} },
    HoldSpeed: { create: () => ({ key: () => false, begin() {}, cancel() {}, interrupt() {} }) },
    Nav: { onKey() {}, onBack() {}, KEY: {} },
    Player: { on(fn) { handler = fn; }, mode: () => "mse", stop() {}, timings: () => "", hasPosition: () => false, position: () => 0, startTiming() {},
              badFilesFor: () => [] },
    Settings: { get: (k, d) => d, set() {} },
    Diag: { record() {}, priv: (v) => v, plain: (v) => v, incident() {} },
    Auth: { accessKey: () => "k", isLoggedIn: () => true },
    API: {
      strongProgress: () => "",
      reachable(cb, ms) { const up = out.reach.shift(); out.reachTimeout = ms; sandbox.setTimeout(() => cb(up, up ? "HTTP 200" : "HTTP 0", 40), 40); },
      playurlDashStrong(aid, cid, qn, ok, fail) { const r = out.strong.shift(); sandbox.setTimeout(() => (r.ok ? ok({ strong: true }) : fail(r.why)), r.after); },
    },
    REPORT_TO: "",
  };
  vm.createContext(sandbox);
  vm.runInContext(hooked, sandbox, { filename: "app.js" });
  const T = sandbox.window.__netTest;
  T.stub({ trouble: (t) => out.troubles.push(t), toast: (t) => out.toasts.push(t), report: (k, l) => out.lines.push(k + ": " + l),
           failOut: () => { out.failOuts++; }, askLogin: (t) => out.toasts.push(t) });
  function advance(ms) {
    const end = now + ms;
    for (;;) {
      const due = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      now = due[1].at; timers.delete(due[0]); due[1].fn();
    }
    now = end;
  }
  return { T, out, advance, handler: () => handler };
}

/* ---- the strong-token mint: quick failure, hang with the network gone, hang with it there ---- */
{
  const a = app();
  const session = { cid: 9, detail: { bvid: "BV1x", title: "t", cid: 9 } };
  a.T.setPlaying(session);
  let res = null;
  /* 8es2b2k4: hung twenty seconds, nothing answers → no second mint. */
  a.out.strong = [{ why: "HTTP 0", after: 20019 }];
  a.out.reach = [false];
  a.T.mint(1, 9, 80, () => { res = "ok"; }, (w) => { res = "fail " + w; });
  a.advance(21000);
  assert.equal(res, "fail HTTP 0");
  assert.equal(a.out.strong.length, 0, "one mint only");
  assert.equal(a.out.reachTimeout, 5000);
  assert.ok(a.out.lines.some((l) => /强令牌没连上（HTTP 0，吊了 20019ms），B 站接口也没答（HTTP 0）—— 电视这会儿连不上网，不再铸/.test(l)));
  /* S2BW-RG2V: hung, bilibili answers → minted again at once. */
  res = null;
  a.out.strong = [{ why: "timeout", after: 20000 }, { ok: true, after: 382 }];
  a.out.reach = [true];
  a.T.mint(1, 9, 80, () => { res = "ok"; }, (w) => { res = "fail " + w; });
  a.advance(21000);
  assert.equal(res, "ok");
  assert.ok(a.out.lines.some((l) => /吊了 20000ms），B 站接口答了（HTTP 200，40ms），再铸一次/.test(l)));
  /* A quick failure: two seconds on, no question asked. */
  res = null;
  a.out.strong = [{ why: "network error", after: 300 }, { ok: true, after: 300 }];
  a.out.reach = [];
  a.T.mint(1, 9, 80, () => { res = "ok"; }, (w) => { res = "fail " + w; });
  a.advance(1000);
  assert.equal(res, null, "waiting the two seconds");
  a.advance(2000);
  assert.equal(res, "ok");
  assert.ok(a.out.lines.some((l) => /强令牌没连上（network error，300ms），2 秒后再铸一次/.test(l)));
  /* A refusal is an answer. */
  res = null;
  a.out.strong = [{ why: "code -404 啥都木有", after: 100 }];
  a.T.mint(1, 9, 80, () => { res = "ok"; }, (w) => { res = "fail " + w; });
  a.advance(500);
  assert.equal(res, "fail code -404 啥都木有");
  check("mint: a hang into a dead network is not repeated; a hang with bilibili answering is; a quick failure waits 2 s; a refusal is final");
}

/* ---- the exits player.js has settled, and a video gone during a suspend ---- */
{
  const a = app();
  const fresh = () => ({ cid: 9, route: "dash", shown: true, startMs: 0, detail: { bvid: "BV1x", title: "t", cid: 9 },
                          dashReady: { strong: false }, urls: [] });
  a.T.setPlaying(fresh());
  a.handler()("error", "网络卡住（电视连不上网：连接断了、没有 HTTP 状态（code=1002），等了 47 秒没恢复）");
  assert.deepEqual(a.out.troubles, ["网络一直不顺，视频数据下不来——检查一下电视的网络，或者过一会儿再试"]);
  assert.equal(a.out.failOuts, 1);
  assert.ok(!a.out.lines.some((l) => /用 DASH 原地重启|最后一手：/.test(l)), "no restart, no durl: " + a.out.lines.join(" | "));

  a.T.setPlaying(fresh());
  a.handler()("error", "画面只到 5:16（标的时长 31:41）");
  assert.equal(a.out.troubles[1], "B 站那边这个视频的画面只到 5:16（标的时长 31:41），后面放不了，换一个视频看吧");
  assert.equal(a.out.failOuts, 2);
  assert.ok(!a.out.lines.some((l) => /用 DASH 原地重启|最后一手：/.test(l)));

  const gone = fresh();
  gone.shown = false;
  a.T.setPlaying(gone);
  a.handler()("error", "渐进式重取失败：code -404 啥都木有");
  assert.equal(a.out.troubles.length, 2, "not an incident");
  assert.deepEqual(a.out.toasts, ["这个视频看不了了：B 站上已经没有它了（可能被删除或下架）"]);
  assert.ok(a.out.lines.some((l) => /不算出事（稿件没了）：BV1x t 重取播放地址答 -404/.test(l)));
  assert.equal(a.out.failOuts, 3);
  check("app.js: offline and short-file exits are final (no restart, no durl); a -404 on refetch is 「稿件没了」, not uploaded");
}

console.log(`net-failure: all ${checks} checks passed`);
