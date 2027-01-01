/* A whole live room on a pretend television: app.js's real openLive /
 * startLiveRoom / onLiveEvent / applyLiveQn, with a player that behaves as the
 * two Tizen 3.0 sets of 12-31 did (fqnrgx6m, xxvwqwsj) and a clock that jumps.
 *
 * What those sets do: MSE decodes no live stream (3016); AVPlay plays 超清
 * (720p) in FLV and in TS, refuses 原画 / 蓝光 / 4K of the same room with
 * NOT_SUPPORTED_FORMAT, and never leaves prepare on fMP4. What went wrong: with
 * 超清 on screen the viewer picked 4K / 原画 in the panel, and the room closed;
 * and one refused 原画 turned FLV off for the whole run.
 *
 *   node tools/live-tv-verify.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const source = fs.readFileSync(new URL("../app/js/app.js", import.meta.url), "utf8");
const anchor = "    window.onload = function () {";
assert.equal(source.split(anchor).length, 2, "app.js test hook location changed");
const hooked = source.replace(anchor, `
    window.__tv = {
        open: function (list) { feedCache = {}; feedCache[state.screen] = { items: list }; openLive(list[0]); },
        go: function (i) { Player.stop(); liveRoom.index = i; liveRoom.tries = 0; startLiveRoom(""); },
        zap: function (step, picked) { switchLive(step, picked); },
        pick: function (q) { dmPanel.qnPending = q; applyLiveQn(); },
        event: onLiveEvent,
        room: function () { return liveRoom; },
        flvDead: function () { return liveFlvDead; },
        stub: function (o) {
            trouble = o.trouble; toast = o.toast; report = o.report;
            stopLive = function () { liveRoom = null; Player.stop(); };
            startLiveDanmaku = stopLiveDanmaku = showLiveUi = paintLiveUi = paintDmPanel = function () {};
        }
    };
` + anchor);

const NAMES = { 20000: "4K", 10000: "原画", 400: "蓝光", 250: "超清", 150: "高清" };
const DECODE = "直播：shaka code=3016 category=3 severity=2 data[0]=3 data[1]=undefined";
const REFUSED = "PLAYER_ERROR_NOT_SUPPORTED_FORMAT";

/* tv.mse(qn) / tv.av(fmt, qn): "plays", "" (nothing ever happens) or the error.
 * tv.serve(ask, room): the tier the server gives for an ask; tv.host(fmt, qn):
 * what a look at the stream (peekStream) is answered. */
function television(tv) {
  let now = 1_800_000_000_000, nextId = 0, mode = "", session = 0;
  const timers = new Map(), lines = [], troubles = [], toasts = [], tried = [];
  const add = (fn, ms, every) => { const id = ++nextId; timers.set(id, { fn, at: now + (ms || 0), every }); return id; };
  const nodes = new Proxy({}, { get: (t, id) => (t[id] = t[id] || { className: "", textContent: "", innerHTML: "", style: {} }) });
  const start = (what) => {
    const mine = ++session;
    if (what === "") { return; }
    add(() => {
      if (mine !== session) { return; }
      if (what !== "plays") { T.event("error", what); return; }
      T.event("playing");
      if (mode !== "avplay") { return; }
      let pos = 0;
      const id = add(() => { if (mine === session) { T.event("time", { position: pos += 1000 }); } else { timers.delete(id); } }, 1000, 1000);
    }, 800);
  };
  const parse = (u) => ({ fmt: u.split("/")[3], qn: Number(/qn=(\d+)/.exec(u)[1]) });
  const sandbox = {
    window: {}, console, Math, JSON, String, Number, Array, Object, RegExp, parseInt, parseFloat, isFinite, encodeURIComponent,
    Date: class extends Date { constructor(...a) { super(...(a.length ? a : [now])); } static now() { return now; } },
    setTimeout: (fn, ms) => add(fn, ms), clearTimeout: (id) => timers.delete(id),
    setInterval: (fn, ms) => add(fn, ms, ms), clearInterval: (id) => timers.delete(id),
    document: { getElementById: (id) => nodes[id], addEventListener() {}, body: {}, querySelector: () => null },
    localStorage: { getItem: () => null, setItem() {} },
    HoldSpeed: { create: () => ({ key: () => false, begin() {}, cancel() {}, interrupt() {} }) },
    Nav: { onKey() {}, onBack() {}, KEY: {} },
    Settings: { get: (k, d) => d, set() {} },
    Diag: { record() {}, priv: (v) => v, plain: (v) => v, incident: (t) => troubles.push(t) },
    REPORT_TO: "",
    Player: {
      on() {}, mode: () => mode, timings: () => "", startTiming() {}, userPaused: () => false, liveProgress: () => null,
      stop() { session++; mode = ""; },
      playLive(u) { mode = "live"; const s = parse(u); tried.push("mse " + s.qn); start(tv.mse(s.qn)); },
      playLiveNative(u) { mode = "avplay"; const s = parse(u); tried.push(s.fmt + " " + s.qn); start(tv.av(s.fmt, s.qn)); },
    },
    API: {
      liveCodecRefused() {},
      livePlay(roomid, ok, fail, ask) {
        add(() => {
          const shut = typeof tv.closed === "function" ? tv.closed(roomid) : tv.closed;
          if (shut) { fail(shut); return; }
          const qn = tv.serve ? tv.serve(ask, roomid) : ask || 10000;
          const accept = tv.accept || [20000, 10000, 400, 250];
          const urls = (fmt) => ["a", "b"].map((h) => `https://${h}.example/${fmt}/${roomid}?qn=${qn}`);
          ok({ urls: tv.noFmp4 ? [] : urls("fmp4"), qn, qnName: NAMES[qn], codec: "avc", accept: accept.map((q) => NAMES[q]), acceptQn: accept,
               tsUrls: urls("ts"), tsQn: qn, tsQnName: NAMES[qn], tsCodec: "avc", tsAcceptQn: accept,
               flvUrls: urls("flv"), flvQn: qn, flvQnName: NAMES[qn], flvCodec: "avc", flvAcceptQn: accept, signed: true, shape: "" });
        }, 200);
      },
    },
    XMLHttpRequest: class {
      open(m, u) { this.u = u; }
      abort() {}
      send() {
        const s = parse(this.u), code = tv.host ? tv.host(s.fmt, s.qn) : 200;
        if (!code) { return; }
        add(() => {
          this.readyState = 4; this.status = code;
          this.responseText = code === 200 ? (s.fmt === "flv" ? "FLV\x01" : "#EXTM3U\n") : "";
          this.onreadystatechange();
        }, 100);
      }
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(hooked, sandbox, { filename: "app.js" });
  const T = sandbox.window.__tv;
  T.stub({ trouble: (t) => troubles.push(t), toast: (t) => toasts.push(t), report: (k, l) => lines.push(k + ": " + l) });
  return {
    T, lines, troubles, toasts, tried,
    wait(ms) {
      const end = now + ms;
      for (let n = 0; ; n++) {
        assert.ok(n < 20000, "a loop: " + tried.slice(-12).join(", "));
        const due = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) { break; }
        now = due[1].at;
        if (due[1].every) { due[1].at = now + due[1].every; } else { timers.delete(due[0]); }
        due[1].fn();
      }
      now = end;
    },
    /* The room is on screen at this tier, and moving. */
    plays(fmt, qn, why) {
      const r = T.room();
      assert.ok(r, why + ": the room closed (" + troubles.join(" / ") + "); tried " + tried.join(", "));
      assert.deepEqual([r.nativeFmt || "mse", r.qnUsed, r.moved || r.timed], [fmt, qn, true], why + "; tried " + tried.join(", "));
    },
  };
}

const tizen3 = (extra) => Object.assign({
  mse: () => DECODE,
  av: (fmt, qn) => fmt === "fmp4" ? "" : qn <= 250 ? "plays" : REFUSED,
}, extra);
const ROOMS = [{ roomid: 1 }, { roomid: 2 }];

/* fqnrgx6m, step for step. */
{
  const tv = television(tizen3());
  tv.T.open(ROOMS);
  tv.wait(10000);
  tv.plays("HTTP-FLV", 250, "in: MSE cannot, AVPlay plays 超清");
  tv.T.go(1); tv.wait(10000);
  tv.plays("HTTP-FLV", 250, "the next room steps its FLV down");
  assert.equal(tv.T.flvDead(), false, "a refused 原画 does not end FLV for the run");
  tv.T.go(0); tv.wait(10000);
  tv.plays("HTTP-FLV", 250, "back in the first room");
  for (const q of [20000, 10000, 20000]) {
    tv.tried.length = 0;
    tv.T.pick(q); tv.wait(10000);
    tv.plays("HTTP-FLV", 250, "picked qn" + q + ", refused: back to 超清");
    assert.deepEqual(tv.tried, ["flv " + q, "flv 250"], "straight back, nothing else tried");
  }
  assert.deepEqual(tv.troubles, []);
  assert.ok(tv.lines.some((l) => /HTTP-FLV 4K（qn20000）AVPlay 放不了，这个直播间回到刚才放得了的 qn250 再试/.test(l)));
}
/* xxvwqwsj: the same with no FLV answering, all of it on TS. */
{
  const tv = television(tizen3({ host: (fmt) => fmt === "flv" ? 403 : 200 }));
  tv.T.open(ROOMS); tv.wait(12000);
  tv.plays("HLS-TS", 250, "in on TS");
  tv.T.go(1); tv.wait(12000);
  tv.plays("HLS-TS", 250, "the next room, TS stepped down");
  for (const q of [10000, 20000]) {
    tv.T.pick(q); tv.wait(12000);
    tv.plays("HLS-TS", 250, "picked qn" + q + " on TS: back to 超清");
  }
  assert.deepEqual(tv.troubles, []);
  assert.ok(!tv.tried.some((t) => /^fmp4/.test(t)), "never down to fMP4");
}
console.log("✓ live on a pretend Tizen 3.0: a 画质 AVPlay refuses goes back to the tier that played, on FLV and on TS; the room stays open");

/* A tier that does play is kept, and a lower pick is not undone. */
{
  const tv = television({ mse: () => DECODE, av: (fmt, qn) => fmt === "fmp4" ? "" : qn <= 400 ? "plays" : REFUSED });
  tv.T.open(ROOMS); tv.wait(10000);
  tv.plays("HTTP-FLV", 250, "in");
  tv.T.pick(400); tv.wait(10000);
  tv.plays("HTTP-FLV", 400, "蓝光 plays: kept");
  tv.T.pick(250); tv.wait(10000);
  tv.plays("HTTP-FLV", 250, "down by choice");
  tv.T.pick(20000); tv.wait(10000);
  tv.plays("HTTP-FLV", 400, "back to the best that played");
}
/* FLV this AVPlay cannot play at any tier: TS still gets its own full ask,
 * and FLV is off for the run after one room. */
{
  const tv = television({ mse: () => DECODE, av: (fmt, qn) => fmt === "ts" && qn <= 400 ? "plays" : fmt === "fmp4" ? "" : REFUSED });
  tv.T.open([{ roomid: 1 }, { roomid: 2 }]); tv.wait(20000);
  assert.equal(tv.T.flvDead(), true);
  tv.T.go(1); tv.tried.length = 0; tv.wait(20000);
  tv.plays("HLS-TS", 400, "the best TS plays");
  assert.ok(!tv.tried.some((t) => /^flv/.test(t)), "no FLV again this run");
}
/* The Tizen 4.0 sets: prepare fails on everything. One FLV, not a tour of its tiers. */
{
  const tv = television({ mse: () => DECODE, av: () => "prepare failed: undefined: Unknown error" });
  tv.T.open(ROOMS); tv.wait(120000);
  assert.equal(tv.tried.filter((t) => /^flv/.test(t)).length, 1, tv.tried.join(", "));
  assert.equal(tv.T.flvDead(), true);
  assert.deepEqual(tv.troubles, ["这个直播间现在放不了"], "said once, and it ends");
}
/* A server that answers every ask with 原画: no loop, whatever is picked. */
{
  const tv = television(tizen3({ serve: () => 10000 }));
  tv.T.open(ROOMS); tv.wait(200000);
  assert.deepEqual(tv.troubles, ["这个直播间现在放不了"]);
  assert.ok(tv.tried.length < 20, "tried " + tv.tried.join(", "));
}
{
  let honest = true;
  const tv = television(tizen3({ serve: (ask) => honest ? ask || 10000 : 10000 }));
  tv.T.open(ROOMS); tv.wait(10000);
  tv.plays("HTTP-FLV", 250, "in");
  honest = false; tv.tried.length = 0;
  tv.T.pick(10000); tv.wait(200000);
  assert.equal(tv.T.room(), null, "nothing left that plays");
  assert.ok(tv.tried.length < 20, "tried " + tv.tried.join(", "));
}
/* 原画 and nothing else on offer (the small rooms), refused: no word on FLV. */
{
  const tv = television(tizen3({ accept: [10000], noFmp4: true }));
  tv.T.open(ROOMS); tv.wait(60000);
  assert.equal(tv.T.flvDead(), false, "a big tier refused is not FLV refused");
  assert.equal(tv.troubles.length, 1);
}
console.log("✓ live tiers on AVPlay: a pick that plays is kept, FLV is given up only on its own evidence, no loops");

/* A password is the streamer's answer, not a fault to send in. */
{
  const tv = television(tizen3({ closed: "加了密码的直播间" }));
  tv.T.open(ROOMS); tv.wait(1000);
  assert.deepEqual([tv.troubles, tv.toasts, tv.T.room()], [[], ["这个直播间加了密码，电视上进不去"], null]);
}
{
  const tv = television(tizen3({ closed: "HTTP 0" }));
  tv.T.open(ROOMS); tv.wait(1000);
  assert.deepEqual([tv.troubles, tv.toasts], [["这个直播间现在放不了：HTTP 0"], []], "anything else still is");
}
console.log("✓ live: a room with a password is said, not uploaded");

/* 01-01, mqv3f4pw: 下 in a room that plays met a room with a password, then a
 * paid one, and each time the viewer was back on the grid. */
{
  const PASSWORD = "加了密码的直播间", PAID = "付费直播间", ENDED = "没在直播（live_status=0）", NONE = "没给电视放得了的流";
  const six = [1, 2, 3, 4, 5, 6].map((roomid) => ({ roomid }));
  const set = (shut, extra) => television(Object.assign({ mse: () => "plays", av: () => "plays", closed: (id) => shut[id] || "" }, extra));
  const at = (tv, id, why) => {
    const r = tv.T.room();
    assert.ok(r, why + ": back on the grid (" + tv.toasts.concat(tv.troubles).join(" / ") + ")");
    assert.deepEqual([r.item.roomid, r.timed], [id, true], why);
  };
  {
    const shut = { 2: PASSWORD, 3: PAID, 5: ENDED }, tv = set(shut);
    tv.T.open(six); tv.wait(3000); at(tv, 1, "in");
    tv.T.zap(1); tv.wait(3000); at(tv, 4, "下 goes past a password and a paid room");
    assert.deepEqual(tv.toasts, ["跳过了一个加了密码的直播间", "跳过了 2 个进不去的直播间"]);
    tv.T.zap(1); tv.wait(3000); at(tv, 6, "and past one that has ended");
    tv.T.zap(-1); tv.wait(3000); at(tv, 4, "上 the same, the other way");
    assert.deepEqual(tv.troubles, [], "answers, not faults");
    /* All the way up there is nothing open: back to 4, which was playing. */
    shut[1] = PASSWORD; tv.toasts.length = 0;
    tv.T.zap(-1); tv.wait(3000); at(tv, 4, "nothing open that way: back to the room that was on");
    assert.equal(tv.toasts[tv.toasts.length - 1], "前面的直播间都进不去，回到刚才的直播间");
    /* 下 again before the room has come up: still back to the one that played. */
    shut[5] = shut[6] = PAID;
    tv.T.zap(1); tv.wait(50); tv.T.zap(1); tv.wait(3000); at(tv, 4, "two quick presses, both shut");
    /* Picked by name in the panel: said, and back; not on to some other room. */
    tv.toasts.length = 0;
    tv.T.zap(-2, true); tv.wait(3000); at(tv, 4, "picked in the panel");
    assert.deepEqual(tv.toasts, ["这个直播间加了密码，电视上进不去，回到刚才的直播间"]);
    /* The room that was playing has ended meanwhile: then it does close, once. */
    shut[4] = ENDED;
    tv.T.zap(1); tv.wait(3000);
    assert.equal(tv.T.room(), null, "nowhere left to go");
    assert.equal(tv.toasts[tv.toasts.length - 1], "这个直播间现在没在直播");
  }
  {
    /* A room that plays and then ends under the viewer closes as before: nobody pressed 下. */
    const shut = {}, tv = set(shut);
    tv.T.open(six); tv.wait(3000); tv.T.zap(1); tv.wait(3000); at(tv, 2, "in the second");
    shut[2] = ENDED; tv.T.event("error", "直播：shaka code=1001"); tv.wait(5000);
    assert.equal(tv.T.room(), null);
  }
  {
    /* No stream for this television is passed too, and still sent in. */
    const tv = set({ 2: NONE });
    tv.T.open(six); tv.wait(3000); tv.T.zap(1); tv.wait(3000); at(tv, 3, "past it");
    assert.deepEqual(tv.troubles, ["这个直播间现在放不了：" + NONE]);
    assert.deepEqual(tv.toasts, ["跳过了一个电视放不了的直播间"]);
  }
  {
    /* A server that calls everything paid is not asked about a whole page. */
    let asked = 0;
    const many = Array.from({ length: 40 }, (_, i) => ({ roomid: i + 1 }));
    const tv = television({ mse: () => "plays", av: () => "plays", closed: (id) => { asked++; return id === 1 ? "" : PAID; } });
    tv.T.open(many); tv.wait(3000); asked = 0;
    tv.T.zap(1); tv.wait(10000); at(tv, 1, "back after ten");
    assert.equal(asked, 11, "ten rooms and the way back");
    assert.equal(tv.toasts[tv.toasts.length - 1], "连着 10 个直播间都进不去，回到刚才的直播间");
  }
  {
    /* The network going is not a shut room: said, as before. */
    const tv = set({ 2: "HTTP 0" });
    tv.T.open(six); tv.wait(3000); tv.T.zap(1); tv.wait(3000);
    assert.deepEqual([tv.T.room(), tv.troubles], [null, ["这个直播间现在放不了：HTTP 0"]]);
  }
}
console.log("✓ live: switching goes past rooms nobody can enter, and back to the one that played when there is no other");
