/* 番剧 国创 电影 电视剧 纪录片 on the top bar (2027-01-02, #26): whole works as
 * posters. Runs the real pgc.js, api.js and app.js in a sandbox against the
 * shapes bilibili answered with that day:
 *   - an index row and a hot-list row come out as the same card, its poster
 *     cut to the size it is drawn at, and nobody's key is sent for a list;
 *   - the page is the index, which lists only what this address may watch, in
 *     its default order, 30 at a time to its end and no work twice;
 *   - the index refused is the hot list, not an error page; no network is not
 *     asked twice, and an empty index says so;
 *   - 确认 on a poster opens the season the way 「立即观看」 does, holding it opens
 *     no menu, and a work that is gone or region-locked is said, not uploaded;
 *   - 番剧 is on the bar by default, the other four wait in 设置, and a bar
 *     somebody has arranged stays as it is.
 * What it cannot see — six to a row, the poster focus comes back to — is in
 * the selftest: zsh tools/deploy.sh --pgc.
 *
 *   node tools/works-verify.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const read = (name) => fs.readFileSync(new URL("../app/js/" + name, import.meta.url), "utf8");
const plain = (v) => JSON.parse(JSON.stringify(v));
const app = read("app.js"), anchor = "    window.onload = function () {";
assert.equal(app.split(anchor).length, 2, "app.js test hook location changed");
const hooked = app.replace(anchor, `
    window.T = {
        page: function (kind, n, ok, no) { fetchPage(kind, n, ok, no); },
        put: function (kind, c) { feedCache[kind] = c; }, cache: function (kind) { return feedCache[kind]; },
        more: maybeLoadMore, empty: emptyTextFor, html: cardHtml, bind: bindCardAction, open: function (v) { playVideo(v); },
        screen: function (k) { state.screen = k; }, tabs: chosenTabs, spare: spareTabs, name: function (k) { return TAB_NAMES[k]; },
        stub: function (o) { play = o.play; toast = o.toast; trouble = o.trouble; report = o.report; askLogin = o.askLogin; },
        screenEl: function (e) { screenEl = e; }
    };
` + anchor);

const asked = [], lines = [], toasts = [], troubles = [], played = [];
let answer = () => ({ code: -404 }), saved = null, loggedIn = false, status = 200;
class FakeXHR {
  open(method, url) { this.url = url; }
  setRequestHeader() {}
  send() { asked.push(this.url); this.readyState = 4; this.status = status; this.responseText = JSON.stringify(answer(new URL(this.url))); this.onreadystatechange(); }
}
const node = () => ({ className: "", textContent: "", innerHTML: "", style: {} });
const nodes = new Proxy({}, { get: (t, id) => (t[id] = id === "feed-grid" ? null : t[id] || node()) });
const ctx = vm.createContext({ console, XMLHttpRequest: FakeXHR, encodeURIComponent, decodeURIComponent, setTimeout, clearTimeout, setInterval() {},
  window: {}, document: { getElementById: (id) => nodes[id], addEventListener() {}, body: {}, querySelector: () => null },
  HoldSpeed: { create: () => ({ key: () => false, begin() {}, cancel() {}, interrupt() {} }) },
  Nav: { onKey() {}, onBack() {}, KEY: {}, current: () => null, focus() {} }, Player: { on() {} }, REPORT_TO: "",
  Settings: { get: (k, d) => k === "tabs" ? saved : d, set() {} },
  Resume: { recent: () => [], positionMs: () => 0, fraction: () => 0, lastPart: () => null },
  Auth: { isLoggedIn: () => loggedIn, accessKey: () => loggedIn ? "fixture-key" : "", cookieHeader: () => "", jarIsOurs: () => false,
          signTv: () => "access_key=fixture-key" },
  Diag: { record() {}, priv: (v) => v, plain: (v) => v, incident: (t) => troubles.push(t) } });
for (const name of ["pgc.js", "api.js", "episode-nav.js"]) { vm.runInContext(read(name), ctx, { filename: name }); }
vm.runInContext(hooked, ctx, { filename: "app.js" });
const { T } = ctx.window;
T.screenEl({ querySelector: () => null, scrollTop: 0 });
T.stub({ play: (d, cid) => played.push([d.epId, cid]), toast: (t) => toasts.push(t), trouble: (t) => troubles.push(t),
         report: (k, l) => lines.push(k + ": " + l), askLogin: (t) => toasts.push(t) });

/* ---- the two rows, as answered 2027-01-02 ---- */
const hotRow = (id) => ({ season_id: id, title: "热播 " + id, cover: "http://i0.hdslb.com/bfs/bangumi/image/h" + id + ".png", rating: "9.6分",
  badge: "大会员", badge_info: { bg_color: "#FB7299", text: "大会员" }, new_ep: { index_show: "更新至第7话" } });
const indexRow = (id) => ({ season_id: id, title: "作品 " + id, cover: "http://i0.hdslb.com/bfs/bangumi/image/i" + id + ".jpg", score: "9.0",
  badge: "", badge_info: { bg_color: "#00C0FF", text: "" }, index_show: "全12话", order: "554.3万追番" });
const range = (from, n, row) => Array.from({ length: n }, (_, i) => row(from + i));
const PAGES = { 1: range(1, 30, indexRow), 2: range(30, 31, indexRow), 3: range(61, 4, indexRow) };   /* 30 moved down a page between the two requests */
const site = (hot) => (url) => {
  if (url.pathname === "/pgc/season/rank/web/list") { return hot; }
  if (url.pathname === "/pgc/season/index/result") {
    const p = Number(url.searchParams.get("page"));
    return { code: 0, data: { list: PAGES[p] || [], has_next: p < 3 ? 1 : 0 } };
  }
  return { code: -404, message: "啥都木有" };
};
const page = (kind, n) => new Promise((ok) => T.page(kind, n, (items, extra) => ok({ items: plain(items), extra }), (why) => ok({ why })));
/* A tab walked to its end the way the focus does it. */
function walk(kind) {
  let first; T.page(kind, 1, (items, extra) => { first = { items, extra }; }, assert.fail);
  T.put(kind, { items: first.items, page: 1, cursor: "", exhausted: first.extra.more === false });
  T.screen(kind);
  const c = T.cache(kind), sizes = [c.items.length];
  for (let n = 0; n < 20 && !c.exhausted; n++) {
    const before = c.items.length;
    T.more({ className: "card focusable work", getAttribute: () => String(before - 13) });
    assert.equal(c.items.length, before, "not before the last two rows");
    T.more({ className: "card focusable work", getAttribute: () => String(before - 12) });
    sizes.push(c.items.length - before);
  }
  return { ids: c.items.map((v) => v.seasonId), sizes, ended: c.exhausted };
}

const HOT = { code: 0, data: { list: range(5001, 65, hotRow) } };
answer = site(HOT);
loggedIn = true;
const ext = /\.(\w+)$/.exec((await page("bangumi", 1)).items[0].pic)[1];
assert.deepEqual(plain(ctx.PGC.work(hotRow(1))), { work: true, seasonId: 1, title: "热播 1", score: "9.6", note: "更新至第7话", badge: "大会员",
  badgeColor: "#FB7299", pic: "http://i0.hdslb.com/bfs/bangumi/image/h1.png" });
const first = await page("bangumi", 1);
assert.deepEqual([first.items[0].score, first.items[0].note, first.items[0].badge], ["9.0", "全12话", ""]);
assert.equal(first.items[0].pic, "https://i0.hdslb.com/bfs/bangumi/image/i1.jpg@248w_331h_1c." + ext);
assert.equal(ctx.PGC.work({ season_id: 1, badge_info: { bg_color: 'red" onerror="x' } }).badgeColor, "", "only a colour goes into the style");
assert.equal(ctx.PGC.work({ season_id: 1, rating: "" }).score, "", "no score is no score, not 0");
console.log("  ✓ 作品库和热播榜的两种条目成同一种卡片，海报按画出来的尺寸取");

const TYPES = { bangumi: 1, guochuang: 4, movie: 2, tv: 5, documentary: 3 };
for (const kind of Object.keys(TYPES)) {
  asked.length = 0;
  const w = walk(kind);
  assert.deepEqual(w.sizes, [30, 30, 4], kind);
  assert.equal(new Set(w.ids).size, 64, kind + ": no work twice"); assert.equal(w.ended, true);
  const q = asked.map((u) => new URL(u));
  assert.ok(q.every((u) => u.pathname === "/pgc/season/index/result"), kind + ": the hot list is not cut to this region and is not asked");
  assert.deepEqual(q.map((u) => u.searchParams.get("page")), ["1", "2", "3"]);
  assert.ok(q.every((u) => u.searchParams.get("season_type") === String(TYPES[kind]) && u.searchParams.get("order") === "8"));
  assert.ok(asked.every((u) => !u.includes("access_key")), kind + ": a public list needs nobody's key");
}
console.log("  ✓ 五个页签：作品库三十部一页，快到底才要下一页，不重复，到头就停");

const noIndex = (reply) => (url) => url.pathname === "/pgc/season/index/result" ? reply : site(HOT)(url);
answer = noIndex({ code: -352, message: "-352" });
assert.deepEqual(walk("guochuang").sizes, [65]);
assert.ok(lines.some((l) => /^feed: guochuang 作品库没答上（code -352 -352），改用热播榜：65 部$/.test(l)), lines.join(" | "));
assert.match((await page("guochuang", 2)).why, /^code -352/, "only the first page is worth another list");
answer = () => ({ code: -352, message: "-352" });
assert.match((await page("tv", 1)).why, /^code -352/, "both refused: said, as any tab");
status = 0; asked.length = 0;
assert.equal((await page("tv", 1)).why, "HTTP 0"); assert.equal(asked.length, 1, "no network: loadFeed's own waiting, one request at a time");
status = 200;
answer = () => ({ code: 0, data: { list: [], has_next: 0 } });
const none = await page("movie", 1);
assert.deepEqual([none.items.length, none.extra.more], [0, false]);
assert.match(T.empty("movie"), /地区没有能看的电影/);
console.log("  ✓ 作品库被拒改用热播榜，断网不多问，空的说清楚");

/* ---- one poster ---- */
const card = ctx.PGC.work(hotRow(1));
T.screen("bangumi");
const html = T.html(card, 7);
assert.match(html, /^<div class="card focusable work" data-i="7">/);
assert.match(html, /热播 1</); assert.match(html, /更新至第7话/); assert.match(html, />9\.6</); assert.match(html, />大会员</);
assert.doesNotMatch(html, /undefined|card-views|card-author|class="dur"/);
const held = {};
T.bind(held, card); assert.equal(held.onlongselect, undefined, "like / coin / favourite are not for a whole work");
T.bind(held, { bvid: "BV1" }); assert.equal(typeof held.onlongselect, "function");

const season = { code: 0, result: { season_id: 1, title: "番剧", section: [], payment: {}, episodes: [{ id: 11, bvid: "BV1", cid: 101 }, { id: 12, bvid: "BV2", cid: 102 }] } };
answer = () => season;
T.open(card);
ctx.Resume.recent = () => [{ bvid: "BV2", epId: 12 }];
T.open(card);
assert.deepEqual(played, [[11, 101], [12, 102]], "the first episode, and the one watched here last");

const quiet = (message) => { toasts.length = troubles.length = lines.length = 0; answer = () => message; T.open(card); };
quiet({ code: -404, message: "啥都木有" });
assert.deepEqual(troubles, []); assert.match(toasts[0], /下架|地区/); assert.ok(lines.some((l) => /不算出事（ss1 /.test(l)));
quiet({ code: -10403, message: "抱歉您所在地区不可观看！" });
assert.deepEqual(troubles, []); assert.match(toasts[0], /所在地区不可观看/);
quiet({ code: -500, message: "服务器错误" });
assert.equal(troubles.length, 1, "anything else is still a fault");
console.log("  ✓ 确认接着放上次那集，按住没有菜单，下架和地区限制只说不上传");

/* ---- the bar ---- */
assert.deepEqual(plain(T.tabs()), ["live", "dynamic", "mine", "toview", "popular", "ranking", "bangumi", "food", "dance"]);
assert.deepEqual(plain(T.spare()).slice(0, 5), ["guochuang", "movie", "tv", "documentary", "douga"]);
assert.deepEqual(Object.keys(TYPES).map((k) => T.name(k)), ["番剧", "国创", "电影", "电视剧", "纪录片"]);
saved = ["live", "food"];
assert.deepEqual(plain(T.tabs()), ["live", "food"], "a bar somebody arranged is theirs");
assert.equal(T.spare().indexOf("bangumi") >= 0, true);
console.log("  ✓ 番剧默认在顶栏，另外四个在设置里，自己排过的顶栏不变");
