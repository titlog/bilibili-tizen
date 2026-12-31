/* 4K on sets that cannot say what their panel is (issue #26, 2026-12-31).
 *
 *   node tools/uhd-verify.mjs           real Chrome, the vendored Shaka, the real
 *                                       mpd.js and player.js, seven pretend sets
 *   node tools/uhd-verify.mjs --serve   the same files for a television
 *                                       (zsh tools/deploy.sh --uhd), port 8103
 *
 * The files are made here with ffmpeg (HEVC, four tiers, a sidx each); the
 * 「broken」 4K one has its pictures scrambled after the first second and a half.
 * Not part of check.sh: it wants ffmpeg with x265 and the Playwright Chrome. */
import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile), APP = fileURLToPath(new URL("../app/", import.meta.url));
const serve = process.argv.includes("--serve"), SECS = 14;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "uhd-"));
process.on("exit", () => fs.rmSync(dir, { recursive: true, force: true }));
process.on("SIGINT", () => process.exit(0)); process.on("SIGTERM", () => process.exit(0));

/* The last figure is what the file is encoded at; the manifest claims a quarter
 * of it, so that the top tier is the first one asked for whatever the player
 * thinks of the link (the TV's guess fell to 1.25 Mbit/s between two videos):
 * fourteen seconds are buffered in one go, a start at 1080P never climbs. */
const TIERS = [[120, 3840, 2160, 1200], [112, 1920, 1080, 900], [80, 1920, 1080, 600], [64, 1280, 720, 300]];
const MP4 = ["-movflags", "+frag_keyframe+empty_moov+default_base_moof+global_sidx"];
await Promise.all(TIERS.map(([id, w, h, k]) => run("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `testsrc2=size=${w}x${h}:rate=25`, "-t", String(SECS),
  "-c:v", "libx265", "-preset", "ultrafast", "-x265-params", "log-level=error:keyint=25:min-keyint=25:pools=2", "-b:v", k + "k", "-tag:v", "hvc1", "-pix_fmt", "yuv420p", ...MP4, `${dir}/${id}.mp4`]))
  .concat(run("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100", "-t", String(SECS), "-c:a", "aac", "-b:a", "128k", "-frag_duration", "1000000", ...MP4, `${dir}/a.mp4`])));

function boxes(d) { const out = []; for (let p = 0; p < d.length;) { const n = d.readUInt32BE(p); out.push([d.toString("latin1", p + 4, p + 8), p, n]); p += n; } return out; }
function ranges(f) {
  const b = boxes(fs.readFileSync(f)), moov = b.find((x) => x[0] === "moov"), sidx = b.find((x) => x[0] === "sidx");
  return { init: "0-" + (moov[1] + moov[2] - 1), index: sidx[1] + "-" + (sidx[1] + sidx[2] - 1) };
}
{ /* keep every length prefix, spoil what is between: the demuxer is happy, the decoder is not */
  const d = fs.readFileSync(`${dir}/120.mp4`);
  boxes(d).filter((x) => x[0] === "mdat").slice(1).forEach(([, p, n]) => {
    for (let q = p + 8; q + 6 < p + n;) { const len = d.readUInt32BE(q); for (let i = q + 6; i < q + 4 + len; i++) { d[i] = (i * 73 + 41) & 255; } q += 4 + len; }
  });
  fs.writeFileSync(`${dir}/bad120.mp4`, d);
}
const sets = (base) => {
  const rep = (f, x) => ({ ...x, urls: [`${base}/m/${f}.mp4`], segments: ranges(`${dir}/${f}.mp4`) });
  const dash = (four) => ({ duration: SECS, video: TIERS.map(([id, w, h, k]) => rep(id === 120 ? four : String(id), { id, codecs: "hvc1.1.6.L120.90", width: w, height: h, frameRate: "25", bandwidth: k * 250 })),
    audio: [rep("a", { id: 30280, codecs: "mp4a.40.2", bandwidth: 128000 })] });
  return { good: dash("120"), broken: dash("bad120") };
};
const PAGE = `<video id="html5-video" muted></video><script>
var REPORT_TO="", SELFTEST=false, logs=[], Diag={record:function(k,l){logs.push(l)},plain:function(x){return x},priv:function(x){return x}},
    Auth={isLoggedIn:function(){return false},accessKey:function(){return ""}};</script>
<script src="/js/settings.js"></script><script src="/js/mpd.js"></script><script src="/js/player.js"></script>
<script>Player.on(function(k,d){ if(k==="log"){logs.push(d)} });</script>`;
const srv = http.createServer((q, r) => {
  const u = q.url.split("?")[0], base = "http://" + q.headers.host;
  const head = { "access-control-allow-origin": "*", "access-control-allow-headers": "range", "access-control-expose-headers": "content-range,content-length" };
  if (q.method === "OPTIONS") { r.writeHead(204, head); return r.end(); }
  if (u === "/sets.json") { r.writeHead(200, { ...head, "content-type": "application/json" }); return r.end(JSON.stringify(sets(base))); }
  const f = u.startsWith("/m/") ? path.join(dir, path.basename(u)) : /^\/(js|vendor)\/[\w.-]+$/.test(u) ? APP + u.slice(1) : "";
  if (!f || !fs.existsSync(f)) { r.writeHead(200, { ...head, "content-type": "text/html; charset=utf-8" }); return r.end(PAGE); }
  const d = fs.readFileSync(f), m = /bytes=(\d+)-(\d*)/.exec(q.headers.range || "");
  if (!m) { r.writeHead(200, head); return r.end(d); }
  const a = +m[1], b = Math.min(m[2] ? +m[2] : Infinity, d.length - 1);
  r.writeHead(206, { ...head, "content-type": "video/mp4", "content-range": `bytes ${a}-${b}/${d.length}`, "content-length": b - a + 1 }); r.end(d.subarray(a, b + 1));
});
await new Promise((ok) => srv.listen(serve ? 8103 : 0, ok));
if (serve) { console.log("4K 测试片在 http://<这台电脑>:8103/sets.json，等电视来拿"); await new Promise(() => {}); }

const base = "http://127.0.0.1:" + srv.address().port;
const { chromium } = createRequire(os.homedir() + "/code/tizen/douyin-tizen/spike/desktop-harness/package.json")("playwright-core");
const br = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required", "--disable-background-timer-throttling", "--disable-renderer-backgrounding"],
  executablePath: os.homedir() + "/Library/Caches/ms-playwright/chromium-1217/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing" });
let failed = 0;
const check = (ok, name, detail) => { if (!ok) { failed++; } console.log((ok ? "  ✓ " : "  ✗ ") + name + (ok ? "" : " — " + detail)); };
const NO_ANSWER = "window.webapis={avplay:{}}", THROWS = "window.webapis={productinfo:{isUdPanelSupported:function(){var e=new Error('denied');e.name='SecurityError';throw e}}}";
const PANEL = (v) => `window.webapis={productinfo:{is8KPanelSupported:function(){return false},isUdPanelSupported:function(){return ${v}}}}`;
/* Like a real set: nothing is 99999 wide. */
const CAN = "/width=99999/.test(t)?false:true", CANNOT = "/width=(99999|3840)/.test(t)?false:true", ALWAYS = "true";
async function tv(name, { tizen, api, sized = CAN, which = "good", note, until, then, max = 25000 }) {
  const ctx = await br.newContext({ userAgent: `Mozilla/5.0 (SMART-TV; LINUX; Tizen ${tizen}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 TV Safari/537.36` });
  try {
    const pg = await ctx.newPage(); let threw = "";
    pg.on("pageerror", (e) => { threw = threw || e.message; });
    await pg.addInitScript(`${api}; ${note ? `localStorage.setItem("bili.uhd", ${JSON.stringify(JSON.stringify(note))});` : ""} window.asked4k=0;
      (function(){var o=MediaSource.isTypeSupported.bind(MediaSource);MediaSource.isTypeSupported=function(t){if(!/width=/.test(t)){return o(t)} if(/width=3840/.test(t)){asked4k++} return ${sized}}})();`);
    await pg.goto(base + "/");
    const see = () => pg.evaluate(() => { const v = document.getElementById("html5-video"); return { size: v.videoWidth + "x" + v.videoHeight, at: v.currentTime, uhd: Player.uhd(), dropped: Player.unusableQns(), logs: logs.filter((l) => /^(4K|画质：)/.test(l)), asked4k, note: localStorage.getItem("bili.uhd") }; });
    const go = (w) => pg.evaluate(async (w2) => { const s = await (await fetch("/sets.json")).json(); Player.startTiming(); Player.playDash(s[w2], 0); }, w);
    const wait = async (test) => { let s, over = 0; for (const t0 = Date.now(); Date.now() - t0 < max && over < 4;) { s = await see(); if (test(s)) { return [true, s]; } if (s.at > SECS - 0.2) { over++; } await new Promise((k) => setTimeout(k, 250)); } return [false, s]; };
    await go(which);
    let [ok, s] = await wait(until);
    if (ok && then) { [ok, s] = await then({ go, wait, see, pg }); }
    check(ok && !threw, name, JSON.stringify(s) + (threw ? " 抛错 " + threw : ""));
  } finally { await ctx.close(); }
}
const has = (s, re) => s.logs.some((l) => re.test(l)), at1080 = (s) => s.size === "1920x1080" && s.at > 2;
await Promise.all([
  tv("Tizen 6.5 答不上面板、解码器说行：放 4K，10 秒后算放得了", { tizen: "6.5", api: NO_ANSWER, until: (s) => s.size === "3840x2160" && s.uhd.proven && !s.note && has(s, /按解码器的来/) }),
  tv("解码器说不行：1080P，日志说是解码器", { tizen: "6.5", api: THROWS, sized: CANNOT, until: (s) => at1080(s) && !s.uhd.on && has(s, /^4K：.*SecurityError.*解码器说放不了/) }),
  tv("解码器对什么都说行：不信它", { tizen: "7.0", api: NO_ANSWER, sized: ALWAYS, until: (s) => at1080(s) && !s.uhd.on && has(s, /不能信/) }),
  tv("Tizen 5.5：不放开，日志说是面板那道闸（Shaka 没问过解码器）", { tizen: "5.5", api: NO_ANSWER, until: (s) => at1080(s) && s.dropped.includes(120) && has(s, /^画质：.*超过面板分辨率上限 qn120/) && !has(s, /解码器说放不了/) }),
  tv("面板答了「不是 4K」：照旧 1080P", { tizen: "6.5", api: PANEL(false), until: (s) => at1080(s) && !s.uhd.on && has(s, /超过面板分辨率上限 qn120（.*isUdPanelSupported=false/) }),
  tv("面板答了「是 4K」：照旧，不算试", { tizen: "9.0", api: PANEL(true), until: (s) => s.size === "3840x2160" && s.at > 2 && !s.uhd.on }),
  tv("失败过两次：不再试", { tizen: "6.5", api: NO_ANSWER, note: { fails: 2, at: Date.now() - 86400000 }, until: (s) => at1080(s) && !s.uhd.on && has(s, /失败过 2 次/) }),
  tv("上次试到一半应用没了，又算一次", { tizen: "6.5", api: NO_ANSWER, note: { fails: 1, trying: Date.now() - 60000 }, until: (s) => at1080(s) && !s.uhd.on && /"fails":2/.test(s.note || "") }),
  tv("4K 解不了：退到 1080P 接着放，下一个视频不再给 4K", { tizen: "6.5", api: NO_ANSWER, which: "broken", max: 40000,
    until: (s) => s.uhd.off && s.size === "1920x1080" && s.at > 2 && /"fails":1/.test(s.note || ""),
    then: async ({ go, wait, pg }) => { await pg.evaluate(() => { Player.stop(); logs.length = 0; }); await go("good"); return wait((s) => at1080(s) && has(s, /收回了/)); } }),
]);
await br.close(); srv.close();
console.log(failed ? `✗ ${failed} 项不对` : "✓ 4K：答不上面板分辨率时由解码器决定，解不了就退回");
process.exit(failed ? 1 : 0);
