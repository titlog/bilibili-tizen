/* Self-update, checked off the device. Gates every package (tools/check.sh).
 *
 * Three parts, because the three fail differently:
 *   1. what boot.js declares — a malformed public key or a version out of step
 *      with config.xml fails silently on the sofa (no update ever verifies, or
 *      an old bundle outranks a newer package);
 *   2. update.js's own verification functions, run here under node's WebCrypto
 *      exactly as the television runs them, against a throwaway key: a good
 *      update passes, and every way of tampering is refused with its own reason;
 *   3. boot.js's launch decision, against a fake page: which code runs, and that
 *      a bundle which never reached the home screen is dropped next launch;
 *   4. when the next check runs — a failed one retries in minutes, not hours —
 *      both the arithmetic and update.js's own timers, on a fake clock.
 *
 *   node tools/update-verify.mjs */
import crypto from "crypto";
import fs from "fs";
import path from "path";
import vm from "vm";
import { ROOT, BOOT, buildBundle, configVersion, describePublic, readBoot, sign, KEY_FILE, loadPrivateKey } from "./update-lib.mjs";

let failed = 0;
const ok = (cond, what) => { if (cond) { console.log("  ✓ " + what); } else { failed++; console.log("  ✗ " + what); } };

const bootSrc = fs.readFileSync(BOOT, "utf8");
const updateSrc = fs.readFileSync(path.join(ROOT, "app/js/update.js"), "utf8");
const boot = readBoot(bootSrc);

/* ---------------- 1. declarations ---------------- */
console.log("boot.js 的声明");
const xmlVersion = configVersion(fs.readFileSync(path.join(ROOT, "app/config.xml"), "utf8"));
ok(boot.packagedFallback === xmlVersion, `PACKAGED_FALLBACK（${boot.packagedFallback}）= config.xml 的版本（${xmlVersion}）—— 改了 config.xml 的版本，boot.js 也要改`);
let pubOk = false;
try {
  const k = crypto.createPublicKey({ key: Buffer.from(boot.pubkey, "base64"), format: "der", type: "spki" });
  pubOk = k.asymmetricKeyType === "ec" && k.asymmetricKeyDetails.namedCurve === "prime256v1";
} catch (e) { pubOk = false; }
ok(pubOk, "PUBKEY 是 P-256 的 SPKI" + (pubOk ? "（指纹 " + describePublic(Buffer.from(boot.pubkey, "base64")).fp + "）" : ""));
ok(boot.scripts.every((f) => fs.existsSync(path.join(ROOT, "app/js", f))), "SCRIPTS 里的文件都在");
ok(!boot.scripts.includes("config.js") && !boot.scripts.includes("boot.js"), "SCRIPTS 不含 config.js、boot.js（这两个永远不随更新下发）");
if (fs.existsSync(KEY_FILE)) {
  let same = false;
  try { same = describePublic(crypto.createPublicKey(loadPrivateKey()).export({ type: "spki", format: "der" })).b64 === boot.pubkey; } catch (e) { same = false; }
  ok(same, "本机的私钥和 boot.js 的公钥是一对");
}

/* ---------------- 2. update.js verification ---------------- */
function storage(init) {
  const m = new Map(Object.entries(init || {}));
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
    _map: m,
  };
}

function loadUpdate(extra) {
  const ctx = Object.assign({ console, TextEncoder, TextDecoder, atob, btoa, Uint8Array, Promise, JSON, Math, Date, String, parseInt,
                localStorage: storage(), Settings: { get: (k, d) => d, set() {} } }, extra || {});
  ctx.window = ctx;
  ctx.crypto = crypto.webcrypto;
  vm.createContext(ctx);
  vm.runInContext(bootSrc + "\n" + updateSrc + "\nthis.Boot = Boot; this.Update = Update;", ctx);
  return ctx;
}

console.log("update.js 验证（一把临时钥匙）");
const U = loadUpdate();
const sub = crypto.webcrypto.subtle;
const test = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const other = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const testPub = test.publicKey.export({ type: "spki", format: "der" }).toString("base64");

const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const bundle = buildBundle({ version: "9.0.0", indexHtml: read("app/index.html"), bootSrc, readFile: read });
const bundleBytes = Buffer.from(JSON.stringify(bundle), "utf8");
const payload = JSON.stringify({ version: "9.0.0", shell: 1, sha256: crypto.createHash("sha256").update(bundleBytes).digest("hex"),
  size: bundleBytes.length, date: "2026-10-18T00:00:00Z", urls: ["https://example.invalid/bundle-9.0.0.json"] });
const manifestBytes = (pl, sig) => new Uint8Array(Buffer.from(JSON.stringify({ manifest: pl, sig }), "utf8"));
const T = U.Update._test;

const good = await T.readManifest(sub, testPub, manifestBytes(payload, sign(test.privateKey, payload)));
ok(good.manifest && good.manifest.version === "9.0.0", "签名对的 manifest 读得出来");
const gb = await T.readBundle(sub, good.manifest, new Uint8Array(bundleBytes));
ok(gb.bundle && gb.bundle.scripts.length === boot.scripts.length && typeof gb.bundle.files.body === "string",
   `bundle 对得上 sha256（${Math.round(bundleBytes.length / 1024)}KB，${gb.bundle ? gb.bundle.scripts.length : 0} 个脚本）`);

const tamperedBundle = Buffer.from(bundleBytes);
tamperedBundle[200] = tamperedBundle[200] === 0x41 ? 0x42 : 0x41;
const tb = await T.readBundle(sub, good.manifest, new Uint8Array(tamperedBundle));
ok(tb.why === "bundle sha256 不对", "改一个字节的 bundle → " + tb.why);
const sb = await T.readBundle(sub, good.manifest, new Uint8Array(bundleBytes.subarray(0, bundleBytes.length - 1)));
ok(/大小不对/.test(sb.why || ""), "短一个字节的 bundle → " + sb.why);

const forged = payload.replace('"9.0.0"', '"9.9.9"');
const tm = await T.readManifest(sub, testPub, manifestBytes(forged, sign(test.privateKey, payload)));
ok(tm.why === "manifest 签名不对", "签名后改过版本号的 manifest → " + tm.why);
const wk = await T.readManifest(sub, testPub, manifestBytes(payload, sign(other.privateKey, payload)));
ok(wk.why === "manifest 签名不对", "别的钥匙签的 manifest → " + wk.why);
const der = crypto.sign("sha256", Buffer.from(payload), test.privateKey).toString("base64");
const dr = await T.readManifest(sub, testPub, manifestBytes(payload, der));
ok(dr.why === "manifest 签名不对", "DER 格式的签名（node 的默认）→ " + dr.why + "（所以发布工具要 ieee-p1363）");
const junk = await T.readManifest(sub, testPub, new Uint8Array(Buffer.from("<html>404</html>")));
ok(junk.why === "manifest 格式不对", "不是 manifest 的东西 → " + junk.why);

const m = good.manifest;
const ctx = (o) => Object.assign({ running: "1.1.0", shell: 1, bad: {}, downloaded: "" }, o);
ok(T.judge(m, ctx()) === "", "比正在跑的新 → 下载");
ok(/^版本不更高/.test(T.judge(m, ctx({ running: "9.0.0" }))), "一样的版本 → " + T.judge(m, ctx({ running: "9.0.0" })));
ok(/^版本不更高/.test(T.judge(m, ctx({ running: "10.0" }))), "更旧的版本 → 不下");
ok(/要新的安装包/.test(T.judge(Object.assign({}, m, { shell: 2 }), ctx())), "shell 比这台的 boot.js 新 → " + T.judge(Object.assign({}, m, { shell: 2 }), ctx()));
ok(/启动失败过/.test(T.judge(m, ctx({ bad: { "9.0.0": 1 } }))), "这台电视上标坏过的版本 → " + T.judge(m, ctx({ bad: { "9.0.0": 1 } })));
ok(/已经下载好了/.test(T.judge(m, ctx({ downloaded: "9.0.0" }))), "已经下载过 → 不重下");

/* ---------------- 3. boot.js launch decisions ---------------- */
console.log("boot.js 启动时选哪份代码");
function launch(store) {
  const written = [], bodyKids = [{ nodeName: "DIV" }, { nodeName: "#text" }, { nodeName: "SCRIPT" }, { nodeName: "SCRIPT" }];
  let inserted = "", styles = 0, reloaded = false, blobs = 0;
  const links = [{ parentNode: { removeChild() { links.removed = (links.removed || 0) + 1; } } },
                 { parentNode: { removeChild() { links.removed = (links.removed || 0) + 1; } } }];
  const document = {
    write: (s) => written.push(s),
    body: { childNodes: bodyKids, removeChild: (n) => bodyKids.splice(bodyKids.indexOf(n), 1), insertAdjacentHTML: (w, h) => { inserted = h; } },
    head: { appendChild: (n) => { if (n.tag === "style") { styles++; } } },
    querySelectorAll: () => links,
    createElement: (t) => ({ tag: t }),
  };
  const listeners = {};
  const c = { document, localStorage: store, JSON, parseInt, Math, Date, String,
    window: { addEventListener: (type, fn) => { (listeners[type] = listeners[type] || []).push(fn); } },
    Blob: function () {}, URL: { createObjectURL: () => "blob:" + (++blobs) }, location: { reload: () => { reloaded = true; } } };
  vm.createContext(c);
  vm.runInContext(bootSrc + "\nthis.Boot = Boot;", c);
  const fire = (type) => (listeners[type] || []).forEach((fn) => fn({}));
  return { Boot: c.Boot, written, inserted, styles, linksRemoved: links.removed || 0, reloaded, kids: bodyKids, fire };
}
const bundleText = JSON.stringify(bundle);
const meta = (v, extra) => JSON.stringify(Object.assign({ version: v, shell: 1 }, extra));

let s = storage();
let r = launch(s);
ok(r.written.length === boot.scripts.length && r.written.every((w, i) => w.indexOf('src="js/' + boot.scripts[i] + '"') > 0),
   "没有下载过 → 写安装包的 " + boot.scripts.length + " 个脚本，按 SCRIPTS 的顺序");
ok(r.Boot.info().running === boot.packagedFallback, "running = 安装包版本");

s = storage({ "bili.update.meta": meta("9.0.0"), "bili.update.bundle": bundleText });
r = launch(s);
ok(r.written.length === bundle.scripts.length && r.written.every((w) => /src="blob:\d+"/.test(w)), "有更新的 9.0.0 → 脚本全从 bundle 来（blob:）");
ok(r.inserted === bundle.files.body && r.kids.every((k) => k.nodeName === "SCRIPT"), "body 的静态 DOM 换成 bundle 的，脚本标签留着");
ok(r.linksRemoved === 2 && r.styles === bundle.styles.length, "样式换成 bundle 的");
ok(s.getItem("bili.update.booting") === "9.0.0#1", "记下 booting=9.0.0#1，等首页起来");
ok(r.Boot.info().running === "9.0.0", "running = 9.0.0");

/* 11-07 / 11-14: one launch over within seconds, no error, no log line. */
r = launch(s);   /* 上一次没调 Boot.ok()，也没出错 */
ok(r.Boot.info().running === "9.0.0" && r.written.every((w) => /src="blob:\d+"/.test(w)), "上次用 9.0.0 没走到首页、没出错 → 再试一次 9.0.0");
ok(!r.Boot.isBad("9.0.0") && s.getItem("bili.update.booting") === "9.0.0#2", "没标坏，booting=9.0.0#2");
ok(/再试一次/.test(r.Boot.info().note) && !/标坏/.test(r.Boot.info().note), "note 说再试一次、不说标坏（不算出事）：" + r.Boot.info().note);

r = launch(s);   /* 连着第二次没调 Boot.ok() */
ok(r.written.every((w) => w.indexOf('src="js/') > 0), "连着两次没走到首页 → 这次用安装包");
ok(r.Boot.isBad("9.0.0") && !s.getItem("bili.update.bundle") && !s.getItem("bili.update.booting"), "9.0.0 标坏、更新包删掉");
ok(/没走到首页（连着 2 次）.*标坏/.test(r.Boot.info().note), "说明写在 note 里：" + r.Boot.info().note);

s = storage({ "bili.update.meta": meta("9.0.0"), "bili.update.bundle": bundleText });
r = launch(s);
r.fire("error");   /* 启动时出了 js 错误：不是被打断，是这份代码坏 */
ok(s.getItem("bili.update.booting") === "9.0.0#!", "启动时出错 → booting=9.0.0#!");
r = launch(s);
ok(r.Boot.info().running === boot.packagedFallback && r.Boot.isBad("9.0.0"), "启动时出过错 → 下一次就用安装包、标坏");
ok(/启动时出了错.*标坏/.test(r.Boot.info().note), "note：" + r.Boot.info().note);

s = storage({ "bili.update.meta": meta("9.0.0"), "bili.update.bundle": bundleText });
r = launch(s);
r.Boot.fail();   /* app.js：两秒了屏幕还是空的 */
ok(s.getItem("bili.update.booting") === "9.0.0#!", "Boot.fail() → booting=9.0.0#!");
r = launch(s);
ok(r.Boot.info().running === boot.packagedFallback && r.Boot.isBad("9.0.0"), "Boot.fail() 之后下一次就用安装包、标坏");

s = storage({ "bili.update.meta": meta("9.0.0"), "bili.update.bundle": bundleText });
r = launch(s);
r.Boot.ok();
r.fire("error");   /* 首页起来之后的错误不算启动失败 */
r.Boot.fail();
ok(!s.getItem("bili.update.booting"), "Boot.ok() 之后的错误和 Boot.fail() 不留 booting");

s = storage({ "bili.update.meta": meta("9.0.0"), "bili.update.bundle": bundleText, "bili.update.booting": "9.0.0" });
r = launch(s);   /* 1.5.1 之前的 boot.js 写的是光版本号 */
ok(r.Boot.info().running === "9.0.0" && s.getItem("bili.update.booting") === "9.0.0#2", "老格式 booting=9.0.0 算一次 → 再试一次，booting=9.0.0#2");

s = storage({ "bili.update.meta": meta("9.0.0"), "bili.update.bundle": bundleText, "bili.update.booting": "8.0.0#1" });
r = launch(s);
ok(r.Boot.info().running === "9.0.0" && s.getItem("bili.update.booting") === "9.0.0#1" && !r.Boot.info().note, "别的版本留下的 booting 不算这一份的");

s = storage({ "bili.update.meta": meta("9.0.0"), "bili.update.bundle": bundleText, "bili.update.booting": "9.0.0#1" });
r = launch(s);
r.Boot.ok();
r = launch(s);
ok(r.Boot.info().running === "9.0.0" && s.getItem("bili.update.booting") === "9.0.0#1" && !r.Boot.info().note, "再试那次走到了首页 → 从头记");

s = storage({ "bili.update.meta": meta("9.0.0"), "bili.update.bundle": bundleText });
r = launch(s);
r.Boot.ok();
ok(!s.getItem("bili.update.booting"), "Boot.ok() 清掉 booting");
r = launch(s);
ok(r.Boot.info().running === "9.0.0", "清掉之后下一次照样用 9.0.0");

s = storage({ "bili.update.meta": meta("1.0.9"), "bili.update.bundle": JSON.stringify(Object.assign({}, bundle, { version: "1.0.9" })) });
r = launch(s);
ok(r.Boot.info().running === boot.packagedFallback && !s.getItem("bili.update.meta"), "下载的比安装包旧（手动装了新包）→ 删掉，用安装包：" + r.Boot.info().note);

s = storage({ "bili.update.meta": meta("9.0.0", { shell: 2 }), "bili.update.bundle": bundleText });
r = launch(s);
ok(r.Boot.info().running === boot.packagedFallback && !s.getItem("bili.update.meta"), "shell 比这个 boot.js 新 → 删掉：" + r.Boot.info().note);

s = storage({ "bili.update.meta": meta("9.0.0"), "bili.update.bundle": bundleText.slice(0, 1000) });
r = launch(s);
ok(r.Boot.info().running === boot.packagedFallback && !s.getItem("bili.update.meta"), "更新包存了一半 → 删掉：" + r.Boot.info().note);

s = storage({ "bili.update.meta": meta("9.0.0"), "bili.update.bundle": bundleText, "bili.update.bad": JSON.stringify({ "9.0.0": 1 }) });
r = launch(s);
ok(r.Boot.info().running === boot.packagedFallback, "标坏过的版本 → 用安装包");

/* ---------------- 4. when the next check runs ---------------- */
console.log("下一次什么时候查（失败之后早点再查）");
const MIN = 60000, R = T.RETRY, E = T.EVERY, t0 = Date.UTC(2026, 9, 18, 8);
ok(T.waitAfter(null, t0) === 0, "没查过 → 现在就查");
ok(T.waitAfter({ at: t0 - 60 * MIN, error: false }, t0) === E - 60 * MIN, "一小时前查完了 → 再等 5 小时");
ok(T.waitAfter({ at: t0 - 10 * MIN, error: true, fails: 1 }, t0) === R - 10 * MIN, "十分钟前失败一次 → 再等 5 分钟");
ok(T.waitAfter({ at: t0 - 55 * MIN, error: true, fails: 1 }, t0) === 0, "10-18 那种：55 分钟前 404 过一次，这次开机照查（以前要等满 6 小时）");
const gaps = [1, 2, 3, 4, 5, 6, 9].map((n) => T.waitAfter({ at: t0, error: true, fails: n }, t0) / MIN);
ok(gaps.join() === "15,30,60,120,240,360,360", "连着失败的间隔 " + gaps.join(" / ") + " 分钟，封顶 6 小时");
ok(T.waitAfter({ at: t0, error: true }, t0) === R, "1.2.0 写的失败记录（没有 fails）当成失败一次");
ok(T.waitAfter({ at: t0 + 30 * 24 * 60 * MIN, error: false }, t0) === E, "记录在将来（时钟往回调了）→ 最多等一个间隔");
const r1 = T.record(null, "x", true, t0), r2 = T.record(r1, "x", true, t0), r3 = T.record(r2, "x", false, t0);
ok(r1.fails === 1 && r2.fails === 2 && r3.fails === 0, "失败计数 1、2，成了一次清零");

/* The same through update.js's own timers: offline twice, then a manifest
 * with nothing newer. The clock only moves when a timer fires. */
let clock = t0;
const timers = [], reports = [];
let answer = () => null;
function FakeXhr() {
  let url = "";
  this.open = (m, u) => { url = u; };
  this.send = () => Promise.resolve().then(() => {
    const a = answer(url);
    if (!a) { this.onerror(); return; }
    this.status = a.status; this.response = a.body; this.onload();
  });
}
const S = loadUpdate({ Date: function () { return { getTime: () => clock }; },
  setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout() {}, XMLHttpRequest: FakeXhr });
S.Update.init({ report: (k, t) => reports.push(t), busy: () => false });
const fire = async () => {
  const t = timers[timers.length - 1];
  clock += t.ms;
  t.fn();
  await new Promise((r) => setTimeout(r, 150));
  return timers[timers.length - 1].ms;
};
const lastReport = () => reports[reports.length - 1] || "";
ok(timers.length === 1 && timers[0].ms === 60000, "开机一分钟后查");
let next = await fire();
ok(next === R && /15 分钟后再查/.test(lastReport()), "断网 → " + Math.round(next / MIN) + " 分钟后再查：「" + lastReport() + "」");
next = await fire();
ok(next === 2 * R, "又断网 → " + Math.round(next / MIN) + " 分钟后");
S.Boot.PUBKEY = testPub;
/* Already downloaded (this harness runs no launch, so there is no running
 * version to be "not newer" than). */
S.localStorage.setItem("bili.update.meta", JSON.stringify({ version: "9.0.0", shell: 1 }));
const same = JSON.stringify({ version: "9.0.0", shell: 1, sha256: "0".repeat(64), size: 1, date: "", urls: ["https://example.invalid/b.json"] });
answer = () => ({ status: 200, body: Uint8Array.from(manifestBytes(same, sign(test.privateKey, same))).buffer });
next = await fire();
ok(next === E && /^不用下载：.*已经下载好了/.test(lastReport()), "联网了、没有要下的 → " + Math.round(next / MIN / 60) + " 小时后再查：「" + lastReport() + "」");
ok(JSON.parse(S.localStorage.getItem("bili.update.last")).fails === 0, "记录里的失败计数清零");

/* 10-22: a launch a minute after a successful check still checks — the record
 * only paces checks within one run. */
const before = reports.length;
const S2 = loadUpdate({ Date: function () { return { getTime: () => clock }; }, localStorage: S.localStorage,
  setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout() {}, XMLHttpRequest: FakeXhr });
S2.Boot.PUBKEY = testPub;
S2.Update.init({ report: (k, t) => reports.push(t), busy: () => false });
ok(timers[timers.length - 1].ms === 60000, "刚查过又开机 → 还是一分钟后查");
next = await fire();
ok(reports.length > before + 1 && /^不用下载/.test(lastReport()) && next === E,
   "开机这一次照查（「" + lastReport() + "」），之后 " + Math.round(next / MIN / 60) + " 小时");
/* Back from the background: only when the last check is over WAKE_GAP old. */
const n0 = timers.length;
S2.Update.wake();
ok(timers.length === n0, "刚查过就从后台回来 → 不另查");
clock += T.WAKE_GAP + MIN;
S2.Update.wake();
ok(timers.length === n0 + 1 && timers[timers.length - 1].ms === 60000, "离上次检查一个多小时、从后台回来 → 一分钟后查");
next = await fire();
ok(/^不用下载/.test(lastReport()) && next === E, "从后台回来的那次照查，之后 " + Math.round(next / MIN / 60) + " 小时");
ok(!/titdev|githubusercontent|jsdelivr|清单来自/.test(S2.Update.status().lastResult), "设置页能读到的结果里没有下载地址：「" + S2.Update.status().lastResult + "」");

/* 12-20：每次运行的第一次检查开着视频也查 —— 只问清单（NQ5G-V7VN：14 天、四次启动
 * 两次醒来，每次一分钟内就开播，一次都没查）。它说的新版本等暂停或退出视频再下，
 * app.js 的 idle() 让这件事几秒内就发生。之后（六小时后）的检查照旧等电视空着，
 * 最多一小时（12-09：2reyf972 连着放了三小时，一次没查）。 */
{
  let on = "playing";
  const asked = [];
  const S3 = loadUpdate({ Date: function () { return { getTime: () => clock }; },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout() {}, XMLHttpRequest: FakeXhr });
  S3.Boot.PUBKEY = testPub;
  answer = (url) => {
    asked.push(url);
    if (/manifest\.json/.test(url)) { return { status: 200, body: Uint8Array.from(manifestBytes(payload, sign(test.privateKey, payload))).buffer }; }
    if (/bundle-9\.0\.0/.test(url)) { return { status: 200, body: Uint8Array.from(bundleBytes).buffer }; }
    return null;
  };
  S3.Update.init({ report: (k, t) => reports.push(t), busy: () => on });
  const nTimers = () => timers.length;
  let n = await fire();
  ok(asked.length === 1 && /manifest\.json/.test(asked[0]), "开机一分钟时在放视频 → 照查，只问了清单");
  ok(/^有新版本 9\.0\.0：正在放视频，等暂停或者放完再下载/.test(lastReport()) && n === T.OWED_EVERY,
     "有新版本、还在放 → 不下载，两分钟后再看：「" + lastReport() + "」");
  n = await fire();
  ok(asked.length === 1 && n === T.OWED_EVERY, "还在放 → 还是不下");
  let k = nTimers();
  S3.Update.idle();
  ok(nTimers() === k + 1 && timers[timers.length - 1].ms === T.IDLE_DELAY, "退出视频（app.js 叫 idle()）→ " + T.IDLE_DELAY / 1000 + " 秒后再看");
  on = "";
  n = await fire();
  ok(asked.some((u) => /bundle-9\.0\.0/.test(u)) && /^已下载 9\.0\.0/.test(lastReport()), "回到网格 → 下载、验过、存好：「" + lastReport() + "」");
  ok(n === E, "之后照常六小时");
  k = nTimers();
  S3.Update.idle();
  ok(nTimers() === k, "没有欠着的 → idle() 什么都不做");

  /* 六小时后在放视频：之后的检查照旧等。 */
  on = "playing";
  const before3 = asked.length, lines3 = reports.length;
  n = await fire();
  ok(n === T.BUSY_RETRY && asked.length === before3, "六小时后那次检查碰上在放视频 → 十分钟后再看，什么都没问");
  ok(reports.length === lines3 + 1 && /^该查更新了，可视频开着/.test(lastReport()), "推后了说一句：「" + lastReport() + "」");
  for (let i = 0; i < 5; i++) { n = await fire(); }
  ok(n === T.BUSY_RETRY && asked.length === before3 && reports.length === lines3 + 1, "放了五十分钟 → 还没问，也不再重复那句");
  n = await fire();
  ok(asked.length === before3 + 1 && /manifest\.json/.test(asked[asked.length - 1]), "放满一小时 → 只问了清单");
  ok(/^不用下载：.*已经下载好了/.test(lastReport()) && n === E, "9.0.0 已经下好了：「" + lastReport() + "」");

  /* ……这样推后的检查，观众一退出就查。 */
  n = await fire();
  ok(n === T.BUSY_RETRY, "再过六小时又碰上在放视频 → 推后");
  k = nTimers();
  S3.Update.idle();
  ok(nTimers() === k + 1 && timers[timers.length - 1].ms === T.IDLE_DELAY, "退出视频 → 推后的检查几秒后就查");
  on = "";
  const before4 = asked.length;
  n = await fire();
  ok(asked.length === before4 + 1 && /^不用下载/.test(lastReport()) && n === E, "查了：「" + lastReport() + "」，之后六小时");

  /* 没 init() 过的（自测构建）：idle() 什么都不做。 */
  const S4 = loadUpdate({ setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout() {} });
  k = nTimers();
  S4.Update.idle();
  ok(nTimers() === k, "没 init 过的（自测构建）→ idle() 不排检查");
}

console.log("放着视频时查不查（12-09：2reyf972 连着放了三小时一次没查）");
const D = (b, since, owed, at, first) => T.due(b, since, owed, at, first);
let d = D("playing", 0, "", t0, true);
ok(!d.wait && d.busySince === 0, "这次运行（开机 / 醒来）的第一次检查、正在放 → 照查（check() 只问清单，下载欠着）");
d = D("paused", 0, "", t0, true);
ok(!d.wait, "第一次检查、暂停着 → 照查（有新版本就下）");
d = D("playing", 0, "9.0.0", t0, true);
ok(d.wait === T.OWED_EVERY, "第一次检查但已经欠着一个版本、还在放 → 照旧等");
d = D("playing", 0, "", t0);
ok(d.wait === T.BUSY_RETRY && d.busySince === t0 && /^该查更新了/.test(d.defer), "之后的检查、刚开始放 → 十分钟后再看，记下从什么时候开始放的，说一句");
d = D("playing", t0 - 30 * MIN, "", t0);
ok(d.wait === T.BUSY_RETRY && d.busySince === t0 - 30 * MIN, "放了半小时 → 还等");
d = D("paused", t0 - 30 * MIN, "", t0);
ok(d.wait === T.BUSY_RETRY, "暂停着也算开着视频（和以前一样）");
d = D("playing", t0 - T.BUSY_MAX, "", t0);
ok(!d.wait && /视频开了 60 分钟还开着，先只查清单/.test(d.note), "放了一小时 → 照查（只查清单）");
d = D("", t0 - 30 * MIN, "", t0);
ok(!d.wait && d.busySince === 0, "没在放 → 照常，计时清零");
d = D("playing", 0, "9.0.0", t0);
ok(d.wait === T.OWED_EVERY, "清单说有新版本、还在放 → 两分钟后再看，不下载");
d = D("paused", 0, "9.0.0", t0);
ok(!d.wait, "欠着的版本，暂停了 → 现在下载");
d = D("", 0, "9.0.0", t0);
ok(!d.wait, "欠着的版本，退出了视频 → 现在下载");

console.log("醒来时换上下好的版本：Update.pending() 认哪个（12-01）");
const pend = (store, running) => {
  const c = loadUpdate({ localStorage: store, setTimeout: () => 0, clearTimeout() {} });
  c.Boot.info = () => ({ packaged: "1.2.0", running, note: "" });
  return c.Update.pending();
};
ok(pend(storage({ "bili.update.meta": meta("9.0.0") }), "1.2.0") === "9.0.0", "下好的 9.0.0 比正在跑的 1.2.0 新 → 9.0.0");
ok(pend(storage({ "bili.update.meta": meta("9.0.0") }), "9.0.0") === "", "正在跑的就是它 → 空");
ok(pend(storage(), "1.2.0") === "", "没下过 → 空");
ok(pend(storage({ "bili.update.meta": meta("9.0.0"), "bili.update.bad": JSON.stringify({ "9.0.0": 1 }) }), "1.2.0") === "", "标坏过 → 空");
ok(pend(storage({ "bili.update.meta": meta("9.0.0", { shell: 99 }) }), "1.2.0") === "", "要新安装包才能跑（shell 太新）→ 空");

console.log(failed ? `✗ ${failed} 处不对` : "✓ 自更新全部通过");
process.exit(failed ? 1 : 0);
