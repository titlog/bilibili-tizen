/* 番剧 / 影视 (PGC, 2026-11-16, from PR #19). Runs the real pgc.js, api.js,
 * episode-nav.js and app.js functions in a sandbox against fixture answers:
 *   - search/all/v2's media_bangumi / media_ft groups become pinned shows;
 *   - the PGC playurl refuses a 试看 (is_preview=1) and says why on screen;
 *   - redirect_url → ep / ss; which episode a season opens on;
 *   - the pinned shows' episode ranges, and what selecting one starts;
 *   - 继续观看 keeps a 番剧 episode's ep_id when the account's copy has none.
 * Behaviour only: nothing here matches app.js's source text.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

let body = "", requested = "";
class FakeXHR {
  open(method, url) { requested = url; }
  setRequestHeader() {}
  send() { this.readyState = 4; this.status = 200; this.responseText = body; this.onreadystatechange(); }
}
const ctx = vm.createContext({ XMLHttpRequest: FakeXHR, encodeURIComponent, decodeURIComponent });
for (const name of ["pgc", "api", "episode-nav"]) {
  vm.runInContext(fs.readFileSync(new URL(`../app/js/${name}.js`, import.meta.url), "utf8"), ctx);
}
const plain = (v) => JSON.parse(JSON.stringify(v));
const { API, PGC, EpisodeNav } = ctx;
const response = (data, result = false) => { body = JSON.stringify({ code: 0, [result ? "result" : "data"]: data }); };

/* ---- api.js / pgc.js: shapes and endpoints ---- */
response({ result: [
  { result_type: "media_bangumi", data: [{ season_id: 1733, title: '<em class="keyword">小黑</em>', cover: "http://i0.hdslb.com/bfs/bangumi/x.jpg",
    media_score: { score: 9.9, user_count: 20 }, ep_size: 2, index_show: "更新至第2话",
    eps: [{ id: 1, title: "1", badges: [{ text: "会员" }] }] }] },
  { result_type: "media_ft", data: [{ pgc_season_id: 42, title: "电影" }] },
  { result_type: "video", data: [] },
] });
API.search("test", 1, (videos, media) => {
  assert.equal(videos.length, 0); assert.equal(media.length, 2);
  assert.equal(media[0].title, "小黑"); assert.equal(media[0].episodes[0].badge, "会员");
  assert.equal(media[1].seasonId, 42);
  /* Posters through thumb(): https, sized to .pgc-cover. */
  assert.match(media[0].pic, /^https:\/\/i0\.hdslb\.com\/bfs\/bangumi\/x\.jpg@205w_275h_1c\./);
  assert.equal(media[1].pic, "");
}, assert.fail);
assert.match(requested, /\/x\/web-interface\/search\/all\/v2\?/);

response({ season_id: 1733, title: "番剧", rating: { score: 9.9 }, payment: { tip: "大会员" },
  episodes: [{ id: 1, bvid: "BV1", cid: 1 }, { ep_id: 2, bvid: "BV1", cid: 2 }],
  section: [{ title: "花絮", episodes: [{ id: 3 }] }], seasons: [{ season_id: 42, season_title: "电影" }] }, true);
let season;
API.pgcSeason(1733, false, (s) => { season = s; }, assert.fail);
assert.match(requested, /\/pgc\/view\/web\/season\?season_id=1733/);
assert.equal(season.sections[0].episodes[0].epId, 3);
assert.equal(season.seasons[0].seasonId, 42);
/* Two episodes of one bvid: 上一集 / 下一集 go by ep_id, not bvid. */
assert.deepEqual(plain(EpisodeNav.adjacent({ epId: 1, bvid: "BV1", season }, 1, 1)), { kind: "season", cid: 2, index: 1 });
assert.equal(EpisodeNav.adjacent({ epId: 2, bvid: "BV1", season }, 2, 1), null);
assert.deepEqual(plain(EpisodeNav.ranges(101, 50)), [{ start: 0, end: 50 }, { start: 50, end: 100 }, { start: 100, end: 101 }]);

assert.deepEqual(plain(PGC.redirect("https://www.bilibili.com/bangumi/play/ep32374?x=1")), { kind: "ep", id: 32374 });
assert.deepEqual(plain(PGC.redirect("https://www.bilibili.com/bangumi/play/ss28198")), { kind: "ss", id: 28198 });
assert.equal(PGC.redirect("https://example.com/video/BV1"), null);
assert.equal(PGC.redirect(""), null);

/* Signed out, a 会员 episode answers the PGC playurl code 0 with is_preview=1
 * and three minutes of an 818-second episode: refused, never played. */
response({ is_preview: 1, type: "MP4", durls: [{ durl: [] }] }, true);
API.playurlDash("BV1", 1, 127, assert.fail, (why) => assert.equal(why, "会员专享"), 2);
assert.match(requested, /\/pgc\/player\/web\/playurl\?ep_id=2&cid=1/);
/* An ordinary upload's fnval at this qn (DASH + AV1 + 4K), and the bit that
 * lists 「SDR增强」 (#26). Only for an episode, and only when 4K is asked for:
 * the uploads' endpoint answers that bit -400, which is every video. */
const SDR_PLUS = 131072;
assert.match(requested, new RegExp("[?&]fnval=" + (2192 + SDR_PLUS) + "&"));
API.playurlDash("BV1", 1, 122, () => {}, () => {}, 2);
assert.match(requested, new RegExp("[?&]qn=122&fnval=" + (2192 + SDR_PLUS) + "&"), "picked in the panel");
API.playurlDash("BV1", 1, 112, () => {}, () => {}, 2);
assert.match(requested, /[?&]fnval=2064&/, "a cap under 4K asks for neither look of it");
API.playurlDash("BV1", 1, 120, () => {}, () => {});
assert.match(requested, /\/x\/player\/playurl\?.*[?&]fnval=2192&/, "an upload must never carry the bit");
ctx.Auth = { isLoggedIn: () => true, accessKey: () => "fixture-key", signTv: () => "access_key=fixture-key",
  cookieHeader: () => "", jarIsOurs: () => false };
API.playurlDash("BV1", 1, 127, assert.fail, (why) => assert.equal(why, "会员专享"), 2);
assert.match(requested, /[?&]access_key=fixture-key/);
delete ctx.Auth;
response({ is_preview: 0, accept_quality: [80], dash: { video: [], audio: [] } }, true);
API.playurlDash("BV1", 1, 127, (dash) => assert.equal(dash.acceptQuality[0], 80), assert.fail, 1);
/* An episode's manifest has no strong token to trade up to, and says so: the
 * player walked its 403s straight to 「交给 app 端点强令牌」, app.js does not
 * mint one for an episode, and it went out with every lower tier untried
 * (11-21, 11-25). An upload's manifest is not marked. */
let marked;
API.playurlDash("BV1", 1, 127, (dash) => { marked = dash.noStrong; }, assert.fail, 1);
assert.equal(marked, true);
/* Without an ep_id it is the ordinary endpoint, as before. */
API.playurlDash("BV1", 1, 80, (dash) => { marked = dash.noStrong; }, () => {});
assert.match(requested, /\/x\/player\/playurl\?bvid=BV1&cid=1/);
assert.notEqual(marked, true);
/* With an access_key to sign with, an episode's manifest is not marked: its
 * 403s go to the 番剧 app endpoint (11-29). */
const signed = (p) => Object.keys(p).sort().map((k) => k + "=" + encodeURIComponent(p[k])).join("&") + "&sign=fixture";
ctx.Auth = { isLoggedIn: () => true, accessKey: () => "fixture-key", signTv: (p) => signed(Object.assign(p, { appkey: "tv" })),
  cookieHeader: () => "", jarIsOurs: () => false };
response({ is_preview: 0, accept_quality: [80], dash: { video: [], audio: [] } }, true);
API.playurlDash("BV1", 1, 127, (dash) => { marked = dash.noStrong; }, assert.fail, 1);
assert.notEqual(marked, true, "an episode with an access_key must be able to trade up");

/* The 番剧 app endpoint: answers at the top level (its `result` is the string
 * "suee"), snake_case only, segment_base and codecs included. Measured 11-29. */
const appRep = (id, path, sb) => ({ id, codecid: 7, codecs: "avc1.64001F", bandwidth: id * 1000, width: 852, height: 480,
  frame_rate: "24.000", mime_type: "video/mp4", base_url: "https://upos-hz-mirrorakam.akamaized.net" + path + "?platform=android&deadline=1795900000",
  backup_url: ["https://upos-sz-mirrorcos.bilivideo.com" + path + "?platform=android"], segment_base: sb });
body = JSON.stringify({ code: 0, message: "Success", result: "suee", is_preview: 0, timelength: 304469, accept_quality: [80, 64, 32],
  dash: { duration: 305, video: [appRep(32, "/v/32.m4s", { initialization: "0-927", index_range: "928-1691" }),
                                appRep(16, "/v/16.m4s", {})],
          audio: [Object.assign(appRep(30280, "/a/1.m4s", { initialization: "0-825", index_range: "826-1589" }), { mime_type: "audio/mp4", codecs: "mp4a.40.2" })] } });
let strong = null;
API.playurlPgcStrong(2, 1, 80, (d) => { strong = d; }, assert.fail);
assert.match(requested, /^https:\/\/api\.bilibili\.com\/pgc\/player\/api\/playurl\?/);
assert.match(requested, /[?&]ep_id=2&/); assert.match(requested, /[?&]platform=android&/);
assert.match(requested, /[?&]fnval=2064&/);
API.playurlPgcStrong(2, 1, 122, () => {}, assert.fail);
assert.match(requested, new RegExp("[?&]fnval=" + (2192 + SDR_PLUS) + "&"), "the strong token is asked for the same tiers");
/* The key inside the signed params, once — withSession() would append a second, unsigned one. */
assert.equal((requested.match(/access_key=/g) || []).length, 1);
assert.ok(strong, "the strong manifest came back");
assert.equal(strong.strong, true); assert.equal(strong.noStrong, true);
assert.deepEqual(plain(strong.video[0].segments), { init: "0-927", index: "928-1691" });
assert.equal(strong.video.length, 1, "a tier without an index is left out");
assert.equal(strong.video[0].mimeType, "video/mp4"); assert.equal(strong.video[0].frameRate, "24.000");
assert.equal(strong.video[0].urls.length, 2); assert.equal(strong.audio[0].codecs, "mp4a.40.2");
assert.equal(strong.deadline, 1795900000); assert.equal(strong.duration, 305);
assert.deepEqual(plain(strong.acceptQuality), [80, 64, 32]);
/* A 试看 is refused here as on the web endpoint. */
body = JSON.stringify({ code: 0, result: "suee", is_preview: 1, dash: { video: [], audio: [] } });
API.playurlPgcStrong(2, 1, 80, assert.fail, (why) => assert.equal(why, "会员专享"));
/* Region-locked: the code and its message, as getJson says it. */
body = JSON.stringify({ code: -10403, message: "抱歉您所在地区不可观看！" });
API.playurlPgcStrong(2, 1, 80, assert.fail, (why) => assert.match(why, /^code -10403 /));
delete ctx.Auth;
/* No account: nothing to sign with, refused before any request. */
requested = "";
API.playurlPgcStrong(2, 1, 80, assert.fail, (why) => assert.match(why, /access_key/));
assert.equal(requested, "");
/* …and the player declines both strong-token routes for a marked manifest. */
const playerSource = fs.readFileSync(new URL("../app/js/player.js", import.meta.url), "utf8");
const offer = /function offerStrongToken\(known403\) \{([\s\S]*?)\n    \}/.exec(playerSource);
assert.ok(offer && /lastDash\.dash\.noStrong\) \{ return false; \}/.test(offer[1]), "offerStrongToken must decline a noStrong manifest");
const swap = /function canSwapToken\(\) \{([\s\S]*?)\n    \}/.exec(playerSource);
assert.ok(swap && /!lastDash\.dash\.noStrong/.test(swap[1]), "canSwapToken must decline a noStrong manifest");

response({ season: [{ season_id: 42, title: "电影", rating: { score: 9 }, new_ep: { index_show: "全1话" } }] });
API.pgcRelated(1733, (items) => { assert.equal(items[0].seasonId, 42); }, assert.fail);
assert.match(requested, /\/pgc\/season\/web\/related\/recommend\?season_id=1733/);
console.log("  ✓ 番剧响应、试看拒播、跳转、正片顺序与推荐端点");

/* ---- app.js: the real functions, reached through a test hook ---- */
const appSource = fs.readFileSync(new URL("../app/js/app.js", import.meta.url), "utf8");
const anchor = "    window.onload = function () {";
assert.equal(appSource.split(anchor).length, 2, "app.js test hook location changed");
const hooked = appSource.replace(anchor, `
    window.pgcTest = {
        extras: paintPgcExtras,
        setReport: function (fn) { report = fn; },
        search: function (media) { state.searchMedia = media; state.results = []; paintResults([]); },
        playVideo: playVideo,
        startPgc: playPgc,
        setPlay: function (fn) { play = fn; },
        setPgc: function (fn) { playPgc = fn; },
        dash: playDetailDash,
        prefetch: prefetchCard,
        fold: foldList,
        next: nextUp,
        merge: mergeHistory,
        setPlaying: function (s) { playing = s; },
        setScreenEl: function (e) { screenEl = e; },
        setFailOut: function (fn) { failOut = fn; },
        setToast: function (fn) { toast = fn; },
        setTrouble: function (fn) { trouble = fn; },
        setAskLogin: function (fn) { askLogin = fn; }
    };
` + anchor);
/* #results as a fake node: its controls are parsed back out of the HTML the
 * painter writes, so what is selected is what was painted. */
let html = "", focused, dispatched, cachedNodes;
const results = {
  set innerHTML(v) { html = v; cachedNodes = null; }, get innerHTML() { return html; },
  querySelectorAll(sel) {
    if (sel !== ".pgc-watch, .pgc-range, .pgc-episode") return [];
    if (cachedNodes) return cachedNodes;
    cachedNodes = [...html.matchAll(/<div class="([^"]*pgc-(?:watch|range|episode)[^"]*)" ([^>]*)>/g)].map((m) => {
      const attrs = Object.fromEntries([...m[2].matchAll(/([\w-]+)="([^"]*)"/g)].map((a) => [a[1], a[2]]));
      return { className: m[1], getAttribute: (k) => attrs[k] ?? null };
    });
    return cachedNodes;
  },
  querySelector(sel) { return this.querySelectorAll(".pgc-watch, .pgc-range, .pgc-episode").find((n) =>
    sel === ".focusable" || (sel.includes("pgc-episode") && n.className.includes("pgc-episode"))); },
};
const nodes = { results, shell: { className: "" }, "loading-title": {}, "loading-status": {}, "player-loading": {},
  nextup: { className: "hidden" } };
const appCtx = vm.createContext({ window: {}, document: { getElementById: (id) => nodes[id], addEventListener() {}, body: {} },
  Date, Math, JSON, String, Number, Array, Object, RegExp, parseInt, parseFloat, isFinite, setTimeout, clearTimeout,
  HoldSpeed: { create: () => ({ key: () => false, begin() {}, cancel() {}, interrupt() {} }) }, /* hold-speed-verify drives the real one */ 
  Nav: { onKey() {}, onBack() {}, current: () => null, focus: (n) => { focused = n; } },
  Player: { on() {} }, Settings: { get: () => 3 }, PGC, EpisodeNav,
  API: { view: (bvid, ok) => ok({ redirect: "https://www.bilibili.com/bangumi/play/ep32374" }, "fixture") },
  Auth: { isLoggedIn: () => true }, Diag: { record() {}, priv: (v) => v, plain: (v) => v, incident() {} }, REPORT_TO: "" });
vm.runInContext(hooked, appCtx);
const T = appCtx.window.pgcTest;
T.setScreenEl({ querySelector: () => null });
T.setPgc((ep, ss, card) => { dispatched = [ep, ss]; });

/* Pinned shows: up to 50 episodes flat, past that ranges of 50. */
const many = { seasonId: 9, title: "测试", pic: "", score: 9, indexShow: "全51话", badges: [], desc: "",
  episodes: Array.from({ length: 51 }, (_, i) => ({ epId: i + 1, title: String(i + 1), badge: i === 50 ? "会员" : "" })) };
T.search([{ ...many, episodes: many.episodes.slice(0, 50) }]);
assert.doesNotMatch(html, /pgc-range/);
assert.equal((html.match(/class="opt focusable pgc-episode"/g) || []).length, 50);
T.search([many]);
assert.match(html, /1–50/); assert.match(html, /51–51/);
assert.equal((html.match(/class="opt focusable pgc-episode"/g) || []).length, 50);
let controls = results.querySelectorAll(".pgc-watch, .pgc-range, .pgc-episode");
controls.find((n) => n.getAttribute("data-range") === "1").onselect();
assert.match(html, /51 · 会员/); assert.equal(focused.getAttribute("data-episode"), "50");
controls = results.querySelectorAll(".pgc-watch, .pgc-range, .pgc-episode");
appCtx.Resume = { recent: () => [] };
controls.find((n) => n.getAttribute("data-episode") === "50").onselect();
assert.deepEqual(dispatched, [51, 9], "a pinned episode starts that ep_id");
controls.find((n) => n.className.includes("pgc-watch")).onselect();
assert.deepEqual(dispatched, [0, 9], "立即观看 starts the season");

/* Which cards go to PGC. */
T.playVideo({ bvid: "BV1", title: "test" }, true);
assert.deepEqual(dispatched, [32374, 0], "no cid: view's ep redirect");
appCtx.API.view = (bvid, ok) => ok({ redirect: "https://www.bilibili.com/bangumi/play/ss28198" });
T.playVideo({ bvid: "BV1", title: "test" }, true);
assert.deepEqual(dispatched, [0, 28198], "no cid: view's ss redirect");
T.playVideo({ bvid: "BV1", cid: 101, epId: 7, seasonId: 9, progressMs: 65000 }, true);
assert.deepEqual(dispatched, [7, 9], "a 继续观看 card that remembers its ep_id");
/* A card with a cid and no ep_id plays as the upload, without asking view():
 * a 番剧 episode among 推荐 plays the same (ordinary playurl: full DASH for a
 * free episode, -404 for a 会员 one, measured 11-16). */
dispatched = null;
let viewAsked = false, ordinary = null;
appCtx.API.view = () => { viewAsked = true; };
T.setPlay((detail, cid) => { ordinary = { detail, cid }; });
appCtx.Resume = { recent: () => [], positionMs: () => 0, lastPart: () => null };
T.playVideo({ bvid: "BV9", cid: 909, title: "card" }, true);
assert.equal(dispatched, null); assert.equal(viewAsked, false);
assert.equal(ordinary.detail.bvid, "BV9"); assert.equal(ordinary.cid, 909);
/* No UGC prefetch for an episode: its playurl is the PGC one. */
T.prefetch({ epId: 2, bvid: "BV1", cid: 1 }, true);
T.prefetch({ seasonId: 9, bvid: "BV1", cid: 1 }, true);

/* Which episode a season opens on. */
appCtx.API = API;
let started;
T.setPlay((detail, cid) => { started = { detail, cid }; });
const twoEpisodes = () => response({ season_id: 9, title: "番剧", episodes: [
  { id: 1, bvid: "BV1", cid: 101 }, { id: 2, bvid: "BV2", cid: 102 }
], section: [], payment: { tip: "会员专享" } }, true);
appCtx.Resume = { recent: () => [{ bvid: "BV2" }], positionMs: (bvid) => bvid === "BV2" ? 30000 : 0 };
twoEpisodes(); T.startPgc(0, 9, {});
assert.equal(started.detail.epId, 2, "立即观看: the episode watched here last"); assert.equal(started.cid, 102);
twoEpisodes(); T.startPgc(1, 9, {});
assert.equal(started.detail.epId, 1); assert.equal(started.detail.seasonId, 9);
appCtx.Resume = { recent: () => [], positionMs: () => 0 };
twoEpisodes(); T.startPgc(0, 9, { bvid: "BV2", cid: 102 });
assert.equal(started.detail.epId, 2, "an ss… redirect keeps the card's own episode, not the first");
twoEpisodes(); T.startPgc(0, 9, {});
assert.equal(started.detail.epId, 1, "nothing watched: the first episode");
/* 一集正片都没有（2026-12-20，jjbrfcwf：ss264806 是还没上映的电影，episodes 空、
 * 「预告花絮」3 个）：开第一个有 bvid 和 cid 的预告，不是「番剧集数信息不完整」加出事。 */
const troubles = [], toasts = [], lines = [];
T.setTrouble((t) => troubles.push(t));
T.setToast((t) => toasts.push(t));
T.setReport((k, l) => lines.push(k + ": " + l));
started = null;
response({ season_id: 264806, title: "影", episodes: [], section: [
  { title: "预告花絮", episodes: [{ id: 4880234, bvid: "", cid: 0 }, { id: 4880235, bvid: "BV1ys", cid: 40157317184 },
                                  { id: 5497629, bvid: "BV18k", cid: 40984773201 }] }] }, true);
T.startPgc(0, 264806, {});
assert.equal(started && started.detail.epId, 4880235, "the first section item with a bvid and cid");
assert.equal(started.cid, 40157317184);
assert.deepEqual(troubles, []);
assert.ok(lines.some((l) => /^player: ss264806 没有正片，先放花絮里第一个有稿件的（第 1 段第 2 个，ep_id=4880235）$/.test(l)), lines.join(" | "));
/* 哪儿都没有能放的：说一句，不上传。 */
started = null;
response({ season_id: 264807, title: "影", episodes: [], section: [{ title: "预告花絮", episodes: [{ id: 1, bvid: "", cid: 0 }] }] }, true);
T.startPgc(0, 264807, {});
assert.equal(started, null);
assert.deepEqual(troubles, []);
assert.deepEqual(toasts, ["B 站上这部还没有能放的"]);
assert.ok(lines.some((l) => /不算出事（ss264807 没有正片，花絮等 1 个也都没有稿件）/.test(l)));
/* 正片在、却缺 bvid 的照旧算出事：B 站改了字段名就是这个样子。 */
response({ season_id: 9, title: "番剧", episodes: [{ id: 1, bvid: "", cid: 0 }], section: [] }, true);
T.startPgc(0, 9, {});
assert.deepEqual(troubles, ["番剧集数信息不完整（ss9，1 集）"]);
T.setTrouble(() => {}); T.setToast(() => {}); T.setReport(() => {});

/* A 试看 is refused on every playurl request of the playback (they all go
 * through playDetailDash), and the screen says why. */
let refused = 0, message = "";
T.setFailOut(() => { refused++; });
T.setToast((text) => { message = text; });
const session = { detail: { bvid: "BV1", epId: 2, paymentTip: "大会员专享观看特权哦~" } };
T.setPlaying(session);
response({ is_preview: 1, durls: [{ durl: [] }] }, true);
T.dash(session.detail, 1, 127, () => assert.fail("preview"), () => assert.fail("preview"));
assert.match(requested, /\/pgc\/player\/web\/playurl\?ep_id=2/);
assert.equal(refused, 1); assert.equal(message, "大会员专享观看特权哦~");
appCtx.Auth.isLoggedIn = () => false;
T.setAskLogin((text) => { message = text; });
response({ is_preview: 1 }, true);
T.dash(session.detail, 1, 127, () => assert.fail("preview"), () => assert.fail("preview"));
assert.match(message, /大会员专享.*我的.*扫码登录/);
assert.equal(refused, 2);
appCtx.Auth.isLoggedIn = () => true;
body = JSON.stringify({ code: -10403, message: "抱歉您所在地区不可观看！" });
T.dash(session.detail, 1, 127, () => assert.fail("region"), () => assert.fail("region"));
assert.equal(message, "B 站说：抱歉您所在地区不可观看！");
assert.equal(refused, 3);
/* An ordinary upload's failure is still the caller's to handle. */
let passed = "";
T.setPlaying({ detail: { bvid: "BV1" } });
body = JSON.stringify({ code: -404, message: "啥都木有" });
T.dash({ bvid: "BV1" }, 1, 80, () => assert.fail("ugc"), (why) => { passed = why; });
assert.match(passed, /-404/); assert.equal(refused, 3);

/* The panel's 正片, and 下一集 by it. */
const panelSeason = { seasonId: 9, title: "番剧", episodes: Array.from({ length: 51 }, (_, i) =>
  ({ epId: i + 1, bvid: "BV" + (i + 1), cid: i + 1, title: String(i + 1), badge: i === 1 ? "会员" : "" })), sections: [], seasons: [] };
T.setPlaying({ detail: { epId: 1, bvid: "BV1", cid: 1, season: panelSeason, pages: [{ cid: 1 }] }, cid: 1 });
const fold = T.fold("season");
assert.equal(fold.count, 51); assert.equal(fold.name, "正片"); assert.match(fold.label(1), /会员/);
let next;
T.next((n) => { next = n; });
assert.equal(next.detail.epId, 2); assert.equal(next.cid, 2);
assert.match(next.title, /^正片第 2 集/);
console.log("  ✓ 搜索置顶与折段、哪些卡片走番剧、开哪一集（没有正片的先放花絮里第一个能放的）、试看拒播、面板正片");
/* 花絮 and the other sections a page at a time (k3rpfhtm, 12-13: season 28747
 * has 123 + 112 + 2 + 21 + 873 playable extras, all written into the panel on
 * every open — ~1.1 s per open on a Tizen 5.5). */
{
  const parse = (h) => [...h.matchAll(/<div class="(opt[^"]*)" ([^>]*)>([^<]*)<\/div>/g)].map((m) => {
    const attrs = Object.fromEntries([...m[2].matchAll(/([\w-]+)="([^"]*)"/g)].map((a) => [a[1], a[2]]));
    return { className: m[1], text: m[3], attrs };
  });
  const rows = [];
  function fakeRow(h) {
    const row = { _h: h, set innerHTML(v) { this._h = v; this._n = null; }, get innerHTML() { return this._h; },
      querySelectorAll(sel) {
        if (!this._n) { this._n = parse(this._h).map((n) => Object.assign({ getAttribute: (k) => n.attrs[k] ?? null, parentNode: row }, n)); }
        return sel === "[data-episode]" ? this._n.filter((n) => n.attrs["data-episode"] !== undefined) : this._n;
      } };
    return row;
  }
  const group = { className: "", _h: "", set innerHTML(v) { this._h = v; rows.length = 0;
      for (const part of v.split('<div class="opt-row hscroll">').slice(1)) {
        rows.push(fakeRow(part.split('<div class="opt-label">')[0].replace(/<\/div>$/, "")));
      } },
    get innerHTML() { return this._h; },
    querySelectorAll() { return rows.flatMap((r) => r.querySelectorAll(".opt")); } };
  nodes["opt-pgc-extra"] = group;
  const lines = [];
  T.setReport((k, l) => lines.push(l));
  const sec = (title, n, playable = true) => ({ title, episodes: Array.from({ length: n }, (_, i) =>
    (playable ? { bvid: "BVx" + i, cid: 1000 + i, title: title + i } : { title: title + i })) });
  const season = { seasonId: 28747, title: "修仙", episodes: [], seasons: [{ seasonId: 28747, title: "修仙" }],
    sections: [sec("特别花絮", 123), sec("预告", 112), sec("UP论道", 30, false), sec("虚天战纪", 2), sec("2020版", 21), sec("修仙之旅", 873)] };
  T.setPlaying({ detail: { epId: 1, bvid: "BV1", cid: 1, season }, cid: 1 });
  T.extras();
  const all = parse(group.innerHTML);
  const eps = all.filter((n) => n.attrs["data-episode"] !== undefined);
  assert.equal(eps.length, 20 + 20 + 2 + 20 + 20, "one page of each section, not 1,131 chips");
  assert.equal(all.length - eps.length, 4, "a 下一页 chip on the four long sections");
  assert.ok(lines.some((l) => /番剧花絮里 30 条没有稿件/.test(l)));
  const longRow = rows[4];   /* 修仙之旅 */
  const more = longRow.querySelectorAll(".opt").find((n) => n.attrs["data-page"] === "1");
  assert.equal(more.text, "21~40（共 873）→");
  more.onselect();
  const page2 = parse(longRow.innerHTML);
  assert.equal(page2[0].text, "← 1~20");
  assert.equal(page2.filter((n) => n.attrs["data-episode"] !== undefined)[0].attrs["data-episode"], "20");
  assert.equal(focused.attrs["data-episode"], "20", "the ring on the first of the new page");
  /* Repainted (the panel opened again): the section stays on its page. */
  T.extras();
  assert.match(group.innerHTML, /data-section="5" data-episode="20"/);
  assert.doesNotMatch(group.innerHTML, /data-section="5" data-episode="0"/);
  console.log("  ✓ 番剧花絮按 20 个一页：1131 个只画 82 个，翻页原地换、焦点落在新一页，重开面板记着页");
}


/* 继续观看: progress stays keyed bvid:cid, the card carries the ep_id. The
 * account's copy of the same part has none; merged, the card keeps it (and
 * so reopens through PGC), whichever side is newer. */
appCtx.Resume = { clearedAt: () => 0, fraction: () => 0 };
const local = [{ bvid: "BV1", cid: 2, epId: 12, seasonId: 9, at: 100, progressMs: 60000 }];
let merged = T.merge(local, [{ bvid: "BV1", cid: 2, aid: 5, progressMs: 95000, at: 200 }]);
assert.equal(merged.length, 1);
assert.equal(merged[0].epId, 12); assert.equal(merged[0].seasonId, 9);
assert.equal(merged[0].progressMs, 95000); assert.equal(merged[0].aid, 5);
/* Another part of the same bvid: the newer side decides, and an ep_id does
 * not cross onto a part it does not name. */
merged = T.merge(local, [{ bvid: "BV1", cid: 3, progressMs: 5000, at: 200 }]);
assert.equal(merged.length, 1); assert.equal(merged[0].cid, 3); assert.equal(merged[0].epId, undefined);
console.log("  ✓ 继续观看保留番剧的 ep_id");
