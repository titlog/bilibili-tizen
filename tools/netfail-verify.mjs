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
 *   - 9aw3c885 (12-13): the unload queued by the expiry refetch's
 *     Player.stop() raised 7003, and it exited the refetched session. Shaka's
 *     error event now carries the load's generation (shakaLoadGen).
 *
 *   - C7GX / ZFWJ (12-29): the decoder takes nothing, in any codec or tier, and
 *     the exit said 「视频流被拒绝（403）」. Three failures with the data in the
 *     buffer over two files or tiers (across videos) → 「电视的解码器没反应了」;
 *     one bad file, a hung link or ten seconds of picture do not get there.
 *
 *   - a seek the television drops (2027-01-02, seen on our own set at 4K): one
 *     made while the last is landing waits for it; one that is dead with its
 *     data in is made again, twice, then it is the ladder's.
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
    unload() { sh.unloads = (sh.unloads || 0) + 1; return sh.holdUnload ? new Promise((r) => { sh.releaseUnload = r; }) : Promise.resolve(); }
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
  async function start(dash) {
    c.Player.startTiming();
    c.Player.playDash(dash || dashFixture(), 0);
    await flush();
    v.currentTime = 30; v.duration = 1901;
    v.fire("playing");
    v.fire("timeupdate");
  }
  const err = (code, file, extra) => ({ detail: Object.assign({ category: 1, code, severity: 2, data: [AKAM + file + Q, {}, 1] }, extra) });
  /* 电视挂起 `ms`：什么都不跑，醒来时这期间到点的计时器一起晚着触发。 */
  function suspend(ms) {
    now += ms;
    for (const t of timers.values()) { if (t.at < now) { t.at = now; } }
  }
  return { c, sh, reach, logs, events, v, advance, suspend, start, err,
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

/* ---- 等网络的时候挂起：从醒来重新等 ---- */
{
  /* 2026-12-20：等的时间按墙钟算，等的时候挂起的电视醒来时早过了 NET_WAIT_MAX，
   * 当场「网络卡住」退出 —— 为睡过去的一整夜报一次出事。 */
  const h = player();
  await h.start();
  h.reach.answers = Array(60).fill(false);
  h.sh.handlers.error(h.err(1002, "30080"));
  await h.advance(10000);
  h.suspend(600000);
  await h.advance(1000);
  assert.deepEqual(h.errors(), [], "not over because of the night");
  assert.ok(h.saw(/等网络期间挂起过（下一次问晚了 \d+ 秒）—— 等的时间从现在重新算/), h.logs.slice(-4).join(" | "));
  await h.advance(30000);
  assert.deepEqual(h.errors(), [], "a fresh NET_WAIT from the wake");
  await h.advance(15000);
  assert.equal(h.errors().length, 1);
  assert.match(h.errors()[0], /^网络卡住（电视连不上网：连接断了、没有 HTTP 状态（code=1002），等了 4\d 秒没恢复）$/);
  check("suspended while waiting for the network: the wait restarts at the wake, then 网络卡住 after a fresh NET_WAIT");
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

/* ---- 9aw3c885: the unload of a torn-down player raises 7003 — not the next session's error ---- */
{
  /* The set woke from a 22-hour suspend: the manifest's signatures had run out,
   * a 1001 became 「清单已过期」, app.js refetched and called Player.stop() —
   * and the unload that stop queued raised 7003 OBJECT_DESTROYED, which went
   * out as 「shaka error code=7003」 and exited the refetched session. */
  const h = player();
  const dash = dashFixture();
  dash.deadline = Math.floor(1_800_000_000_000 / 1000) + 400;   /* stale 300 s before it, as manifestStale */
  dash.fetchedAt = 1_800_000_000_000;
  await h.start(dash);
  for (let i = 0; i < 40; i++) { h.v.currentTime += 3; h.v.fire("timeupdate"); await h.advance(3000); }
  h.sh.handlers.error(h.err(1001, "30077", { data: [AKAM + "30077" + Q, 403, "", {}, 1] }));
  await h.advance(10);   /* the harness answers every error with Player.stop(), as app.js does */
  assert.deepEqual(h.errors(), ["清单已过期"]);
  h.sh.handlers.error({ detail: { category: 7, code: 7003, severity: 2, data: [] } });
  await h.advance(10);
  assert.deepEqual(h.errors(), ["清单已过期"], "the 7003 went nowhere");
  assert.ok(h.saw(/shaka code=7003 category=7 severity=2.* 来自已经拆掉（或还没开始）的那次加载，丢弃/));

  /* The refetch's load queued behind an unload that has not finished: what
   * Shaka says meanwhile is the old one's; once the new load runs, a 7003
   * is still teardown noise, and a real critical error is the new session's. */
  const g = player();
  await g.start();
  g.sh.holdUnload = true;
  g.c.Player.stop();
  g.c.Player.playDash(dashFixture(), 2000);
  await g.advance(10);
  assert.equal(g.sh.loads.length, 1, "the new load waits for the unload");
  g.sh.handlers.error(g.err(1002, "30077"));
  g.sh.handlers.error({ detail: { category: 7, code: 7003, severity: 2, data: [] } });
  await g.advance(10);
  assert.deepEqual(g.errors(), []);
  assert.equal(g.reach.asked, 0, "the old load's 1002 did not start a network wait");
  g.sh.holdUnload = false;
  g.sh.releaseUnload();
  await g.advance(10);
  assert.equal(g.sh.loads.length, 2, "the new load ran");
  g.sh.handlers.error({ detail: { category: 7, code: 7003, severity: 2, data: [] } });
  await g.advance(10);
  assert.deepEqual(g.errors(), [], "7003 during a current load is teardown noise too");
  g.sh.handlers.error({ detail: { category: 4, code: 4001, severity: 2, data: [] } });
  await g.advance(10);
  assert.equal(g.errors().length, 1, "a real error of the current load still reaches app.js");
  assert.match(g.errors()[0], /^shaka error code=4001/);
  check("9aw3c885: 7003 from the unload after 清单已过期 is dropped; errors before the next load starts are the old one's; the new load's own errors still count");
}

/* ---- C7GX / ZFWJ: the data is in the buffer and nothing decodes it ---- */
{
  const buffered = (h, s, e) => { h.v.buffered = { length: 1, start: () => s, end: () => e }; };
  const stuckAt = async (h, at, to) => { h.v.currentTime = at; h.v.readyState = 4; buffered(h, 0, to); h.v.fire("timeupdate"); };
  /* C7GX: 0.7 s, 75 s buffered, every rung the same. */
  const h = player();
  await h.start();
  await stuckAt(h, 0.7, 75);
  await h.advance(17000);
  assert.ok(h.saw(/数据在缓冲区里而画面不走，是解码卡住/), h.logs.slice(-6).join(" | "));
  assert.ok(!h.saw(/当作断连/), "not called a dropped link");
  assert.equal(h.c.Player.decoderDead(), false, "one stall is one file");
  for (let i = 0; i < 12 && !h.errors().length; i++) { await h.advance(16000); }
  assert.equal(h.errors().length, 1, "the ladder ran out");
  assert.equal(h.c.Player.decoderDead(), true);
  assert.ok(h.saw(/换了文件也一样，像是这台电视的解码器没反应/));
  /* The next video plays: ten seconds of moving picture and it is forgotten. */
  await h.start();
  assert.equal(h.c.Player.decoderDead(), true, "kept across videos");
  for (let i = 0; i < 13; i++) { h.v.currentTime += 1; buffered(h, 0, h.v.currentTime + 20); await h.advance(1000); }
  assert.equal(h.c.Player.decoderDead(), false, "a picture that moves wipes it");

  /* ZFWJ: 3016 twice a video, over three videos. */
  const other = (n) => JSON.parse(JSON.stringify(dashFixture()).replaceAll("439-1-", "44" + n + "-1-"));
  const z = player();
  for (let i = 0; i < 3; i++) {
    await z.start(other(i));
    z.sh.handlers.error({ detail: { category: 3, code: 3016, severity: 2, data: [3] } });
    await z.advance(4000);
    z.sh.handlers.error({ detail: { category: 3, code: 3015, severity: 2, data: [] } });
    await z.advance(4000);
    z.c.Player.stop();
    await z.advance(10);
  }
  assert.equal(z.c.Player.decoderDead(), true);
  await z.advance(1800000);
  assert.equal(z.c.Player.decoderDead(), false, "half an hour later it is history");

  /* The same file refused over and over is that file. */
  const f = player();
  for (let i = 0; i < 4; i++) {
    await f.start();
    f.sh.handlers.error({ detail: { category: 3, code: 3016, severity: 2, data: [3] } });
    await f.advance(4000);
    f.c.Player.stop();
    await f.advance(10);
  }
  assert.ok(f.saw(/解码器那一侧的失败，第 4 次/));
  assert.equal(f.c.Player.decoderDead(), false, "one file, four times");

  /* A stall with an empty buffer is the link, however often. */
  const e = player();
  await e.start();
  e.v.currentTime = 30; e.v.readyState = 2; buffered(e, 0, 30.2); e.v.fire("timeupdate");
  for (let i = 0; i < 12 && !e.errors().length; i++) { await e.advance(16000); }
  assert.equal(e.errors().length, 1);
  assert.equal(e.c.Player.decoderDead(), false);
  assert.ok(!e.saw(/解码器那一侧的失败/));
  check("C7GX / ZFWJ: data in the buffer and no picture over several files is the decoder; kept across videos, wiped by a moving picture or half an hour; an empty buffer never counts");
}

/* ======== app.js ======== */
function app() {
  const src = source("app.js");
  const anchor = "    window.onload = function () {";
  assert.equal(src.split(anchor).length, 2, "app.js test hook location changed");
  const hooked = src.replace(anchor, `
    window.__netTest = {
        mint: mintStrong,
        downgrade: downgrade,
        feed: function (kind) { loadFeed(kind, false, 0); },
        stubFeed: function (o) {
            setScreen = o.setScreen; showError = o.showError;
            markTab = function () {}; refreshHistoryIfStale = function () {};
            renderGrid = function (items) { o.setScreen("grid " + items.length); }; tellBoot = function () {};
        },
        setPlaying: function (p) { playing = p; },
        beat: function (t) { lastBeat = t; },
        stub: function (o) { trouble = o.trouble; toast = o.toast; report = o.report; failOut = o.failOut; askLogin = o.askLogin; }
    };
` + anchor);
  let now = 1_800_000_000_000, nextId = 0;
  const timers = new Map(), nodes = new Proxy({}, { get: (t, id) => (t[id] = t[id] || { className: "", textContent: "", style: {} }) });
  const out = { troubles: [], toasts: [], lines: [], failOuts: 0, reach: [], strong: [], progPlays: [], dashAnswer: null, progStrong: null, feed: [], screens: [], errorsShown: [] };
  let handler = null;
  const sandbox = {
    window: {}, console, Math, JSON, String, Number, Array, Object, RegExp, Error, parseInt, parseFloat, isFinite,
    Date: class extends Date { constructor(...a) { super(...(a.length ? a : [now])); } },
    setTimeout: (fn, ms = 0) => { const id = ++nextId; timers.set(id, { fn, at: now + ms }); return id; },
    clearTimeout: (id) => timers.delete(id),
    document: { getElementById: (id) => nodes[id], addEventListener() {}, body: {}, querySelector: () => null },
    localStorage: { getItem: () => null, setItem() {} },
    HoldSpeed: { create: () => ({ key: () => false, begin() {}, cancel() {}, interrupt() {} }) },
    Nav: { onKey() {}, onBack() {}, KEY: {}, reset() {}, current: () => null },
    Player: { on(fn) { handler = fn; }, mode: () => "mse", stop() {}, timings: () => "", hasPosition: () => false, position: () => 0, startTiming() {},
              decoderDead: () => !!out.decoderDead,
              badFilesFor: () => [], learnRoute() {}, pickDashVideo: () => null, playDash() {}, rate: () => 1,
              playProgressive(url, at) { out.progPlays.push(url); } },
    Settings: { get: (k, d) => d, set() {}, savedQnCap: () => 120 },
    Diag: { record() {}, priv: (v) => v, plain: (v) => v, incident() {} },
    Auth: { accessKey: () => "k", isLoggedIn: () => true },
    API: {
      strongProgress: () => "",
      reachable(cb, ms) { const up = out.reach.shift(); out.reachTimeout = ms; sandbox.setTimeout(() => cb(up, up ? "HTTP 200" : "HTTP 0", 40), 40); },
      playurlDashStrong(aid, cid, qn, ok, fail) { const r = out.strong.shift(); sandbox.setTimeout(() => (r.ok ? ok({ strong: true }) : fail(r.why)), r.after); },
      playurlDash(bvid, cid, qn, ok, fail) { sandbox.setTimeout(() => fail(out.dashAnswer || "no dash streams"), 50); },
      playurlProgressiveStrong(aid, cid, qn, ok, fail) { out.progStrongAsked = aid; const r = out.progStrong; sandbox.setTimeout(() => (r && r.ok ? ok(r.ok) : fail((r && r.why) || "app 端点也没有单文件")), 60); },
      view(bvid, ok) { sandbox.setTimeout(() => ok({ aid: 0 }), 10); },
      recommended(page, ok, fail) { const r = out.feed.shift(); sandbox.setTimeout(() => (r.ok ? ok([{ bvid: "BV1" }]) : fail(r.why)), r.after); },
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
  function suspend(ms) {
    now += ms;
    for (const t of timers.values()) { if (t.at < now) { t.at = now; } }
  }
  return { T, out, advance, suspend, now: () => now, handler: () => handler };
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

/* ---- the decoder takes nothing: said as that, not as the durl's 403 ---- */
{
  const DEAD = "电视的解码器没反应了，换视频也一样——退出 App 重新打开；还不行就把电视关机再打开";
  const fresh = () => ({ cid: 9, route: "dash", startMs: 0, downgraded: true, refused: true, progTried: true, detail: { bvid: "BV1x", title: "t", cid: 9 }, urls: [] });
  const a = app();
  a.out.decoderDead = true;
  a.T.setPlaying(fresh());
  a.handler()("error", "卡死无进展，重载阶梯用尽");
  assert.deepEqual(a.out.troubles, [DEAD]);
  assert.equal(a.out.failOuts, 1);
  assert.ok(a.out.lines.some((l) => /有声退出（解码器没反应；渐进式 403 被拒）/.test(l)), a.out.lines.join(" | "));
  /* A network that hung stays the network's; without the evidence 403 stays 403. */
  a.T.setPlaying(fresh());
  a.handler()("error", "网络卡住（分段请求吊着没回），重载阶梯用尽");
  assert.match(a.out.troubles[1], /^网络一直不顺/);
  a.out.decoderDead = false;
  a.T.setPlaying(fresh());
  a.handler()("error", "卡死无进展，重载阶梯用尽");
  assert.match(a.out.troubles[2], /^视频流被拒绝（403）/);
  check("app.js: a dead decoder is told as that (reopen the app, restart the set); a hung network and a real 403 keep their own words");
}

/* ---- nstyr8q8: a single-file-only video refused under the web token ---- */
{
  /* An old upload bilibili serves only as one file (qn=16): AVPlay's 403,
   * no DASH from the fallback. The strong token's single file is asked once
   * and played; when there is none, the screen says what happened in Chinese
   * — not 「播放失败：no dash streams」. */
  const a = app();
  const s1 = { cid: 9, route: "progressive", canDowngrade: true, detail: { bvid: "BV1old", aid: 77, title: "t", cid: 9 }, urls: ["http://x/1.mp4"] };
  a.T.setPlaying(s1);
  a.out.progStrong = { ok: { url: "http://strong/1.mp4", urls: ["http://strong/1.mp4"], quality: 16, accept: [16] } };
  a.T.downgrade("probe 403");
  a.advance(500);
  assert.equal(a.out.progStrongAsked, 77);
  assert.deepEqual(a.out.progPlays, ["http://strong/1.mp4"], "the strong single file is played");
  assert.equal(a.out.failOuts, 0);
  assert.ok(a.out.lines.some((l) => /单文件被拒（probe 403）、也没有 DASH：问 app 端点要强令牌的单文件/.test(l)));
  assert.ok(a.out.lines.some((l) => /强令牌单文件 qn=16 accept=16，走 AVPlay/.test(l)));

  const b = app();
  const s2 = { cid: 9, route: "progressive", canDowngrade: true, detail: { bvid: "BV1old", aid: 77, title: "t", cid: 9, upowerOnly: false }, urls: ["http://x/1.mp4"] };
  b.T.setPlaying(s2);
  b.out.progStrong = { why: "app 端点也没有单文件" };
  b.T.downgrade("probe 403");
  b.advance(5000);
  assert.deepEqual(b.out.progPlays, []);
  assert.deepEqual(b.out.troubles, ["这个视频 B 站只给了单个文件，而那个文件被服务器拒绝了（403）——过几分钟再试，或者换一个视频"]);
  assert.equal(b.out.failOuts, 1);
  assert.ok(!b.out.troubles.some((t) => /no dash streams/.test(t)));
  check("nstyr8q8: single file refused, no DASH → the strong token's single file once; none → a Chinese exit, not 「no dash streams」");
}

/* ---- ey3h266y: a cold start whose first answers are a slow HTTP 0 ---- */
{
  /* Every request answered HTTP 0 after ~11 s and the error page came up at
   * once — only a quick failure was asked again; the upload eight seconds
   * later connected. Now a slow one asks whether bilibili answers. */
  const a = app();
  a.T.stubFeed({ setScreen: (h) => a.out.screens.push(h), showError: (m) => a.out.errorsShown.push(m) });
  /* Slow HTTP 0, bilibili does not answer (yet): the quick-failure waits. Then it comes. */
  a.out.feed = [{ why: "HTTP 0", after: 11000 }, { ok: true, after: 300 }];
  a.out.reach = [false];
  a.T.feed("rcmd");
  a.advance(11000 + 40 + 2000 + 400);
  assert.deepEqual(a.out.errorsShown, [], "no error page");
  assert.ok(a.out.lines.some((l) => /rcmd 连不上（HTTP 0，吊了 11000ms），B 站接口也没答（HTTP 0），2 秒后自动重来（第 1 次）/.test(l)), a.out.lines.join(" | "));
  assert.equal(a.out.feed.length, 0, "asked again");
  /* Slow HTTP 0 and bilibili answers: again at once. */
  const b = app();
  b.T.stubFeed({ setScreen: (h) => b.out.screens.push(h), showError: (m) => b.out.errorsShown.push(m) });
  b.out.feed = [{ why: "HTTP 0", after: 11000 }, { ok: true, after: 300 }];
  b.out.reach = [true];
  b.T.feed("rcmd");
  b.advance(11000 + 40 + 400);
  assert.equal(b.out.feed.length, 0);
  assert.ok(b.out.lines.some((l) => /B 站接口答了（HTTP 200，40ms），马上重来（第 1 次）/.test(l)));
  assert.deepEqual(b.out.errorsShown, []);
  /* Slow every time: the 25 s budget ends it on the error page, as before. */
  const c2 = app();
  c2.T.stubFeed({ setScreen: (h) => c2.out.screens.push(h), showError: (m) => c2.out.errorsShown.push(m) });
  c2.out.feed = [{ why: "HTTP 0", after: 11000 }, { why: "HTTP 0", after: 11000 }, { why: "HTTP 0", after: 11000 }];
  c2.out.reach = [false, false, false];
  c2.T.feed("rcmd");
  c2.advance(60000);
  assert.deepEqual(c2.out.errorsShown, ["连不上 B 站，检查一下电视的网络（HTTP 0）"]);
  assert.equal(c2.out.feed.length, 1, "two attempts inside the budget, not three: " + c2.out.lines.join(" | "));
  /* A quick HTTP 0 keeps its own path: no reachability question. */
  const d = app();
  d.T.stubFeed({ setScreen: (h) => d.out.screens.push(h), showError: (m) => d.out.errorsShown.push(m) });
  d.out.feed = [{ why: "HTTP 0", after: 300 }, { ok: true, after: 300 }];
  d.T.feed("rcmd");
  d.advance(3000);
  assert.ok(d.out.lines.some((l) => /rcmd 连不上（HTTP 0），2 秒后自动重来（第 1 次）/.test(l)));
  assert.equal(d.out.reachTimeout, undefined, "not asked");
  check("ey3h266y: a slow HTTP 0 at cold start asks reachability — answers → again at once, silent → the same waits, 25 s budget; a quick one as before");
}

/* ---- 2026-12-20：页签加载的重试和请求跨过挂起 ---- */
{
  const ERR = "连不上 B 站，检查一下电视的网络（HTTP 0）";
  const mk = () => {
    const a = app();
    a.T.stubFeed({ setScreen: (h) => a.out.screens.push(h), showError: (m) => a.out.errorsShown.push(m) });
    return a;
  };
  /* c645he9a / 2796nj57：挂起 17 小时之前发出的请求，醒来那一秒才答 HTTP 0
   * —— 不出错误页，像醒来那样马上再要。 */
  const a = mk();
  a.out.feed = [{ why: "HTTP 0", after: 61121000 }, { ok: true, after: 300 }];
  a.T.feed("rcmd");
  a.advance(61121000 + 1000);
  assert.deepEqual(a.out.errorsShown, [], "no error page: " + a.out.lines.join(" | "));
  assert.ok(a.out.lines.some((l) => /^feed: rcmd 这次请求从发出到失败 61121 秒（HTTP 0） —— 中间挂起过，不算：预算从现在重算，当作醒来再要$/.test(l)), a.out.lines.join(" | "));
  assert.equal(a.out.feed.length, 0, "asked again");
  assert.deepEqual(a.out.screens.slice(-1), ["grid 1"]);

  /* 4V4Z（ap9rt446）：很快的 HTTP 0，重试 2、3 秒，第三次重试之前电视睡了
   * 1500 秒 —— 醒来预算重算，不是「前后 1501 秒」加错误页。 */
  const b = mk();
  b.out.feed = [{ why: "HTTP 0", after: 300 }, { why: "HTTP 0", after: 300 }, { why: "HTTP 0", after: 300 },
                { why: "HTTP 0", after: 300 }, { ok: true, after: 300 }];
  b.T.feed("rcmd");
  b.advance(300 + 2000 + 300 + 3000 + 300 + 100);   /* three attempts out; the third retry waits 5 s */
  assert.ok(b.out.lines.some((l) => /rcmd 连不上（HTTP 0），5 秒后自动重来（第 3 次）/.test(l)), b.out.lines.join(" | "));
  b.suspend(1500000);
  b.advance(10000);
  assert.deepEqual(b.out.errorsShown, [], "no error page: " + b.out.lines.join(" | "));
  assert.ok(b.out.lines.some((l) => /^feed: rcmd 重来的计时器晚了 149\d 秒 —— 中间挂起过，不算：预算从现在重算，当作醒来再要$/.test(l)), b.out.lines.join(" | "));
  assert.ok(b.out.lines.some((l) => /rcmd 加载失败（HTTP 0），3 秒后自动重来一次/.test(l)), "the wake's silent retry");
  assert.equal(b.out.feed.length, 0);
  assert.deepEqual(b.out.screens.slice(-1), ["grid 1"]);

  /* 对照：醒着、整整 25 秒都是很快的 HTTP 0 —— 照旧错误页。 */
  const c3 = mk();
  c3.out.feed = Array(12).fill({ why: "HTTP 0", after: 300 });
  c3.T.feed("rcmd");
  c3.advance(40000);
  assert.deepEqual(c3.out.errorsShown, [ERR]);
  assert.ok(!c3.out.lines.some((l) => /挂起过/.test(l)));
  assert.ok(c3.out.lines.some((l) => /rcmd 加载失败（HTTP 0），给了重试按钮（连不上，自动重来了 4 次，前后 \d+ 秒）/.test(l)), c3.out.lines.join(" | "));

  /* 心跳在跳时的慢失败（登录后的直播页签先后问两样，醒着也可能 35 秒）：
   * 不是挂起 —— 照旧由预算结束。 */
  const d2 = mk();
  d2.T.beat(d2.now());
  d2.out.feed = [{ why: "HTTP 0", after: 35000 }, { ok: true, after: 300 }];
  d2.out.reach = [false];
  d2.T.feed("rcmd");   /* the harness answers rcmd only; the path is the same for every tab */
  d2.advance(36000);
  assert.deepEqual(d2.out.errorsShown, [ERR], d2.out.lines.join(" | "));
  assert.ok(!d2.out.lines.some((l) => /挂起过/.test(l)));
  check("a feed across a suspension: a 17 h request or a retry 1500 s late starts the budget again (no error page, no incident); awake 25 s still ends on it; a slow failure with the heartbeat going is not a suspension");
}

/* ---- 直播的播放列表被拒（12-31，75fc99q5；11-21，a7t2vwf2）---- */
{
  /* Shaka 对直播的播放列表 0.1 秒一次地重问，403 了也一样：出画面一秒后开始，14 秒 122 次、没有一次答上，观众自己换走。 */
  const LIVE = (h) => "https://d1--cn-gotcha208.bilivideo.com/live-bvc/1/live_1_2500/" + h + "?expires=1&qn=250";
  const live = async () => {
    const h = player();
    h.c.Player.playLive(LIVE("index.m3u8"));
    await h.advance(10);
    h.v.fire("playing");
    h.hiccup = (code, file, status) => h.sh.handlers.error({ detail: { category: 1, code, severity: 1, data: [LIVE(file), status] } });
    h.shown = () => h.logs.filter((l) => /可恢复的错误/.test(l)).length;
    return h;
  };
  let h = await live();
  for (let i = 0; i < 60 && !h.errors().length; i++) { h.hiccup(1001, "index.m3u8", 403); await h.advance(110); }
  assert.equal(h.errors().length, 1, "handed to app.js once");
  assert.match(h.errors()[0], /^直播：播放列表连着 3\.\d 秒答 HTTP 403（\d+ 次），换一个地址$/);
  assert.doesNotMatch(h.errors()[0], /code=3016|code=4032/, "a reconnect, not a tier or a codec");
  assert.equal(h.shown(), 3, "written three times, then counted");

  /* 中间答上过（两秒没再报）：重新数，不断开。 */
  h = await live();
  for (let k = 0; k < 4; k++) {
    for (let i = 0; i < 15; i++) { h.hiccup(1001, "index.m3u8", 403); await h.advance(110); }
    await h.advance(2500);
  }
  assert.deepEqual(h.errors(), []);
  assert.ok(h.saw(/上面那个错误一共来了 15 次，前后 1\.5 秒/), h.logs.join(" | "));

  /* 没有回答（1002）是网络，分段的 404 会随列表往前走掉：都不当播放列表被拒。日志照样只写三行。 */
  for (const [code, file, status] of [[1002, "index.m3u8", undefined], [1001, "123.m4s", 404]]) {
    h = await live();
    for (let i = 0; i < 60; i++) { h.hiccup(code, file, status); await h.advance(110); }
    assert.deepEqual(h.errors(), [], code + " " + file);
    assert.equal(h.shown(), 3);
    h.c.Player.stop();
    assert.ok(h.saw(/上面那个错误一共来了 60 次/));
  }

  /* 观众按着暂停：不在这时候重连。 */
  h = await live();
  h.c.Player.pause();
  assert.equal(h.c.Player.userPaused(), true);
  for (let i = 0; i < 60; i++) { h.hiccup(1001, "index.m3u8", 403); await h.advance(110); }
  assert.deepEqual(h.errors(), []);
  check("live: a playlist refused for three seconds is a failure (new address), an answer in between / no answer / a segment / a pause is not; the same error is written three times and counted");
}

/* ---- a seek the television drops ---- */
{
  /* `currentTime` set by hand here is the element's; count what player.js sets */
  const seekable = async () => {
    const h = player(); await h.start();
    const sets = []; let t = 30;
    Object.defineProperty(h.v, "currentTime", { get: () => t, set: (x) => { sets.push(Math.round(x * 100) / 100); t = x; }, configurable: true });
    h.sets = sets; h.at = (x) => { t = x; };
    h.buffer = (a, b) => { h.v.buffered = { length: 1, start: () => a, end: () => b }; };
    h.state = (seeking, rs) => { h.v.seeking = seeking; h.v.readyState = rs; };
    h.state(false, 4); h.buffer(0, 60);
    return h;
  };
  let h = await seekable();
  h.c.Player.seekTo(300000); assert.deepEqual(h.sets, [300], "nothing under way: at once");
  h.state(true, 1); h.buffer(0, 60);
  h.c.Player.seekTo(500000); assert.deepEqual(h.sets, [300, 500], "the one under way has no data yet: at once");
  h.buffer(498, 505);
  h.c.Player.seekTo(600000); h.c.Player.seekTo(610000);
  assert.deepEqual(h.sets, [300, 500], "landing: held");
  assert.equal(h.c.Player.position(), 610000, "the bar is where the viewer asked to be");
  h.at(500.1); h.v.fire("timeupdate");
  assert.equal(h.c.Player.position(), 610000, "and does not jump back while the first lands");
  h.state(false, 4); h.v.fire("seeked");
  assert.deepEqual(h.sets, [300, 500, 610], "landed: on to the newest, once");
  await h.advance(5000); assert.deepEqual(h.sets, [300, 500, 610]);
  h.state(true, 1); h.buffer(609, 620); h.c.Player.seekTo(700000); await h.advance(2400);
  assert.equal(h.sets.length, 3); await h.advance(200);
  assert.deepEqual(h.sets.slice(3), [700], "the first never lands: two and a half seconds, then on");
  h.buffer(698, 710); h.c.Player.seekTo(800000); h.c.Player.stop(); await h.advance(5000);
  assert.deepEqual(h.sets.filter((x) => x === 800), [], "stopped meanwhile: dropped");
  check("a seek while the last one is landing waits for it (the newest wins, the bar stays put); no data yet: at once; 2.5 s at most; gone on stop");

  h = await seekable();
  h.c.Player.seekTo(300000); h.state(true, 1); h.buffer(298, 299);
  await h.advance(8000); assert.deepEqual(h.sets, [300], "no data: not this");
  h.buffer(298, 320); await h.advance(3000); assert.deepEqual(h.sets, [300], "a slow landing is left alone");
  await h.advance(2000); assert.deepEqual(h.sets, [300, 300.05], "data in and dead for three seconds: again in place");
  assert.ok(h.saw(/数据都到了（前方 20\.0s）、画面 3 秒没动，原地再跳一次（第 1 次）/), h.logs.at(-1));
  assert.equal(h.sh.loads.length, 1, "nothing rebuilt");
  await h.advance(4000); assert.equal(h.sets.length, 3, "a second go");
  await h.advance(30000); assert.equal(h.sets.filter((x) => x >= 300 && x < 301).length, 3, "and no third");
  assert.ok(h.sh.loads.length > 1, "then it is the watchdog's");
  h = await seekable();
  h.c.Player.seekTo(300000); h.state(true, 1); h.buffer(298, 320); h.c.Player.pause(); await h.advance(20000);
  assert.deepEqual(h.sets, [300], "paused: left alone");
  check("a dead seek with its data in is made again in place, twice, before the ladder");
}

console.log(`net-failure: all ${checks} checks passed`);
