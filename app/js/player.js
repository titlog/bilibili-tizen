/* Playback.
 *
 * Two routes, both proven on this hardware by the spike in ../spike:
 *
 *   AVPlay + progressive durl  — the default. Native seeking, hardware decode,
 *                                constant memory however long the video is.
 *   MSE + DASH representations — the fallback for videos with no durl. AVPlay
 *                                also does DASH, but only from a manifest served
 *                                over HTTP, and a widget cannot listen on a
 *                                socket, so MSE is the only self-contained way.
 *
 * AVPlay's listener is registered on a singleton and survives swapping the
 * <object> element, so every teardown goes through reset().
 */
var Player = (function () {
    "use strict";

    var obj = null;
    var mode = null;          /* "avplay" | "mse" | null */
    var viewport = { x: 0, y: 0, w: 1920, h: 1080 };
    var ms = null;
    var onEvent = function () {};
    var duration = 0;
    var lastTime = 0;
    /* Whether `lastTime` holds a position or merely its initial value.
     *
     * `position()` used to answer `lastTime || lastDash.startMs`, and that `||`
     * cannot tell "nothing has reported a position yet" from "the position is
     * zero". The two only diverge when a viewer deliberately goes back to the
     * very beginning, which is why it hid for so long — and 2026-08-17 21:47 is
     * what it costs when they do: opening a film at its stored 1:08:52, the
     * viewer held rewind back to 0:00; the element wedged mid-seek; the watchdog
     * rebuilt — and asked `position()`, which called the requested 0 falsy and
     * handed back 4132s. They were dropped back at 1:08:52 and had to rewind the
     * whole way a second time.
     *
     * A flag rather than a sentinel, because the hard part is already solved
     * elsewhere: the `timeupdate` handler's filter decides which zeros are the
     * element's start-up noise and which are real. This just carries that
     * verdict — and an app-issued seek is a position by definition. */
    var haveTime = false;
    var mseGeneration = 0;   /* invalidates a load that a newer one superseded */
    var liveSeen = "";       /* the variants Shaka parsed out of the live playlist being loaded */
    var avGeneration = 0;    /* same, for the avplay singleton's listener */
    var shakaPlayer = null;  /* the live DASH player, kept across videos */
    /* The mseGeneration whose load() Shaka is running (set when the load step
     * itself starts, after the previous unload has finished). Shaka's "error"
     * event carries no generation of its own: 2026-12-11 (9aw3c885) a set woke
     * from a 22-hour suspend, the expiry refetch called Player.stop(), and
     * the unload it queued raised 7003 OBJECT_DESTROYED — which reached
     * app.js as the refetched session's final error and exited it. */
    var shakaLoadGen = -1, staleErrors = 0;
    /* load() and unload() both take time and both own the media element while
     * they run, so they are queued rather than raced. */
    var shakaOp = Promise.resolve();

    function el(id) { return document.getElementById(id); }

    function emit(kind, data) {
        if (kind === "error" || kind === "ended" || kind === "status" || kind === "tokenSwap") { cancelHoldRate(kind); }
        onEvent(kind, data);
    }

    function log(msg) { onEvent("log", msg); }

    /* Milliseconds from the button press to each stage of getting a picture up.
     * "several seconds before it plays" is a symptom with at least five
     * candidate causes — two API round trips, the index fetch, the first media
     * chunk, the decoder — and no way to tell them apart by watching the screen.
     * Every stage records once; the first value wins so a retry cannot rewrite
     * the run that is being measured. */
    var marks = null;
    var markOrder = [];

    /* A stall is the failure the viewer actually complains about and the one
     * least likely to leave a trace, so it still gets a line — now taken from
     * the player's own statistics. */
    var lastStallAt = 0;
    var stallTimer = null;
    var stallSilenced = false; /* capped out; owed a 恢复播放 line when it ends */

    /* One line describing the stall, from Shaka's own statistics. `已卡` is the
     * number to read first: it is cumulative, so if it has not moved since the
     * previous line then whatever happened was not a stall at all — a seek
     * raises `waiting` exactly as a stall does. */
    function bufferedAhead(v) {
        var ahead = 0;
        try {
            if (v.buffered && v.buffered.length) {
                for (var b = 0; b < v.buffered.length; b++) {
                    if (v.currentTime >= v.buffered.start(b) - 0.5 &&
                        v.currentTime <= v.buffered.end(b)) {
                        ahead = v.buffered.end(b) - v.currentTime;
                    }
                }
            }
        } catch (e) {}
        return ahead;
    }

    /* Every buffered range, not just the one under the playhead. `ahead` cannot
     * tell "the buffer is empty" from "the playhead is sitting in a hole":
     * bufferedAhead() looks for the range containing currentTime and returns 0
     * when no range does, so both answer 0.0s — and the two want opposite fixes
     * (fetch more bytes vs. get across the gap). Two wedges on 2026-08-16
     * (17:17:03 and 17:17:28, same video, both after the very same 22KB audio
     * segment, `在飞=0` with the channel idle for nineteen seconds) could not be
     * told apart because this line was missing. Read it as: one range ending at
     * the playhead → genuinely out of bytes; a range starting just past the
     * playhead → a hole, and the player is stuck in front of it. */
    function bufferedRanges(v) {
        var out = [];
        try {
            if (v.buffered) {
                for (var b = 0; b < v.buffered.length; b++) {
                    out.push(v.buffered.start(b).toFixed(1) + "–" + v.buffered.end(b).toFixed(1));
                }
            }
        } catch (e) {}
        return out.length ? out.join(" | ") : "空";
    }

    function stallLine(tag) {
        if (!shakaPlayer) { return; }
        var v = el("html5-video");
        try {
            var st = shakaPlayer.getStats() || {};
            var ahead = bufferedAhead(v);
            log(tag + " t=" + (v.currentTime || 0).toFixed(1) + "s" +
                " ahead=" + ahead.toFixed(1) + "s" +
                " seeking=" + v.seeking +
                " readyState=" + v.readyState +
                " 估算带宽=" + Math.round((st.estimatedBandwidth || 0) / 1000) + "kbps" +
                " 当前画质=" + (st.width || "?") + "x" + (st.height || "?") +
                " 已卡=" + (st.bufferingTime || 0).toFixed(1) + "s" +
                " 丢帧=" + (st.droppedFrames || 0) +
                " 缓冲区间=" + bufferedRanges(v));
        } catch (e) {}
    }

    /* `waiting` fires once when the picture stops and does not fire again while
     * nothing arrives — so the worse the stall, the quieter the log. A
     * twenty-nine second freeze left exactly one line, printed at the instant it
     * began, when there was nothing yet to say; the numbers that would have
     * explained it (bandwidth collapsing, the tier being dropped, `已卡`
     * climbing) all happened afterwards, in silence. Restated on a timer until
     * the picture returns. */
    function startStallWatch() {
        if (stallTimer) { return; }
        stallLine("卡住");
        /* Capped. Nothing here is guaranteed to end: a viewer who gives up and
         * hits pause during a stall gets no `playing` and no `canplay`, so the
         * timer would restate the same frozen numbers every five seconds until
         * the television was switched off — and every line is an XHR to the
         * collector. A minute of it says everything a longer stall would. */
        var left = 12;
        stallTimer = setInterval(function () {
            if (--left <= 0) {
                stallLine("仍然卡住（一分钟了，不再复述，恢复时会说一声）");
                stopStallWatch(true);
                /* After the quiet stop, which clears the flag: a capped-out
                 * stall still owes the log its ending — without this, a stall
                 * that outlives the cap and then recovers ends invisibly, the
                 * exact silence this watch was built to remove. */
                stallSilenced = true;
                return;
            }
            stallLine("仍然卡住");
        }, 5000);
    }

    /* `quiet` for teardown: reset() stops the watch on its way out, and a
     * 「恢复播放」 line for a video that is being thrown away is a lie in the one
     * place the log is read most carefully. */
    function stopStallWatch(quiet) {
        var had = !!stallTimer;
        if (stallTimer) { clearInterval(stallTimer); stallTimer = null; }
        if (quiet) { stallSilenced = false; return; }
        if (had || stallSilenced) {
            /* Stamped so the flap the element often throws in the first second
             * after recovery — waiting and canplay back to back as readyState
             * settles — cannot reopen the watch and print a fake 卡住/恢复播放
             * pair (seen at 23:16:18: two pairs in the same second). */
            lastStallAt = new Date().getTime();
            stallLine("恢复播放");
        }
        stallSilenced = false;
    }

    /* The acting watchdog — a standing heartbeat, deliberately NOT driven by
     * media events.
     *
     * It was event-driven for three days and that is how it failed on
     * 2026-08-09 20:03: the picture froze four seconds after a recovery, the
     * one `waiting` event landed inside the five-second entry throttle that
     * exists to stop log spam, and was swallowed. `waiting` never fires again
     * while nothing arrives, so the watch never armed and the screen stayed
     * black for minutes with the collector completely silent — the exact
     * failure this watchdog was built to end, reintroduced by its own
     * debounce. The 08-06 av01 decoder wedge raised no `waiting` at all.
     * Two independent ways to lose the only wake-up there was; a heartbeat
     * has none.
     *
     * Progress is two watermarks, and it has to be two: the picture moving on,
     * and bytes still arriving. Either one counts — a frozen picture with the
     * buffer still filling is a slow cold range, not a dead one.
     *
     * It was written as one number, `currentTime + buffered ahead`, and that
     * expression is a lie by algebra: `bufferedAhead` is measured *from*
     * currentTime, so the sum is just the buffered edge and the playhead term
     * cancels out. Nothing goes wrong while the edge keeps advancing — which is
     * every video, right up until the buffer reaches the end of the file and
     * pins there. Then a perfectly healthy playback reads as zero progress
     * every fifteen seconds. 2026-08-17 15:33–15:35, a 100-second video,
     * buffered 0.0–99.7 complete: four firings at t=42.3, 64.7, 83.0, 98.2 —
     * the playhead advancing normally through every one of them — burned the
     * whole ladder (hvc1 reload → avc1 → av01 → qn64) on a video that was
     * playing fine, and blacklisted a mirror over a 403 collected on the way.
     * Anything shorter than the buffering goal gets this for its whole length;
     * every longer video gets it in its last ~72 seconds.
     *
     * `userPaused` is an explicit flag, not `element.paused`: the element
     * reports paused during load, and load is precisely when the worst hangs
     * happen. */
    var watchdogTimer = null;
    var watchdogSeen = -1;    /* furthest buffered edge seen */
    var watchdogPos = -1;     /* furthest playhead position seen */
    var watchdogAt = 0;       /* when either of them last moved */
    var userPaused = false;
    /* selftest: the file ends this many seconds before the length it declares
     * (the element's own `ended` is swallowed), and how many times the
     * watchdog has called such an end the end. */
    var shortEnd = 0, endsCalled = 0;

    function startWatchdog() {
        watchdogSeen = -1;
        watchdogPos = -1;
        watchdogAt = new Date().getTime();
        if (watchdogTimer) { return; }
        /* Every second: the thresholds below are 4–15s, and a five-second
         * tick added up to five more on top of each (2026-09-28 22:15: a 10s
         * threshold fired 17s after the last progress). */
        watchdogTimer = setInterval(watchdogTick, 1000);
    }

    function stopWatchdog() {
        if (watchdogTimer) { clearInterval(watchdogTimer); watchdogTimer = null; }
        watchdogSeen = -1;
        watchdogPos = -1;
        watchdogAt = 0;
    }

    /* ---------------- a seek the television drops (2027-01-02) ----------------
     * A seek made while the one before it is landing — its data is in, the
     * decoder is running up to the frame — is lost: `seeking` stays true,
     * readyState 1, everything in the buffer, and nothing moves until the
     * watchdog's fifteen seconds, which only start once the buffer has stopped
     * growing. On the reference set (Tizen 9) at 4K a second seek 1.5 s after
     * the first hung six times in seven; at 1080P, where landing is quick,
     * none in eight. Shaka's own step over the gap at the start counts as the
     * first of the two: a seek within 0.3 s of the picture hung twelve times in
     * twenty, and after 0.8 s never in eleven. ffmpeg's files never showed it,
     * only bilibili's own. Asked again in place, it lands within two seconds.
     *
     * So: a seek made while another is landing waits for `seeked` (the two
     * then took 2.0–2.5 s, eight times in eight), and one that is dead all the
     * same is made again. Not when the first has no data yet: going elsewhere
     * then is safe, and is what the viewer wants at once. */
    var SEEK_LAND_MS = 2500, SEEK_DEAD_MS = 3000;
    var seekNext = -1, seekNextTimer = null;        /* seconds: the one that waits */
    var seekDeadSince = 0, seekDeadPos = -1, seekAgains = 0;
    function seekElement(sec) {
        var v = el("html5-video");
        if (seekNext >= 0) { seekNext = sec; return; }      /* the newest wins */
        if (!v.seeking || v.readyState > 2 || bufferedAhead(v) < 0.5) { v.currentTime = sec; return; }
        seekNext = sec;
        log("上一次跳转正在落地，这一次（→ " + sec.toFixed(1) + "s）等它落完");
        seekNextTimer = setTimeout(function () { seekNow("等了 " + SEEK_LAND_MS / 1000 + " 秒没落完"); }, SEEK_LAND_MS);
    }
    function seekNow(how) {
        var to = seekNext;
        dropNextSeek();
        if (to < 0 || mode !== "mse") { return; }
        log("跳到 " + to.toFixed(1) + "s（" + how + "）");
        if (loadPending) { pendingSeekMs = to * 1000; return; }
        el("html5-video").currentTime = to;
    }
    function dropNextSeek() {
        if (seekNextTimer) { clearTimeout(seekNextTimer); seekNextTimer = null; }
        seekNext = -1;
    }
    /* From the heartbeat. Two goes, then it is the ladder's. */
    function deadSeek(v, at, now) {
        if (!v.seeking) { seekDeadSince = 0; seekAgains = 0; return false; }
        if (seekNext >= 0 || v.readyState > 1 || bufferedAhead(v) < 3) { seekDeadSince = 0; return false; }
        if (!seekDeadSince || Math.abs(at - seekDeadPos) > 0.2) { seekDeadSince = now; seekDeadPos = at; return false; }
        if (now - seekDeadSince < SEEK_DEAD_MS || seekAgains >= 2) { return false; }
        seekAgains++;
        log("跳到 " + at.toFixed(1) + "s 之后数据都到了（前方 " + bufferedAhead(v).toFixed(1) + "s）、画面 " +
            Math.round((now - seekDeadSince) / 1000) + " 秒没动，原地再跳一次（第 " + seekAgains + " 次）");
        seekDeadSince = now;
        seekDeadPos = at + 0.05;
        v.currentTime = seekDeadPos;
        return true;
    }

    function watchdogTick() {
        var now = new Date().getTime();
        if (mode !== "mse" || userPaused) { watchdogAt = now; return; }
        /* netRescue is waiting for the network: the stall is known, and a
         * rebuild now would only ask the same dead network again. */
        if (netWait && netWait === mseGeneration) { watchdogAt = now; return; }
        var v = el("html5-video");
        var at = v.currentTime || 0;
        var end = at + bufferedAhead(v);   /* the buffered edge ahead of the playhead */
        var moved = false;
        if (deadSeek(v, at, now)) { watchdogAt = now; return; }
        if (at > watchdogPos + 0.3) { watchdogPos = at; moved = true; pictureMoved(); uhdTick(); }
        if (end > watchdogSeen + 0.3) { watchdogSeen = end; moved = true; }
        if (moved) { watchdogAt = now; return; }

        /* Adaptive patience. A screen that has never shown a frame gets 10
         * seconds. Mid-play gets 14–15, and the reason changed on 2026-08-15:
         * it is no longer only about not burning a ladder rung on a healthy
         * video, it is about not preempting Shaka. Its connectionTimeout is 5s
         * and its retry backoff 0.6s, so a hung request fails and gets tried
         * again inside about eleven seconds — but only if nothing tears the
         * player down first. The old value here was 10s during an incident,
         * which meant the rebuild always won the race and the library's own
         * recovery never ran once (the counters that evening: seven requests in
         * flight, none answered, nothing new sent, and a rebuild every ten
         * seconds feeding a connection pool that was already full).
         *
         * These three numbers are keyed to each other — see retryParameters. */
        var firstFrame = !!(marks && marks.playing !== undefined);
        var need = !firstFrame ? 10000 : (incidentAt ? 14000 : 15000);
        /* No frame yet, yet seconds of media sit in the buffer and the
         * element still cannot render (readyState < HAVE_FUTURE_DATA): the
         * bytes are here and the decoder is not taking them. Waiting helps a
         * slow network, not this. 2026-09-28 22:15 BV1jEhU6VEym: 1080p hvc1,
         * buffer 0.0–10.0 two seconds in, readyState 1 for the next eighteen,
         * then the file was excised and av01 was on screen in two. A healthy
         * start paints within a second of its data arriving. */
        var decoderStuck = !firstFrame && v.readyState < 3 && bufferedAhead(v) >= 3;
        if (decoderStuck) { need = 4000; }
        /* Stuck at the end of a file shorter than the length it declares: the
         * buffer is used up within a second and a half of the declared end, so
         * there is nothing left to fetch and `ended` never comes. 2026-11-12,
         * BV1QC4y1P7YG: 342.0 s declared, media to 341.5, the playhead parked
         * at 341.4 — read as a dead link, the ladder reloaded, stepped down
         * to qn16 and rebuilt for twelve minutes (33 firings), then exited on
         * 「视频流被拒绝（403）」 with the CDN answering 416 past the file's
         * end. It is over; three seconds is patience enough to say so. */
        var dur = (v.duration || 0) + shortEnd;
        var atEnd = firstFrame && isFinite(dur) && dur > 0 && bufferedAhead(v) < 0.5 && dur - end < 1.5;
        if (atEnd) { need = 3000; }
        if (now - watchdogAt < need) { return; }
        watchdogAt = now;
        if (atEnd) {
            endsCalled++;
            log("卡在片尾 3 秒：t=" + at.toFixed(1) + "s，缓冲到 " + end.toFixed(1) +
                "s，标的时长 " + dur.toFixed(1) + "s —— 文件比标的短，当作播完了");
            emit("ended");
            return;
        }
        /* Requests out and nothing back for ten seconds: the wire (or the CDN
         * edge) is holding them open, not the decoder refusing a file. 11-30,
         * S2BW-RG2V (UK, Tizen 5.0): the probe said 「十秒无响应」 at every
         * rescue — at the stalled offset and at byte zero alike — and the
         * ladder, reading each as a parse failure, excised four healthy files
         * 「在同一处反复解析失败」, ran out, and the exit said 403 (the durl's, a
         * web token this set always gets refused) for what was the network. */
        var inFlight = segStarted > segFinished;
        var hang = !decoderStuck && inFlight && (!segLastFinish || now - segLastFinish >= 10000);
        /* Nothing asked for, nothing in flight, and the video's own segment
         * index has nothing past the playhead while the video says it runs on:
         * bilibili's file stops here. 12-02, 7ckfdszb (CA), BV1KCfrB3EDo: 1901 s
         * declared, every video file — hev1, avc1, av01, qn80 down to qn16 —
         * indexed to 316.5 s (its sidx, read from here: 63 segments, 316.5 s;
         * the audio runs the full 1900.8 s). Read as a dead link, the ladder
         * rebuilt at 316.1 s seven times, the in-place restart seven more, and
         * the durl's 403 made the exit 「视频流被拒绝（403）——可能是临时限流」. */
        if (!decoderStuck && !inFlight && firstFrame && mode === "mse") {
            var cut = videoIndexEnd(at);
            if (cut && isFinite(dur) && dur - cut > 10) { shortVideo(cut, dur, at); return; }
        }
        /* The media is here — the element says so itself (readyState), seconds
         * of it ahead — and the playhead does not move: not a link of any kind. */
        var dataHere = !decoderStuck && !hang && v.readyState >= 3 && bufferedAhead(v) >= 3;
        if (decoderStuck || dataHere) { noteDecoderFail("数据在缓冲区里、画面不走"); }
        log("卡住 " + Math.round(need / 1000) + " 秒无错误也无进展，" +
            (decoderStuck ? "数据在缓冲区里而首帧出不来，是解码卡住" : dataHere ? "数据在缓冲区里而画面不走，是解码卡住" : hang ? "分段请求吊着没回（网络或 CDN）" : "当作断连") + "，走重载阶梯" +
            "（t=" + (v.currentTime || 0).toFixed(1) + "s" +
            " readyState=" + v.readyState +
            " 缓冲区间=" + bufferedRanges(v) + "）");
        if (!recoverFromDecodeFailure("卡死无进展", hang)) {
            emit("error", hang && incidentHangs >= 2 ? "网络卡住（分段请求吊着没回），重载阶梯用尽" : "卡死无进展，重载阶梯用尽");
        }
    }

    /* The set's decoder, not any one video (2026-12-29). C7GX (Tizen 5.5,
     * 12-22): every video stopped at t≈0.7 s with up to 75 s buffered and
     * readyState 4, in hev1, hvc1 and avc1, from qn80 down to qn16, one video
     * after another. ZFWJ (Tizen 6.0, 12-27): the same at 0.0 s, with 3016 /
     * 3015 in between. The ladder ran out, the last-resort durl was refused as
     * it always is, and the screen said 「视频流被拒绝（403）——可能是临时限流」
     * — wait, or try another video — when neither could help.
     *
     * Failures that say the bytes came and were not decoded are kept across
     * videos (ZFWJ's ended after two each), thirty minutes at most, and ten
     * seconds of moving picture wipe them. Three of them, over two different
     * files or tiers, is the set: one bad file cannot get there alone. */
    var decoderFails = [], movedTicks = 0, decoderFailAt = 0;
    function noteDecoderFail(what) {
        var now = new Date().getTime(), v = lastDash && lastDash.dash && lastDash.dash.video && lastDash.dash.video[0];
        movedTicks = 0;
        decoderFailAt = now;
        decoderFails = decoderFails.filter(function (f) { return now - f.at < 1800000; });
        decoderFails.push({ at: now, key: (lastDash ? lastDash.family + "/" + (lastDash.capId || "") : "") + "/" + fileTokenOf(v && v.urls && v.urls[0]) });
        if (decoderFails.length <= 20) {
            log("解码器那一侧的失败，第 " + decoderFails.length + " 次（" + what + "）" + (decoderDead() ? " —— 换了文件也一样，像是这台电视的解码器没反应" : ""));
        }
    }
    function pictureMoved() {
        if (++movedTicks >= 10 && decoderFails.length) { decoderFails = []; }
    }
    function decoderDead() {
        var now = new Date().getTime(), keys = {}, kinds = 0, n = 0;
        decoderFails.forEach(function (f) {
            if (now - f.at >= 1800000) { return; }
            n++;
            if (!keys[f.key]) { keys[f.key] = true; kinds++; }
        });
        return n >= 3 && kinds >= 2;
    }

    /* The discriminating experiment the DASH path never had. Progressive
     * failures have had one since 08-02 — `probe: … xhr=403|206` — and it
     * settled arguments that had already cost several deploys. A DASH stall
     * had nothing: 「没有字节到达」 is equally consistent with the CDN refusing
     * this client, with a connection that hangs open and delivers nothing, and
     * with bytes arriving fine while the player sits on them. Those three want
     * opposite fixes, and 2026-08-09 was spent guessing between them.
     *
     * One small range of the representation that is stalling, asked plainly.
     * 128KB, once per rescue — next to the segment traffic it interrupts, it
     * is noise, and the rate limiter is watched closely enough elsewhere. */
    /* Where the segment index of the video stream now playing ends, when it has
     * nothing past `at` (+1 s) and its last segment ends within 3 s of `at`;
     * 0 when it runs on or cannot be read (Shaka's manifest, variant and
     * SegmentIndex find/get/getEndTime are exported names in the compiled
     * build). */
    function videoIndexEnd(at) {
        if (!shakaPlayer) { return 0; }
        try {
            var tracks = shakaPlayer.getVariantTracks() || [], vid = null, i;
            for (i = 0; i < tracks.length; i++) { if (tracks[i].active) { vid = tracks[i].videoId; break; } }
            if (vid === null || vid === undefined) { return 0; }
            var vars = (shakaPlayer.getManifest() || {}).variants || [], idx = null;
            for (i = 0; i < vars.length; i++) {
                if (vars[i].video && vars[i].video.id === vid) { idx = vars[i].video.segmentIndex; break; }
            }
            if (!idx || typeof idx.find !== "function" || idx.find(at + 1) !== null) { return 0; }
            var pos = idx.find(Math.max(0, at - 0.5));
            var ref = pos !== null && pos !== undefined ? idx.get(pos) : null;
            var end = ref && ref.getEndTime ? ref.getEndTime() : 0;
            return end > 0 && end - at < 3 ? end : 0;
        } catch (e) { return 0; }
    }
    function clock(sec) {
        var s = Math.floor(sec || 0), m = Math.floor(s / 60);
        s = s % 60;
        if (m < 60) { return m + ":" + ("0" + s).slice(-2); }
        return Math.floor(m / 60) + ":" + ("0" + (m % 60)).slice(-2) + ":" + ("0" + s).slice(-2);
    }
    /* The video index stops early (watchdogTick). One other file first —
     * avc1, a different transcode — in case only this one is short; the same
     * again, or nothing to switch to, and the exit says where the picture
     * ends: no ladder, no restart, no durl (app.js). */
    var shortTried = "";   /* the family that was short this video; reset() clears it */
    function shortVideo(cut, dur, at) {
        var fam = (lastDash && lastDash.family) || "?";
        var line = "视频这一路（" + fam + "）的分段索引只到 " + cut.toFixed(1) + "s（" + clock(cut) + "），标的时长 " +
                   dur.toFixed(1) + "s（" + clock(dur) + "），播放头停在 " + at.toFixed(1) + "s、没有在取的分段";
        if (!shortTried && lastDash && fam !== "avc1") {
            shortTried = fam;
            log(line + " —— 换 avc1（另一份文件）看看是不是只有这一份短");
            playDashWithShaka(lastDash.dash, Math.round(at * 1000), true, "avc1", lastDash.capId);
            return;
        }
        log(line + (shortTried ? "（" + shortTried + " 也一样）" : "") + " —— B 站那边的文件就到这儿，不再重建");
        emit("error", "画面只到 " + clock(cut) + "（标的时长 " + clock(dur) + "）");
    }

    function probeStalledStream() {
        if (!lastDash) { return; }
        var reps = (lastDash.dash && lastDash.dash.video) || [];
        var rep = null, i;
        for (i = 0; i < reps.length; i++) {
            if (String(reps[i].codecs || "").split(".")[0] === lastDash.family) { rep = reps[i]; break; }
        }
        rep = rep || reps[0];
        var url = rep && ((rep.urls && rep.urls[0]) || rep.baseUrl);
        if (!url) { return; }
        /* After a token swap the player asks with the strong url; asking with
         * the web one answered 403 three times on 10-20 16:38 and read as the
         * file being refused, which it was not. */
        if (tokenSwap && tokenSwap[swapPathOf(url)]) { url = tokenSwap[swapPathOf(url)][0]; }
        /* At the stalled position, NOT at byte zero. The first version asked
         * for bytes 0-131071 and came back 206 in 95ms, which proved only that
         * the host, the token and the UA are fine — the head of a file is
         * always warm at the edge. What stalls is a range nineteen minutes in,
         * and this CDN's documented failure is precisely the range its edge has
         * never cached: thirty times slower when it answers at all, connection
         * cut when it does not. A probe that cannot tell those apart from a
         * healthy file is not an experiment, it is decoration.
         *
         * Offset from bandwidth × time — the representation is CBR-ish enough
         * for this to land in the right neighbourhood, which is all it needs. */
        var v = el("html5-video");
        var at = v.currentTime || 0;
        var off = Math.floor((rep.bandwidth || 1000000) / 8 * at);
        var t0 = new Date().getTime();
        /* Snapshot both before the async callback. lastDash is nulled by reset()
         * when a session tears down, and the probe's onload arriving after that
         * threw an uncaught TypeError on lastDash.family — harmless (onerror
         * caught it) but noisy, and 2026-08-11 it landed right in the middle of
         * the strong-token retry. rep.id likewise. */
        var probeFam = lastDash.family, probeId = rep.id;
        try {
            var xhr = new XMLHttpRequest();
            xhr.open("GET", url, true);
            xhr.responseType = "arraybuffer";
            xhr.timeout = 10000;
            xhr.setRequestHeader("Range", "bytes=" + off + "-" + (off + 131071));
            xhr.onload = function () {
                var n = (xhr.response && xhr.response.byteLength) || 0;
                log("判别探测 xhr=" + xhr.status + " " + n + "B" +
                    (n && n < 131072 ? "（要 131072B，短了——半截响应）" : "") + " " +
                    (new Date().getTime() - t0) + "ms 偏移=" + Math.round(off / 1048576) +
                    "MB(" + Math.round(at) + "s) 主机=" + hostOf(url) +
                    " 档=" + probeId + " " + probeFam);
            };
            xhr.onerror = function () {
                log("判别探测 xhr=连接失败 " + (new Date().getTime() - t0) +
                    "ms 主机=" + hostOf(url));
            };
            xhr.ontimeout = function () {
                log("判别探测 xhr=十秒无响应（连接吊着不给字节）偏移=" +
                    Math.round(off / 1048576) + "MB(" + Math.round(at) + "s) 主机=" + hostOf(url));
            };
            xhr.send();
        } catch (e) {}
    }

    /* Which protocol this set actually speaks to the CDN, measured instead of
     * assumed.
     *
     * CLAUDE.md has carried 「MSE 走同代 Chromium 栈，大概率也是 h2（未在设备上
     * 证实）」 for a fortnight, and a great deal rides on it: over HTTP/1.1 the
     * six-connections-per-host cap turns one buffering goal into a completely
     * different shape of burst than the web player's single multiplexed
     * connection makes — and 「单发 206、成串的没下文」 is exactly what the
     * difference would look like from here. A constraint carrying that much
     * weight has to prove itself; that rule is the most expensive one this
     * repository has.
     *
     * Nothing extra goes on the wire: the entries are already there, left by the
     * segment requests themselves. The catch is that `nextHopProtocol` is one of
     * the fields a cross-origin response withholds unless it sends
     * Timing-Allow-Origin, and an empty string means *that*, not HTTP/1.1. The
     * line separates the two, because 「看不到」 and 「是 1.1」 want opposite next
     * steps — one needs a different experiment, the other needs the buffering
     * config rethought. */
    function transportSummary() {
        try {
            if (!window.performance || !performance.getEntriesByType) {
                return "没有 performance API";
            }
            var all = performance.getEntriesByType("resource");
            var byHost = {}, order = [], blind = 0, seenAny = 0;
            for (var i = 0; i < all.length; i++) {
                var name = all[i].name || "";
                if (name.indexOf("bilivideo") < 0 && name.indexOf("akamaized") < 0 &&
                    name.indexOf("bilibili") < 0) { continue; }
                seenAny++;
                var host = hostOf(name);
                var p = all[i].nextHopProtocol;
                if (!p) { blind++; p = "?"; }
                if (!byHost[host]) { byHost[host] = {}; order.push(host); }
                byHost[host][p] = (byHost[host][p] || 0) + 1;
            }
            if (!seenAny) { return "还没有 CDN 请求可看"; }
            /* Cleared after every read, so each line covers the window since the
             * last one rather than the whole session. The buffer stops accepting
             * entries at 250 and nothing else here clears it — every card
             * thumbnail counts against that, and 我的 now paints up to a hundred
             * of them, so a set that has browsed for a few minutes would have a
             * buffer full of cover art and none of the segment requests that are
             * actually stalling. A 「卡住时」 tally that is really a tally of
             * startup cannot be compared with 「健康时」, which is the only reason
             * both lines exist. */
            try { performance.clearResourceTimings(); } catch (e2) {}
            var out = [];
            for (var h = 0; h < order.length; h++) {
                var protos = byHost[order[h]], parts = [];
                for (var k in protos) {
                    if (protos.hasOwnProperty(k)) { parts.push(k + "×" + protos[k]); }
                }
                out.push(order[h] + "=" + parts.join(","));
            }
            return out.join(" ") +
                   (blind ? "（其中 " + blind + " 条问不到协议：跨域响应没给 " +
                            "Timing-Allow-Origin，「?」不等于 1.1）" : "");
        } catch (e) { return "问不出来：" + (e && e.message); }
    }

    /* One line per playback, well after the start burst so there is something to
     * count, and again inside the stall diagnostic — the interesting comparison
     * is healthy traffic against traffic that has just stopped arriving. */
    var transportTold = false, transportToldAt = 0, shapeProbedStall = false;
    function tellTransport(when) {
        log("传输 " + when + " " + transportSummary());
    }

    /* The url of the representation currently being played, for probes. */
    function currentStreamUrl() {
        if (!lastDash) { return ""; }
        var reps = (lastDash.dash && lastDash.dash.video) || [];
        var rep = null;
        for (var i = 0; i < reps.length; i++) {
            if (String(reps[i].codecs || "").split(".")[0] === lastDash.family) { rep = reps[i]; break; }
        }
        rep = rep || reps[0];
        return (rep && ((rep.urls && rep.urls[0]) || rep.baseUrl)) || "";
    }

    /* What `nextHopProtocol` refused to say, asked a way the CDN cannot withhold.
     *
     * HTTP/1.1 caps a browser at six connections per host: fire eight requests
     * at once and the last two cannot even start until two of the first six
     * finish, so their completion times land in a second wave. HTTP/2 carries
     * all eight down one connection and they finish together. The shape of the
     * finish times is the answer, and it needs no cooperation from the server.
     *
     * Eight kilobytes total, once per app launch. That is genuinely nothing next
     * to one segment — but it is still a burst at a CDN whose limiter is keyed
     * on exactly that, so it is one shot, deliberately tiny, and never repeated
     * while an incident is running. */
    function probeTransportShape(tag) {
        var url = currentStreamUrl();
        if (!url) { return; }
        var N = 8, t0 = new Date().getTime(), done = 0, rows = [], codes = {};
        function finish(k, s0, code) {
            var now = new Date().getTime();
            rows.push({ k: k, start: s0 - t0, dur: now - s0 });
            codes[code] = (codes[code] || 0) + 1;
            if (++done < N) { return; }

            /* Start and duration kept apart, because the first version of this
             * probe could not tell them apart and read its own dispatch cost as
             * the network's shape: eight `send()` calls run one after another on
             * this set's main thread, so timing everything from one t0 draws a
             * staircase whatever the transport does. What separates the two:
             * over HTTP/1.1 the seventh and eighth requests cannot start until
             * two of the first six finish, so their *durations* run long while
             * their start offsets stay small; a slow dispatch loop staggers the
             * *starts* and leaves the durations alike. */
            rows.sort(function (a, b) { return a.start - b.start; });
            var starts = [], durs = [], sorted = [];
            for (var i = 0; i < rows.length; i++) {
                starts.push(rows[i].start); durs.push(rows[i].dur); sorted.push(rows[i].dur);
            }
            sorted.sort(function (a, b) { return a - b; });
            var medDur = sorted[3] || 1;
            var spread = starts[7] - starts[0];

            /* Three shapes, and the first reading of this probe had a rule for
             * only two of them — so it printed 「像多路复用」 at a set of numbers
             * that plainly queued (33,52,73,98,…, one every 21ms). A classifier
             * with no case for what actually happened does not fall silent, it
             * lies. The cases, stated so a fourth shape is visible as unclassified
             * rather than forced into one of these:
             *   - six-connection cap: six alike, the last two roughly doubled
             *   - single file: durations climbing by a near-constant step
             *   - genuinely parallel: all eight alike
             * The numbers are printed either way; the verdict is a reading of
             * them, and it says when it has none. */
            /* Averages, and a gentler multiplier than the first version's
             * 1.8×+30ms — which was calibrated so tightly that the textbook
             * six-connection shape (six at 100ms, two at 200ms) fell *through*
             * it and printed 「不属于已知三种」. A rule that cannot fire for the
             * signature it was written to catch is the same failure as having no
             * rule: it reads later as 「从没见过 h1.1」 rather than 「规则漏了」. */
            var firstSix = 0, lastTwo = 0, q;
            for (q = 0; q < 6; q++) { firstSix += durs[q]; }
            for (q = 6; q < 8; q++) { lastTwo += durs[q]; }
            firstSix /= 6; lastTwo /= 2;
            var lateTwo = lastTwo > firstSix * 1.5 + 20;
            var steps = [], stepSum = 0, s;
            for (s = 1; s < sorted.length; s++) {
                steps.push(sorted[s] - sorted[s - 1]);
                stepSum += sorted[s] - sorted[s - 1];
            }
            var stepAvg = stepSum / steps.length, even = 0;
            for (s = 0; s < steps.length; s++) {
                if (steps[s] > stepAvg * 0.5 && steps[s] < stepAvg * 2) { even++; }
            }
            var serial = stepAvg > 8 && even >= steps.length - 1;
            var flat = (sorted[7] - sorted[0]) < medDur * 0.4;

            var verdict = serial
                ? "耗时逐个递增约 " + Math.round(stepAvg) + "ms 一档 —— 响应是排着队一个接一个回来的，不是并行"
                : lateTwo
                    ? "第 7、8 个耗时明显翻倍 —— 像 HTTP/1.1 的六连接上限"
                    : flat
                        ? "八个耗时齐平 —— 真并行"
                        : "形状不属于已知三种（六连接上限 / 严格排队 / 真并行），别硬套";
            var codeList = [];
            for (var c in codes) { if (codes.hasOwnProperty(c)) { codeList.push(c + "×" + codes[c]); } }
            log("传输形状" + (tag ? "（" + tag + "）" : "") + " 8 并发×1KB" +
                " 发出(ms)=" + starts.join(",") + "（相差 " + spread + "ms，排除本机发送开销）" +
                " 各自耗时(ms)=" + durs.join(",") +
                " 状态=" + codeList.join(",") + " → " + verdict);
        }
        for (var j = 0; j < N; j++) {
            (function (k) {
                var s0 = new Date().getTime();
                try {
                    var xhr = new XMLHttpRequest();
                    xhr.open("GET", url, true);
                    xhr.responseType = "arraybuffer";
                    xhr.timeout = 8000;
                    /* Distinct offsets: identical requests can be coalesced, and
                     * a coalesced set would fake the multiplexed answer. */
                    xhr.setRequestHeader("Range", "bytes=" + (k * 4096) + "-" + (k * 4096 + 1023));
                    xhr.onload = function () { finish(k, s0, xhr.status); };
                    xhr.onerror = function () { finish(k, s0, "失败"); };
                    xhr.ontimeout = function () { finish(k, s0, "超时"); };
                    xhr.send();
                } catch (e) { finish(k, s0, "抛异常"); }
            })(j);
        }
    }

    /* The playhead has been observed jumping backwards — 1021s to 14s once,
     * 383s to 358s later — with nobody touching the remote, and the jump is
     * what destroys the resume point: `Resume.record` files anything under
     * thirty seconds as "nothing worth resuming" and writes the stored position
     * away. It could not be chased because `waiting` fires for a seek exactly as
     * it does for a stall, so every one of these was logged as 卡住 while
     * Shaka's own bufferingTime sat unchanged — the one number that said no
     * stall had happened at all.
     *
     * So: seeks get their own line, and it says who asked. A seek this code
     * issued and a seek the player performed on its own are the same event to
     * the element, and telling them apart is the entire question. */
    var lastAppSeekAt = 0;
    var lastAppSeekTo = 0;
    var lastTickSec = 0;      /* playhead as of the last timeupdate — the "from" */

    var appSeeks = 0;      /* for app.js's account of a playback: a wait after a seek is the seek's */
    function noteAppSeek(targetMs) {
        appSeeks++;
        lastAppSeekAt = new Date().getTime();
        lastAppSeekTo = targetMs;
    }

    var respBeforeLoad = 0;
    /* Shaka owns the element from load() until it resolves, and seeks to its
     * own start time on the way — a seek made in that window was overwritten
     * by it. Kept here and applied once the load is done. */
    var loadPending = false, pendingSeekMs = -1;
    var listIgnored = 0;   /* per video: times the bad-file list was ignored to build at all */
    /* Playback speed, kept across videos for this app run: a lecture series at
     * 1.5x should not need setting on every episode. Not across restarts —
     * a speed nobody remembers choosing is a fault from the sofa. */
    var playRate = 1;
    var heldRate = 0; /* hold-OK override for this video; never the viewer's choice */
    var rateStale = false; /* released while paused: Shaka still runs the boost */

    function releaseHoldRate() {
        if (!heldRate) { return; }
        var before = heldRate;
        heldRate = 0;
        if (before === playRate) { return; }
        /* trickPlay resumes a paused/ended element, and teardown must never
         * restart a finished video: the element's next `playing` re-applies
         * the chosen rate, however it resumes (a new load starts Shaka at 1
         * and applies the chosen rate itself). */
        var v = el("html5-video");
        if (mode === "mse" && (v.paused || v.ended)) { rateStale = true; return; }
        applyRate();
    }

    function cancelHoldRate(reason) {
        releaseHoldRate();
        onEvent("holdcancel", reason); /* also cancels an OK still short of the threshold */
    }

    /* The viewer's choice as this route plays it: 1.5x on AVPlay is 1x. */
    function chosenRate() {
        return (mode === "avplay" && playRate !== Math.round(playRate)) ? 1 : playRate;
    }

    function canHoldRate() {
        var v = el("html5-video");
        return mode === "mse" && !userPaused && !loadPending && !swapPending &&
            !v.paused && !v.ended && !!shakaPlayer && !shakaPlayer.isBuffering();
    }
    /* Through Shaka, not the element: its PlayRateController drops the rate to
     * 0 while buffering and restores its own idea of it afterwards, so a
     * playbackRate written behind its back reverts at the first stall. */
    function applyRate() {
        rateStale = false;
        var rate = heldRate || playRate;
        if (mode === "mse" && shakaPlayer) {
            try {
                if (rate === 1) { shakaPlayer.cancelTrickPlay(); }
                else { shakaPlayer.trickPlay(rate, false); }
                return true;
            } catch (e) { log("倍速设不上（" + e.message + "）"); return false; }
        }
        if (mode === "avplay") {
            /* AVPlay takes whole numbers only. */
            if (playRate !== Math.round(playRate)) { return false; }
            try { webapis.avplay.setSpeed(playRate); return true; }
            catch (e2) { log("AVPlay 倍速设不上（" + e2.message + "）"); return false; }
        }
        return false;
    }
    var segSentAt = {};

    function startTiming() {
        marks = { t0: new Date().getTime() };
        markOrder = [];
        respBeforeLoad = 0;
        segSentAt = {};
        transportTold = false;   /* one transport line per video, not per seek */
        resetSegTraffic();
    }

    function mark(name) {
        if (!marks || marks[name] !== undefined) { return; }
        marks[name] = new Date().getTime() - marks.t0;
        markOrder.push(name);
    }

    function timings() {
        if (!marks) { return ""; }
        var out = [];
        for (var i = 0; i < markOrder.length; i++) {
            /* respN sits just before loaded, where it happened. */
            if (markOrder[i] === "loaded" && marks.respN !== undefined) {
                out.push("respN=" + marks.respN + "ms(" + respBeforeLoad + "个)");
            }
            if (markOrder[i] === "playing" && marks.media1in !== undefined) {
                out.push("媒体1=" + marks.media1out + "→" + marks.media1in + "ms(" +
                         (marks.media1in - marks.media1out) + "ms," + marks.media1kb + "KB)");
            }
            out.push(markOrder[i] + "=" + marks[markOrder[i]] + "ms");
        }
        return out.join(" ");
    }

    /* Bound once. Attaching these inside playMse left one live set of handlers
     * per video played, so by the fifth clip every tick fired five times. */
    var mediaBound = false;
    function bindMediaElement() {
        if (mediaBound) { return; }
        mediaBound = true;
        var v = el("html5-video");
        v.addEventListener("timeupdate", function () {
            if (mode !== "mse") { return; }
            /* A load with a start position ticks t=0 before the initial seek
             * lands, and a failing rebuild ticks it on every attempt. Letting
             * that tick through wrote 0 into lastTime, lastKnownPosition and
             * Resume — which is how the 2026-08-12 wake-up restarted a
             * 32-minute position 「从 0:00 起」 and wiped the stored resume
             * point on the way. A zero on a session that started elsewhere is
             * noise, not a position. */
            if (!v.currentTime && lastDash && lastDash.startMs > 1000) { return; }
            /* Where the seek before landed, on the way to where the viewer
             * asked to be: the bar is already there. */
            if (seekNext >= 0) { return; }
            lastTime = v.currentTime * 1000;
            haveTime = true;   /* past the filter above, so this zero is a real one */
            /* Kept separate from `lastTime`, which seekBy/seekTo also write —
             * this one has to survive as the position *before* a seek. */
            lastTickSec = v.currentTime;

            /* The retry ladder is spent per video and never refilled, so one bad
             * patch two minutes in left the remaining twenty-eight with no way
             * out of the next one. This only fires on real progress —
             * `timeupdate` does not tick while the picture is frozen — so a
             * minute of actual playback is what buys the budget back. */
            if (decodeRecoveries && lastDecodeFailAt &&
                    new Date().getTime() - lastDecodeFailAt > 60000) {
                decodeRecoveries = 0;
                incidentHangs = 0;
            }
            /* The same for netRescue's waits, from the last one's start and
             * never during one. */
            if (netWaits && !netWait && new Date().getTime() - netWaitAt > 60000) { netWaits = 0; }
            /* Sixty seconds of real playback after an incident proves the
             * family that survived it. Keyed on its own marker rather than on
             * the decode budget: the incident that made this feature worth
             * building — 19:56 on 08-09, three hvc1 tiers 403'd one after
             * another until the family ran out and av01 took over — never
             * touched the decode ladder at all, so hanging the lesson off
             * `decodeRecoveries` recorded the bad files and lost the answer. */
            if (incidentAt && new Date().getTime() - incidentAt > 60000) {
                incidentAt = 0;
                /* Not av01: on this SoC it has turned the picture green and,
                 * 10-20 16:40, kept the sound going over a frozen picture — a
                 * minute of clock is no proof the picture survived, and the
                 * lesson would open the video on it next time. */
                if (mode === "mse" && lastDash && lastDash.family === "av01") {
                    log("这条路是 av01，稳定播了一分钟也不记成教训（它在这块芯片上绿过屏、卡死过画面）");
                } else if (mode === "mse" && lastDash) {
                    stashLesson({ f: lastDash.family });
                    log("这条路稳定播了一分钟，记为本视频的教训（" + lastDash.family + "）");
                }
            }
            if (criticalRetries && lastCriticalAt &&
                    new Date().getTime() - lastCriticalAt > 60000) {
                criticalRetries = 0;
            }
            emit("time", { position: lastTime, duration: duration });
        });

        /* Fires after currentTime has already moved, so `lastTickSec` is still
         * the position it moved away from. */
        v.addEventListener("seeked", function () {
            if (seekNext >= 0) { seekNow("上一次落完了"); }
        });
        v.addEventListener("seeking", function () {
            if (mode !== "mse") { return; }
            /* Matched by time OR by target. Time alone mislabelled at least one
             * seek: when the main thread is busy rebuffering, the gap between
             * the keypress and the element's `seeking` event can exceed any
             * reasonable window, and a remote-control seek gets logged as
             * 「播放器自己」 — the one attribution this line exists to rule out.
             * The 19:54 "player jumped back 31.4s on its own" sample had
             * exactly the remote's step size; it was almost certainly this.
             * Landing within 1.5s of the last target the remote asked for is
             * the stronger signal, honoured for ten seconds. */
            var now = new Date().getTime();
            /* Both watchdog watermarks mean "further than anything seen so
             * far", and a seek makes that meaningless. Jumping back leaves the
             * playhead and the buffered edge below marks taken before the jump,
             * so neither can advance again until playback has climbed all the
             * way back — minutes, during which a perfectly healthy picture reads
             * as no progress at all and the recovery ladder starts pulling it
             * apart. Restart both from here; the position is discontinuous, so
             * everything measured against the old one is void. */
            watchdogSeen = -1;
            watchdogPos = -1;
            watchdogAt = now;
            var sinceApp = now - lastAppSeekAt;
            var byApp = sinceApp < 1500 ||
                (sinceApp < 10000 &&
                 Math.abs(v.currentTime * 1000 - lastAppSeekTo) < 1500);
            var extra = "";
            if (shakaPlayer) {
                try {
                    var r = shakaPlayer.seekRange();
                    extra = " 可跳转区间=" + r.start.toFixed(1) + "…" + r.end.toFixed(1) + "s";
                } catch (e) {}
            }
            /* A player-initiated jump is Shaka stepping over what it sees as a
             * gap. 2026-09-28 every old upload started 「0.0s → 2.1s」 —
             * two seconds of the opening skipped — and the combined
             * v.buffered cannot say which track the gap is in. Shaka's own
             * per-track ranges can. */
            if (!byApp && shakaPlayer) {
                try {
                    var bi = shakaPlayer.getBufferedInfo();
                    var fmtR = function (rs) {
                        return (rs || []).map(function (x) {
                            return x.start.toFixed(2) + "–" + x.end.toFixed(1);
                        }).join(",") || "空";
                    };
                    extra += " 视频缓冲=" + fmtR(bi.video) + " 音频缓冲=" + fmtR(bi.audio);
                } catch (e) {}
            }
            log("跳转 " + lastTickSec.toFixed(1) + "s → " + v.currentTime.toFixed(1) + "s" +
                " 发起=" + (byApp ? "遥控器(目标 " + (lastAppSeekTo / 1000).toFixed(1) + "s)"
                                  : "播放器自己") +
                extra + " 时长=" + (v.duration || 0).toFixed(1) + "s");
        });
        v.addEventListener("playing", function () {
            if (mode !== "mse") { return; }
            /* Resumed without resume() (the platform, after a hide): the boost
             * released while paused must not come back with it. */
            if (rateStale) { applyRate(); }
            stopStallWatch();
            mark("playing");
            emit("playing", { duration: duration });
            /* Fifteen seconds in: past the start burst, so the count is of
             * steady-state segment traffic rather than of the manifest and two
             * init segments. Once per video — `playing` fires again after every
             * seek, and this answer does not change within a session. */
            if (!transportTold) {
                transportTold = true;
                setTimeout(function () {
                    if (mode !== "mse") { return; }
                    tellTransport("播放中");
                    /* The healthy-time shape probe used to fire here, once per
                     * app run. Its question was settled 08-16 (the queueing is
                     * contention with the player, not a property of the link —
                     * CLAUDE.md 传输形状), so it was eight CDN requests per
                     * launch buying an answer already written down. The stalled
                     * one stays: that is the half still worth sampling. */
                }, 15000);
            }
        });
        v.addEventListener("waiting", function () {
            if (mode !== "mse") { return; }
            emit("buffering", true);

            /* Throttled only on the way in: a stall flaps, and one opening line
             * per flap buries the run it belongs to. Once the watch is running
             * the timer sets the cadence. */
            var now = new Date().getTime();
            if (stallTimer || now - lastStallAt < 5000) { return; }
            lastStallAt = now;
            startStallWatch();
        });
        v.addEventListener("canplay", function () {
            if (mode !== "mse") { return; }
            emit("buffering", false);
            stopStallWatch();
        });
        v.addEventListener("ended", function () {
            if (mode !== "mse") { return; }
            if (shortEnd) { log("自测：元素自己的 ended 不算（假装文件比标的时长短 " + shortEnd + " 秒）"); return; }
            emit("ended");
        });
        v.addEventListener("error", function () {
            if (mode !== "mse") { return; }
            var code = v.error ? v.error.code : 0;
            /* 3 is MEDIA_ERR_DECODE — the same failure the demuxer reports, seen
             * from the element instead of from Shaka. Whichever arrives first
             * gets one shot at H.264; `lastDash.retried` stops the other from
             * taking a second. */
            if (code === 3 && recoverFromDecodeFailure("video element error 3")) { return; }
            /* A code-less error milliseconds after a decode reload is the old
             * element being torn down, not a new fault. Unswallowed it raced
             * the ladder: 19:52:15 on 2026-08-03 it preempted the avc1 rung
             * with an hev1 in-place restart, burned the restart budget on an
             * echo, and the exit that followed was blamed on a video that had
             * never been given its second codec. */
            if (!code && new Date().getTime() - lastDecodeFailAt < 3000) {
                log("媒体元素无码错误紧跟在解码重载之后，当作同一事件忽略");
                return;
            }
            if (lastDash) { noteDecoderFail("媒体元素出错 " + (code || "?")); }
            emit("error", "video element error " + (code || "?"));
        });
    }

    function ensureObject() {
        if (obj) { return obj; }
        obj = document.createElement("object");
        obj.type = "application/avplayer";
        obj.id = "avplayer";
        /* AVPlay renders into the object's laid-out box, not the rect passed to
         * setDisplayRect. Leave the size off and the video lands in a ~300x150
         * corner while setDisplayRect quietly reports success. */
        obj.style.position = "absolute";
        obj.style.left = viewport.x + "px";
        obj.style.top = viewport.y + "px";
        obj.style.width = viewport.w + "px";
        obj.style.height = viewport.h + "px";
        el("video-stage").appendChild(obj);
        return obj;
    }

    var lastUnload = null;   /* {at, ms}: when the last Shaka unload started and how long it took — for 返回到网格 */
    /* An AVPlay session left by 返回 is closed late (10-22): stop()+close() were
     * ~310–330 ms of that press on this set — every exit from a progressive
     * video, every live room on a set that plays live through AVPlay — and the
     * screen behind waited for them. Paused and hidden at once, closed once the
     * screen behind has had its frames; the next session to start, of either
     * kind, settles it first, so two players never hold the decoder. */
    var lateAv = null, AV_LATE_CLOSE = 600;
    function settleLateAv() {
        if (!lateAv) { return; }
        var node = lateAv.node;
        clearTimeout(lateAv.timer);
        lateAv = null;
        try { webapis.avplay.stop(); } catch (e) {}
        try { webapis.avplay.close(); } catch (e) {}
        if (node.parentNode) { node.parentNode.removeChild(node); }
    }

    /* late: called as Player.stop (the viewer leaving), not as the start of a new session. */
    function reset(late) {
        cancelHoldRate("reset");
        uhdLeft();
        rateStale = false;
        liveErrDone();
        mseGeneration++;
        avGeneration++;
        loadPending = false;
        pendingSeekMs = -1;
        dropNextSeek();
        seekDeadSince = 0;
        seekAgains = 0;
        listIgnored = 0;

        /* Only when AVPlay was actually used. `obj` is created by
         * `ensureObject()` on that path and nowhere else, so a null one means
         * there is nothing native to tear down — and `stop()` and `close()` are
         * not free when there is nothing to stop: they measured **570ms**
         * together on this set, sitting between the playurl answer and the
         * manifest, on every DASH start. That is most of a second of black
         * screen spent closing a player that was never opened. Found by
         * splitting the `到画面` line with a `teardown` mark rather than by
         * guessing, which is the only reason it was ever visible. */
        settleLateAv();
        if (obj && late === true) {
            try { webapis.avplay.pause(); } catch (e) {}
            try { obj.style.visibility = "hidden"; } catch (e) {}
            lateAv = { node: obj, timer: setTimeout(settleLateAv, AV_LATE_CLOSE) };
            obj = null;
        } else if (obj) {
            try { webapis.avplay.stop(); } catch (e) {}
            try { webapis.avplay.close(); } catch (e) {}
            if (obj.parentNode) { obj.parentNode.removeChild(obj); }
            obj = null;
        }

        var v = el("html5-video");

        /* unload(), not destroy(): the player is kept for the next video, and
         * unloading is what cancels every in-flight segment request and frees
         * the SourceBuffers. Leaving requests to be garbage collected left them
         * holding connections, which is the fault that made fast-forwarding a
         * few times break playback for good.
         *
         * It is asynchronous, and the element belongs to it while it runs —
         * clearing src here fought it, and the next load started before the
         * previous teardown had finished. Both are serialised through shakaOp
         * instead. */
        if (shakaPlayer) {
            try { v.autoplay = false; } catch (e) {}
            var tu = new Date().getTime();
            shakaOp = shakaOp.then(function () {
                return shakaPlayer ? shakaPlayer.unload() : null;
            }).then(function () {
                lastUnload = { at: tu, ms: new Date().getTime() - tu };
            })["catch"](function () {});
        } else {
            try { v.pause(); v.removeAttribute("src"); v.load(); } catch (e) {}
        }
        v.className = "hidden";
        mode = null;
        duration = 0;
        lastTime = 0;
        haveTime = false;
        tokenSwap = null;
        tokenSwapFor = null;
        swapPending = 0;
        swapGen++;
        /* Belongs to the video being torn down. Left behind, a decode failure on
         * the next one would replay the previous one's manifest, and the retry
         * budget would already be spent before it started. */
        lastDash = null;
        decodeRecoveries = 0;
        incidentHangs = 0;
        netWait = 0;
        netWaits = 0;
        shortTried = "";
        incidentAt = 0;
        lastDecodeFailAt = 0;
        lastDecodeHandled = false;
        criticalRetries = 0;
        lastCriticalAt = 0;
        triedAv01 = false;
        triedAvc1Rung = false;
        /* The "from" of the first 跳转 line belongs to this video, not the
         * last one — stale, it reads as a cross-video jump that never happened. */
        lastTickSec = 0;
        userPaused = false;
        stopWatchdog();
        stopStallWatch(true);
    }

    /* ---------------- AVPlay ---------------- */

    /* opts.bufferSec (live only): how much AVPlay buffers before it starts and
     * before it resumes. Left at its default, HLS-fMP4 原画 sat 6–9.5 s
     * buffering after prepare on this set (10-22), and the stall watchdog read
     * one 10 s start as a dead stream. */
    function playAvplay(url, startMs, opts) {
        mode = "avplay";
        var gen = ++avGeneration;
        ensureObject();
        try { webapis.avplay.close(); } catch (e) {}
        try { webapis.avplay.open(url); }
        catch (e) { emit("error", "open failed: " + e.message); return; }

        try { webapis.avplay.setDisplayMethod("PLAYER_DISPLAY_MODE_LETTER_BOX"); } catch (e) {}
        webapis.avplay.setDisplayRect(viewport.x, viewport.y, viewport.w, viewport.h);
        try { webapis.avplay.setStreamingProperty("USER_AGENT", USER_AGENT); } catch (e) {}
        if (opts && opts.bufferSec) {
            try {
                webapis.avplay.setBufferingParam("PLAYER_BUFFER_FOR_PLAY", "PLAYER_BUFFER_SIZE_IN_SECOND", opts.bufferSec);
                webapis.avplay.setBufferingParam("PLAYER_BUFFER_FOR_RESUME", "PLAYER_BUFFER_SIZE_IN_SECOND", opts.bufferSec);
            } catch (e) { log("AVPlay 不认 setBufferingParam（" + (e && (e.name || e.message)) + "），用它默认的缓冲"); }
        }
        /* No COOKIE property, on purpose (2026-09-07). Stream urls are
         * pre-signed and AVPlay needs no session to fetch them — CLAUDE.md has
         * said so since the "AVPlay 看不到 cookie jar" assumption was debunked
         * — yet this used to hand SESSDATA, bili_jct and DedeUserID to every
         * host the progressive path opened, including the plain http:// mirror
         * twins that the rotation reaches after a couple of failures: the
         * account's credentials, in cleartext, to Akamai and to PCDN nodes.
         * The official web player never does that either — its cookies are
         * scoped to .bilibili.com and the CDN hosts are on other domains.
         * (The earlier lesson here still stands the other way round: an
         * *empty* COOKIE property breaks every request. Not setting it at all
         * is the state the spike measured progressive playback in.) */

        /* setListener registers on the avplay singleton and close() does not
         * detach it, so a torn-down session's onerror or onstreamcompleted lands
         * in whatever is playing now — ending or erroring a video that is
         * perfectly fine. The spike learned this; the client had forgotten it. */
        function live() { return gen === avGeneration && mode === "avplay"; }

        webapis.avplay.setListener({
            onbufferingstart: function () { if (live()) { emit("buffering", true); } },
            onbufferingcomplete: function () { if (live()) { emit("buffering", false); } },
            oncurrentplaytime: function (ms2) {
                if (!live()) { return; }
                lastTime = ms2;
                emit("time", { position: ms2, duration: duration });
            },
            onstreamcompleted: function () { if (live()) { emit("ended"); } },
            onerror: function (err) { if (live()) { emit("error", String(err)); } }
        });

        webapis.avplay.prepareAsync(function () {
            if (!live()) { return; }
            try { duration = webapis.avplay.getDuration(); } catch (e) { duration = 0; }
            if (startMs) { try { webapis.avplay.seekTo(startMs); } catch (e) {} }
            if (!userPaused) { webapis.avplay.play(); }
            if (playRate !== 1) { applyRate(); }
            if (opts && opts.live) { log("AVPlay 的流：" + avplayStreams()); }
            mark("playing");
            emit("playing", { duration: duration });
        }, function (err) {
            if (live()) { emit("error", "prepare failed: " + err); }
        });
    }

    /* What AVPlay found in a live stream, once prepared: on AVPlay a clock
     * that moves is all the selftest can see, and a picture is a video
     * track with a size. 「视频 H264 1920x1080 · 音频 AAC」. */
    function avplayStreams() {
        var out = [];
        try {
            var tracks = webapis.avplay.getCurrentStreamInfo() || [];
            for (var i = 0; i < tracks.length; i++) {
                var x = {};
                try { x = JSON.parse(tracks[i].extra_info || "{}"); } catch (e) {}
                var t = tracks[i].type;
                out.push((t === "VIDEO" ? "视频 " : t === "AUDIO" ? "音频 " : t + " ") + (x.fourCC || "?") +
                         (t === "VIDEO" ? " " + (x.Width || "?") + "x" + (x.Height || "?") : ""));
            }
        } catch (e) { return "读不出：" + (e && (e.name || e.message)); }
        return out.join(" · ") || "一路都没有";
    }

    /* ---------------- MSE ---------------- */

    /* Built once and kept. Constructing a player and attaching it to the element
     * measured at about seven hundred milliseconds, and paying that on every
     * video is seven hundred milliseconds of black screen for nothing — Shaka is
     * designed to be loaded and unloaded, not rebuilt. */
    /* Shaka arrives after the first screen, not before it (2026-09-28): its
     * 677 KB took 322ms of the 756ms to onload, parsed ahead of a picker or a
     * home feed that has no use for it. It is injected on first need — the
     * prewarm 1.2s after boot, normally while the viewer is still choosing
     * whose feed to see, or the first DASH start if that comes sooner. */
    var shakaScript = { state: "none", waiters: [] };   /* none | loading | ok | failed */
    function withShakaScript(cb) {
        if (typeof shaka !== "undefined" && shaka.Player) { shakaScript.state = "ok"; cb(true); return; }
        if (shakaScript.state === "failed") { cb(false); return; }
        shakaScript.waiters.push(cb);
        if (shakaScript.state === "loading") { return; }
        shakaScript.state = "loading";
        window.__beforeShaka = new Date().getTime();
        var tag = document.createElement("script");
        tag.src = "vendor/shaka-player.compiled.js";
        function settle(ok) {
            window.__afterShaka = new Date().getTime();
            shakaScript.state = ok ? "ok" : "failed";
            if (!ok) { log("Shaka 脚本加载失败"); }
            var w = shakaScript.waiters; shakaScript.waiters = [];
            for (var i = 0; i < w.length; i++) { w[i](ok); }
        }
        tag.onload = function () { settle(typeof shaka !== "undefined" && !!shaka.Player); };
        tag.onerror = function () { settle(false); };
        document.body.appendChild(tag);
    }

    function ensureShaka() {
        if (shakaPlayer) { return shakaPlayer; }
        if (typeof shaka === "undefined" || !shaka.Player) { return null; }

        shaka.polyfill.installAll();
        if (!shaka.Player.isBrowserSupported()) { return null; }

        var player = new shaka.Player();
        player.attach(el("html5-video"));
        var cfg = shakaConfig();
        player.configure(cfg);
        try { openUhd(player); } catch (eU) { log("4K 那道问询没做成：" + (eU && eU.message)); }
        /* Once per run, right after engine:/account:. A config experiment whose
         * arms cannot be told apart in the log afterwards is unreadable — every
         * session stamps which knobs it ran with, from the object actually
         * handed to the player, so this line cannot drift from the truth. */
        log("shaka 配置 bufferingGoal=" + cfg.streaming.bufferingGoal +
            "s rebufferingGoal=" + cfg.streaming.rebufferingGoal +
            "s bufferBehind=" + cfg.streaming.bufferBehind + "s");

        /* Registered once. They act on whatever is playing now, which is what
         * a long-lived player means — there is no generation to check because
         * there is only ever one session. */
        /* What Shaka read out of a live playlist, before it filters by what the
         * engine can play: 10-23 a room here failed four times with 4032 (no
         * variant this browser supports) and nothing said what the variants
         * were. Kept for the failure line, not logged on success. */
        player.addEventListener("manifestparsed", function () {
            if (mode !== "live") { return; }
            liveSeen = "";
            try {
                liveSeen = (player.getManifest().variants || []).map(function (va) {
                    var vs = va.video, au = va.audio, out = [];
                    if (vs) {
                        out.push((vs.mimeType || "?") + " " + (vs.codecs || "?") + " " + (vs.width || "?") + "x" + (vs.height || "?") +
                                 (vs.frameRate ? "@" + Math.round(vs.frameRate * 100) / 100 : "") +
                                 (vs.hdr ? " " + vs.hdr : "") + (vs.encrypted ? " 加密" : ""));
                    }
                    if (au && au !== vs) {
                        out.push((au.mimeType || "?") + " " + (au.codecs || "?") + (au.channelsCount ? " " + au.channelsCount + "ch" : "") +
                                 (au.audioSamplingRate ? " " + au.audioSamplingRate + "Hz" : "") + (au.encrypted ? " 加密" : ""));
                    }
                    return out.join(" + ") + (va.bandwidth ? " " + Math.round(va.bandwidth / 1000) + "kbps" : "");
                }).join("；") || "没有一路";
            } catch (e) { liveSeen = "读不出：" + (e && e.message); }
        });
        player.addEventListener("error", function (e) {
            var err = e && e.detail;
            /* An error from a load that is no longer the current one — reset()
             * moved mseGeneration, or the next load has not started because the
             * previous unload is still running — belongs to a session app.js
             * has already left. So do LOAD_INTERRUPTED (7000) and
             * OBJECT_DESTROYED (7003) whenever they come: they are what
             * unload() and a superseding load() raise by definition. Logged,
             * never emitted. */
            var teardown = !!(err && err.category === 7 && (err.code === 7000 || err.code === 7003));
            if (shakaLoadGen !== mseGeneration || teardown) {
                if (staleErrors++ < 3) {
                    log("shaka " + describeShakaError(err) + " 来自" +
                        (shakaLoadGen !== mseGeneration ? "已经拆掉（或还没开始）的那次加载" : "拆播放器本身") + "，丢弃");
                }
                return;
            }
            /* 直播 has none of the on-demand machinery below — no manifest of
             * ours, no files to drop. A recoverable error is Shaka retrying;
             * a critical one goes to app.js, which fetches a fresh address. */
            if (mode === "live") {
                if (err && err.severity === 2) { emit("error", "直播：shaka " + describeShakaError(err)); }
                else { liveHiccup(err); }
                return;
            }
            /* A network error on a manifest past its deadline is expiry, not
             * refusal — a film longer than two hours, or a long pause. Read as
             * refusal it blacklisted both hosts and wrote a six-hour "web
             * token refused" lesson, so every entry to that video for the
             * rest of the evening paid the strong-token start (~7s, not ~2.5).
             * Hand it to the same refetch the rebuild path already uses. */
            if (err && err.category === 1 && lastDash &&
                    manifestStale(lastDash.dash, new Date().getTime())) {
                log("网络错误发生在清单签名到期之后（code=" + err.code +
                    "），按过期处理，不记坏主机/坏文件/强令牌教训");
                emit("error", "清单已过期");
                return;
            }
            /* A request that got no answer at all, given up on by Shaka: not a
             * refusal, whatever the ladder below would make of it (netRescue).
             * The recoverable ones are left to Shaka's own retry, as before. */
            if (netFailure(err) && err.severity === 2 && lastDash) {
                if (netWait && netWait === mseGeneration) { log("等网络期间又来一个 " + netWhat(err) + "，先不动"); return; }
                netRescue(err, "播放中", function () {
                    log("网络回来了，接着取流（原来的编码、画质、位置）");
                    try { player.retryStreaming(); } catch (e2) {}
                }, function () {
                    lastCriticalAt = new Date().getTime();
                    if (criticalRetries < 1) {
                        criticalRetries++;
                        log("先试一次重取");
                        try { player.retryStreaming(); } catch (e3) {}
                        return;
                    }
                    var label = "网络卡住（视频服务器连不上：" + netWhat(err) + "）";
                    if (!recoverFromDecodeFailure(netWhat(err), label)) {
                        emit("error", label + "，重载阶梯用尽");
                    }
                });
                return;
            }
            /* B: the first web-token 403 with a picture up swaps the token in
             * place; nothing is blacklisted, because neither the host nor the
             * file was at fault. While the mint is out, further 403s are the
             * same refusal arriving for other segments and are left alone. */
            var is403 = !!(err && err.category === 1 && err.code === 1001 && err.data &&
                           (err.data[1] === 403 || err.data[1] === 401));
            if (is403 && swapPending) {
                if (!swapQuiet++) { log("换令牌期间又来一个 403（" + hostOf(err.data[0]) + "），先不动"); }
                return;
            }
            if (is403 && canSwapToken() && strongMintable()) { startTokenSwap(err); return; }
            if (is403 && refusedOnFailover(err)) { return; }
            noteBadHost(err);
            /* A critical 403 usually names one *file*, not one host — the
             * 15:54 incident: hev1-720p answered 403 on every host while its
             * 1080p sibling played fine, the in-place restart rebuilt the
             * same manifest, and ABR dipped into the same mine on every
             * recovery until the budget ran out. Excise the representation
             * and rebuild from where the viewer is; chooseVideos re-runs, and
             * a family that just lost its top tier fails the baseline check
             * so the build falls to the next family on its own. `prefer` is
             * deliberately not pinned: the re-pick must be free to leave the
             * family whose file died. */
            if (err && err.severity === 2 && err.category === 1 && lastDash) {
                var badTok = noteBadFile(err);
                /* The first web-token 403 goes straight to the app endpoint —
                 * before dropping even one file. Each dropped file is another
                 * 403 request into this CDN's per-IP limiter, and by the third
                 * the strong token's own sidx reads are throttled, which is
                 * exactly why it kept arriving with 4 tiers of 12 (2026-08-11).
                 * offerStrongToken's guard (badFiles non-empty) is satisfied the
                 * instant noteBadFile records this one. It rebuilds from lastTime
                 * inside app.js; a strong manifest or a video with no aid falls
                 * through to the per-file drop below. */
                if (badTok && offerStrongToken()) { return; }
                if (badTok && droppable(lastDash.dash, badTok)) {
                    var fromTok = (haveTime ? lastTime : (lastDash.startMs || 0));
                    log("文件 " + badTok + " 被 403（" + hostOf(err.data[0]) + "），从清单剔除，从 " +
                        Math.round(fromTok / 1000) + "s 原地重建");
                    emit("status", "网络不顺，正在自动重试…");
                    incidentAt = new Date().getTime();
                    playDashWithShaka(lastDash.dash, fromTok, true, null, lastDash.capId);
                    return;
                }
                /* A 403 on an *audio* file. The representation cannot be
                 * dropped — audio has one family, and a manifest without sound
                 * is not a recovery — but the file exists on the other mirror,
                 * and Shaka will not fail over on 403 by itself. Rotate and
                 * rebuild, once per file: 2026-08-11 20:57 the soundtrack
                 * (30280) was refused by cosov twice in four seconds and the
                 * only path left was the critical-retry exit, while akam had
                 * never been asked. */
                var aTok = fileTokenOf(err.data && err.data[0]);
                if (aTok && !isVideoToken(lastDash.dash, aTok) && !audioRotated[aTok]) {
                    audioRotated[aTok] = true;
                    var aLead = rotateMirrors(lastDash.dash);
                    var fromA = (haveTime ? lastTime : (lastDash.startMs || 0));
                    /* Named as what came back: 12-04 a 1002 (no answer at all)
                     * was logged here as 「被 403」 — netRescue takes those now,
                     * but a 404 or a 5xx still passes this way. */
                    log("音轨 " + aTok + " " + (err.code === 1001 && err.data ? "被拒（HTTP " + err.data[1] + "）" : "出错（code=" + err.code + "）") + "，换镜像" +
                        (aLead ? "（改从 " + aLead + " 出发）" : "") +
                        "，从 " + Math.round(fromA / 1000) + "s 原地重建");
                    emit("status", "网络不顺，正在自动重试…");
                    incidentAt = new Date().getTime();
                    playDashWithShaka(lastDash.dash, fromA, true,
                                      lastDash.family, lastDash.capId);
                    return;
                }
            }
            /* A *critical* media error is the decoder refusing the stream, not
             * a blip on the wire. retryStreaming() re-fetches bytes that will be
             * refused for the same reason the moment they arrive; the answer to
             * a codec this set claimed and then could not decode is H.264. */
            if (err && err.category === 3 && err.severity === 2 &&
                    recoverFromDecodeFailure(describeShakaError(err))) {
                return;
            }
            /* Only what Shaka itself calls recoverable gets retried in silence.
             * severity 2 is CRITICAL — the player has given up — and sending
             * that through retryStreaming() meant a failure it had already
             * abandoned was answered with a line reading 「可恢复错误…重试取流」
             * and then nothing at all: no toast, no way back, a black screen
             * whose last log line claimed a retry was under way. `emit("error")`
             * was unreachable for categories 1 and 3, so a network or media
             * failure could never reach the viewer by any path.
             *
             * Not what bit tonight — every 1002 measured came in at severity 1
             * and did recover, by dropping a tier — but a fault with no way to
             * announce itself is the shape of every expensive bug in this
             * codebase. */
            if (err && err.severity !== 2 &&
                    (err.category === 1 || err.category === 3)) {
                /* A 403 Shaka labels RECOVERABLE is not worth its retry when
                 * the manifest is a web one: the retry feeds the 403 error
                 * page into the demuxer, the element reports error 3, and a
                 * *token* problem then walks the codec/tier ladder as a fake
                 * decode failure — both 2026-08-12 incidents opened exactly
                 * this way (cosov refusing the soundtrack), and the 12:53
                 * replay ground through six rebuilds and forty seconds before
                 * reaching the strong token that then played instantly. The
                 * root cause is the token, not the segment
                 * (docs/播放流令牌-app端点根治.md), so the first web-token 403
                 * escalates now. On a strong manifest, or once per manifest,
                 * offerStrongToken declines and the retry runs as before. */
                if (err.code === 1001 && err.data &&
                        (err.data[1] === 403 || err.data[1] === 401) &&
                        offerStrongToken(true)) {
                    return;
                }
                log("shaka 可恢复错误 " + describeShakaError(err) + "，重试取流");
                try { player.retryStreaming(); } catch (e2) {}
                return;
            }

            /* CRITICAL, but not fatal on the first showing. Every stall measured
             * on this link came back on its own — the CDN cuts a connection, the
             * player retries, the tier drops, the picture returns half a minute
             * later. Bailing out on the first critical error would have thrown
             * the viewer back to the grid in the middle of exactly that, which
             * is worse than the wait it replaces.
             *
             * So: one silent retry, then speak. What must not happen is the
             * old shape, where category 1 and 3 were retried in silence forever
             * and `emit("error")` below was unreachable code — no toast, no way
             * back, a black screen whose last log line claimed a retry was under
             * way. Once is patience; twice is a fault, and a fault the viewer is
             * never told about is the most expensive kind in this codebase. */
            if (err && err.severity === 2 &&
                    (err.category === 1 || err.category === 3)) {
                lastCriticalAt = new Date().getTime();
                criticalRetries++;
                if (criticalRetries <= 1) {
                    log("shaka 严重错误 " + describeShakaError(err) + "，先试一次重取");
                    try { player.retryStreaming(); } catch (e2) {}
                    return;
                }
                emit("error", "shaka 严重错误反复出现 " + describeShakaError(err));
                return;
            }
            emit("error", "shaka error " + describeShakaError(err));
        });

        /* The playhead came to another tier. The element cannot be asked: on
         * the reference set videoHeight goes on saying 2160 when 1080P follows
         * 4K in one buffer. */
        player.addEventListener("mediaqualitychanged", function (e) {
            var q = e && e.mediaQuality;
            if (q && q.height && q.contentType !== "audio") { onScreen = Math.min(q.width || q.height, q.height); }
        });

        player.addEventListener("adaptation", function (e) {
            var t = currentVideoTrack(player);
            if (!t) { return; }
            var was = e && e.oldTrack;
            log("画质切到 " + t.width + "x" + t.height +
                " (" + Math.round((t.videoBandwidth || t.bandwidth) / 1000) + " kbps)" +
                (mode === "mse" && was && loweredBy && t.bandwidth < was.bandwidth ? "：" + loweredBy : ""));
            emit("quality", { id: t.originalVideoId || t.id, width: t.width, height: t.height });
        });

        /* What Shaka actually asked for, and what actually came back. Days of
         * this file have asserted that a decode error is a cut connection in
         * disguise — a truncated segment reaching the demuxer — and the claim
         * was never measured. 2026-08-09 21:03 measured the neighbourhood
         * instead (a plain range at the stalled offset returned its full 128KB)
         * and the demuxer still said 「stream parsing failed」, which the
         * truncation story does not explain. This closes the gap: the byte
         * range of the last segment request, against the length of its
         * response. Requested 1.2MB and got 2MB-capped or short → truncation,
         * as claimed. Requested and received the same → the bytes were whole
         * and the fault is in what we asked for (our own SegmentBase offsets)
         * or in the decoder. Two answers, opposite fixes; no way to tell them
         * apart without this.
         *
         * Both halves have to come from the *same* response, and until
         * 2026-08-15 they did not: one global slot held the last request's range
         * while the response filter wrote the next body's length into it, so
         * with video and audio in flight together the audio body was measured
         * against the video range. That is where 「要 36599B 收到 1021139B」 came
         * from — read on the day as the CDN answering with bytes nobody asked
         * for, and used to explain a decode error. It was this instrument
         * misreading itself. The response's own `content-range` settles it with
         * nothing to pair up: it states the range actually served, and the body
         * is right there beside it. The request filter stays only for responses
         * that carry no content-range (a 200 answering a range request — itself
         * worth seeing). */
        try {
            var RT = shaka.net.NetworkingEngine.RequestType;
            var ne = player.getNetworkingEngine();
            ne.registerRequestFilter(function (type, request) {
                if (type !== RT.SEGMENT) { return; }
                /* B: a file the strong manifest also names goes out under its
                 * signature — the whole candidate list, mirrors included. */
                if (tokenSwap) {
                    for (var ti = 0; ti < request.uris.length; ti++) {
                        var to = tokenSwap[swapPathOf(request.uris[ti])];
                        if (to) { request.uris = to.slice(); break; }
                    }
                } else if (fake403 && marks && marks.loaded !== undefined) {
                    fake403 = 0;
                    request.uris = request.uris.map(function (u) {
                        return String(u).replace(/([?&]upsig=)[^&]*/, "$1" + "0000000000000000");
                    });
                    log("自测：把这个分段请求的签名改坏了，等 CDN 拒绝");
                } else if (fakeFailover && request.uris.length > 1 && marks && marks.loaded !== undefined) {
                    fakeFailover = 0;
                    request.uris = [String(request.uris[0]).replace(/^[a-z]+:\/\/[^\/]+/i, "http://127.0.0.1:9"),
                                    String(request.uris[1]).replace(/([?&]upsig=)[^&]*/, "$1" + "0000000000000000")];
                    log("自测：排头镜像换成连不上的地址、下一台改坏签名，等 Shaka 换过去被拒");
                }
                /* A host that refused a file under this manifest's token is not
                 * asked for it again while another host is listed — see
                 * refusedOnFailover. */
                var refused = lastDash && lastDash.dash && lastDash.dash.refused;
                if (refused && request.uris.length > 1) {
                    var rTok = fileTokenOf(request.uris[0]);
                    var keep = request.uris.filter(function (u) { return !refused[hostOf(u) + " " + rTok]; });
                    if (keep.length) { request.uris = keep; }
                }
                /* Send time per (file, range start), so the first media
                 * segment can be paired with its own request — see media1. */
                if (marks && marks.manifest !== undefined && marks.media1in === undefined) {
                    var hq = (request.headers && (request.headers.Range || request.headers.range)) || "";
                    var mq = /bytes=(\d+)-/.exec(String(hq));
                    if (mq) { segSentAt[String(request.uris && request.uris[0]).split("?")[0] + "@" + mq[1]] = new Date().getTime(); }
                }
                var h = (request.headers && (request.headers.Range || request.headers.range)) || "";
                lastAskedRange = String(h);
                segStarted++;
                segLastStart = new Date().getTime();
                /* Splits `loaded`, which was two seconds with nothing inside it:
                 * req1→resp1 is the first trip to the CDN — connection set-up
                 * included when it is cold — and resp1→loaded is everything
                 * after. The card-dwell prewarm in app.js is judged on this gap. */
                /* Only once this start's manifest exists: a request still in
                 * flight from the manifest being torn down (a rebuild's clock
                 * starts before its teardown) was being stamped req1=20ms. */
                if (marks && marks.manifest !== undefined) { mark("req1"); }
                if (held.length) { heldFor(request, String(h)); }
            });
            ne.registerResponseFilter(function (type, response) {
                if (type !== RT.SEGMENT) { return; }
                /* The first segment answered after load() settled is media:
                 * init and index are what load() waits for. Typing it by
                 * AdvancedRequestType lied on its first sample — Shaka files
                 * the SegmentBase index under MEDIA_SEGMENT, and an 8-hour
                 * upload's 68 KB index was reported as the first segment. */
                /* And big enough to be one: the second sample's "first media
                 * segment" was a 1 KB init of the other track arriving after
                 * load() settled. A 5s segment is tens of KB even for audio. */
                var bytes1 = (response.data && response.data.byteLength) || 0;
                if (marks && marks.loaded !== undefined && marks.media1in === undefined &&
                        bytes1 >= 32768) {
                    var cr1 = (response.headers || {})["content-range"] || "";
                    var m1 = /bytes\s+(\d+)-/.exec(String(cr1));
                    var sent = m1 ? segSentAt[String(response.uri || "").split("?")[0] + "@" + m1[1]] : 0;
                    var nowR = new Date().getTime();
                    marks.media1in = nowR - marks.t0;
                    marks.media1out = sent ? sent - marks.t0 : marks.media1in;
                    marks.media1kb = Math.round(bytes1 / 1024);
                    segSentAt = {};
                }
                segFinished++;
                segLastFinish = new Date().getTime();
                /* Not for the torn-down manifest's stragglers — see req1. */
                if (marks && marks.req1 !== undefined) { mark("resp1"); }
                /* resp1 alone lied on its first evening: 58ms, and loaded
                 * still 1.15s later — the slow one was a later request (the
                 * audio file, or an index). The last response before load()
                 * settles, and how many there were, say where that went. */
                if (marks && marks.req1 !== undefined && marks.loaded === undefined) {
                    marks.respN = segLastFinish - marks.t0;
                    respBeforeLoad++;
                }
                var hs = response.headers || {};
                var cr = hs["content-range"] || hs["Content-Range"] || "";
                var m = /bytes\s+(\d+)-(\d+)/.exec(String(cr));
                var got = (response.data && response.data.byteLength) || 0;
                if (m) {
                    lastSegReq = { range: "bytes=" + m[1] + "-" + m[2],
                                   want: Number(m[2]) - Number(m[1]) + 1,
                                   got: got, uri: response.uri || "", ranged: true };
                    return;
                }
                var q = /bytes=(\d+)-(\d+)/.exec(lastAskedRange);
                lastSegReq = { range: lastAskedRange + "（响应没给 content-range）",
                               want: q ? (Number(q[2]) - Number(q[1]) + 1) : 0,
                               got: got, uri: response.uri || "", ranged: false };
            });
        } catch (e) { log("段级仪表装不上：" + e.message); }

        shakaPlayer = player;
        return player;
    }

    /* ---------------- a tier is not given up over a full buffer (2027-01-02, #26) ----------------
     * 「4K 會突然掉幀至 1080，甚至 720」, on a gigabit line. Shaka's choice of tier
     * reads the speed of the last few seconds and nothing else: the lower of
     * two averages that half forget in two and in five seconds, the wait for a
     * slow first byte counted as download. Two uploads show what that does —
     * 56 Mbit/s against a 5.5 Mbit/s 4K file, no stop, no error, and 720P for
     * ten seconds (jjbrfcwf); 29 against 2.8 with 83 seconds in the buffer, and
     * 1080P for ten seconds (wpjh7gm6) — speed and buffer as last written down,
     * two and three minutes before.
     *
     * So its choice stands, except that a lower tier waits until what is in
     * the buffer runs down to twenty seconds (half the goal, where that is
     * less): a slow patch passes unseen, a slow link steps down as before, some
     * ten seconds later. Seconds of viewing: at 2x the same buffer is half as
     * long. Not when the tier itself is gone from the list — Shaka benching a
     * stream whose segments fail is no opinion about speed. After a seek the
     * buffer is empty and the speed decides, as it always has. Measured on a
     * desk: docs/播放与CDN.md 「缓冲还满着就降画质」. */
    var HOLD_TIER_S = 20;
    var holdAhead = HOLD_TIER_S;       /* playDashWithShaka: this video's, from its buffer goal */
    var loweredBy = "";                /* why the tier last went down, for the log and app.js's summary */
    var holdToldAt = 0;
    var onScreen = 0;                  /* short side of the tier under the playhead; 0: not known yet */
    function tierKeeper() {
        var abr = new shaka.abr.SimpleAbrManager();
        var choose = abr.chooseVariant, setVariants = abr.setVariants, stop = abr.stop;
        var list = [], last = null;
        abr.setVariants = function (variants) { list = variants || []; return setVariants.call(abr, variants); };
        abr.stop = function () { last = null; return stop.call(abr); };
        abr.chooseVariant = function () {
            var next = choose.apply(abr, arguments);
            if (mode === "mse" && last && next && next.bandwidth < last.bandwidth) {
                var v = el("html5-video"), ahead = bufferedAhead(v) / Math.max(1, v.playbackRate || 1);
                var speed = "网速估 " + Math.round(abr.getBandwidthEstimate() / 1000) + "kbps，前方缓冲 " + ahead.toFixed(0) + "s";
                if (list.indexOf(last) < 0) {
                    loweredBy = "原来那档暂时取不到，" + speed;
                } else if (ahead >= holdAhead) {
                    var now = new Date().getTime();
                    if (now - holdToldAt > 60000) {
                        holdToldAt = now;
                        log("画质先不降：" + speed + "，原来那档要 " + Math.round(last.bandwidth / 1000) + "kbps");
                    }
                    return last;
                } else {
                    loweredBy = speed;
                }
            }
            last = next;
            return next;
        };
        return abr;
    }

    function shakaConfig() {
        return {
                abrFactory: tierKeeper,
                /* Adaptation on, capped by the manifest itself — Mpd.build only
                 * writes tiers at or below Settings.qnCap(). This is what makes a
                 * deep seek into a long upload survivable: the CDN has never
                 * cached the middle of a four gigabyte file, and dropping a tier
                 * beats waiting on bytes that have to come from the origin. */
                abr: {
                    enabled: true,
                    /* Shaka's own default is deliberately pessimistic, so the
                     * first video started at 720p and switched up a second
                     * later — a whole segment fetched and thrown away before
                     * the picture appeared. This link measured at 14 Mbit;
                     * six is a conservative reading of that and still starts
                     * at 1080p. After the first video the player's own estimate
                     * has taken over, which is another reason it is kept
                     * between videos rather than rebuilt. */
                    defaultBandwidthEstimate: 6000000
                },
                /* Flat, short retries. An exponential backoff sounds prudent and
                 * is not — the thing being waited out is usually one dropped
                 * connection, and seconds of frozen picture cost more than one
                 * more request. */
                manifest: {
                    retryParameters: { maxAttempts: 3, baseDelay: 150, backoffFactor: 1, timeout: 15000 }
                },
            streaming: {
                /* Spread over roughly ten seconds rather than one and a half.
                 * What is being ridden out is this CDN refusing a burst from one
                 * address and then recovering on its own — measured turning away
                 * even single sequential requests for a while after a couple of
                 * dozen rapid ones. Six attempts inside a second and a half all
                 * land within that window and all fail, and the video is
                 * declared unplayable when it is merely unlucky. */
                /* connectionTimeout and stallTimeout are the 2026-08-15 finding,
                 * and they are set here to fire *before* our own watchdog.
                 *
                 * What was measured that evening, with the segment counters that
                 * had just been added: at every stall, `发出=176 回来=169 在飞=7`
                 * — six or seven requests out and never answered, nothing new
                 * sent for twelve seconds, while a plain XHR to the same host at
                 * the same offset returned 206 in 93ms. So the host was alive and
                 * the bytes were there; what was dead were the connections
                 * already open, hanging without ever erroring (this platform
                 * reports a cut connection as a normal end). Six is not a
                 * coincidence: it is HTTP/1.1's per-host limit, so the hung
                 * requests were holding the whole pool and nothing else could
                 * even start.
                 *
                 * Shaka is built for this — fail the request, back off, retry,
                 * move down the BaseURL list — but its own defaults are
                 * connectionTimeout 10s / stallTimeout 5s, and our watchdog tore
                 * the player down at 10s. It never once got to try. The rebuild
                 * then queued a fresh burst into the same exhausted pool, which
                 * is the loop the viewer sees as a stutter every ten seconds.
                 *
                 * 6s and 5s leave room for a failure and one retry (6 + 0.6 +
                 * whatever the second attempt needs) inside the watchdog's 14s.
                 * The three numbers are keyed to each other — change one and
                 * check the others.
                 *
                 * connectionTimeout is the risky one and 6s is a compromise, not
                 * a measurement: it bounds time to *first byte*, and this CDN's
                 * documented worst case is a range its edge has never cached,
                 * which goes back to origin and is thirty times slower when it
                 * answers at all. A first version of this set it to 5s purely
                 * from the arithmetic above without checking it against that.
                 * Healthy time-to-first-byte here measures 68–467ms, so 6s is
                 * two orders of margin for the normal case; if deep seeks into
                 * long uploads start failing where they used to merely take a
                 * while, **this is the number to raise**, and Shaka moving down
                 * the BaseURL list on failure is part of why failing fast is not
                 * obviously worse than waiting. stallTimeout stays at Shaka's
                 * own 5s: a cold range is slow to start, not slow between
                 * chunks, so that one is not the cold-range risk. */
                retryParameters: { maxAttempts: 7, baseDelay: 600, backoffFactor: 1.6,
                                   fuzzFactor: 0.5, timeout: 20000,
                                   connectionTimeout: 6000, stallTimeout: 5000 },
                /* Both numbers are the official web player's, measured off it
                 * on 2026-08-03 and adopted on 08-09. The rule they follow:
                 * where the web player's behaviour is known, match it — it is
                 * the reference implementation, running against the same CDN
                 * with the same account, and it does not stutter.
                 *
                 * What this replaces: `bufferingGoal: 30`, an experiment from
                 * 08-02 testing "our own read-ahead is what trips the CDN's
                 * per-IP burst limiter". That hypothesis never proved itself
                 * and the reference refutes it — the web player fills ~72s and
                 * fires 34 requests in the ten seconds after a seek without
                 * being throttled. Thirty seconds of headroom is simply less
                 * room to ride out a cold patch, and cold patches are what
                 * 08-09 was made of.
                 *
                 * bufferBehind comes down at the same time, also to match
                 * (the web player trims at 20-38s). Together the set buffers
                 * *less* in total than before — 72+30 against 30+120 — while
                 * more than doubling what stands between a stalled range and
                 * a frozen picture. */
                bufferingGoal: 72,
                /* One second, not two. This is how much has to be in hand
                 * before the picture is allowed to start, and it was measured
                 * costing two seconds of black screen after the load had
                 * already finished. The web player starts on ~4.5s after a
                 * deep seek and reaches a picture in 1.0s; same philosophy,
                 * and ours has measured well, so this one stays ours. */
                rebufferingGoal: 1,
                bufferBehind: 30,
                observeQualityChanges: true,      /* mediaqualitychanged, for shownHeight() */
                /* How long Shaka benches a stream whose segment requests keep
                 * failing, before poking it again. Measured with the default:
                 * a 1080p tier whose deep ranges this edge has never cached got
                 * poked every 60-90 seconds for eight minutes straight — seven
                 * cut connections (1002, empty status), each one a request fed
                 * to the per-IP limiter and an 800-char error line, while 720p
                 * played on underneath. Cold ranges stay cold until someone
                 * streams them; a minute-later retry buys nothing.
                 *
                 * Two minutes, not five: the bench is per-stream, not per-range,
                 * so after a seek into warm territory a longer bench would hold
                 * the picture at 720p even where 1080p serves fine. This knob
                 * exists in the vendored build — verified by grep before use. */
                maxDisabledTime: 120
            }
        };
    }

    /* The last DASH request, kept so a decode failure can be answered by
     * replaying it on H.264 without app.js having to hold the response.
     *
     * The avc1 net at the bottom of playDashWithShaka only catches a `load()`
     * that rejects. A codec probe that lied does not always fail that early:
     * this set accepted an H.265 stream, loaded it, played it, and then the
     * demuxer refused a sample —
     *   CHUNK_DEMUXER_ERROR_APPEND_FAILED: Failed to prepare video sample for decode
     * followed by media element error 3 — several seconds in, long after load
     * had resolved. `isTypeSupported` said yes to that stream. */
    var lastDash = null;      /* {dash, startMs, family} */
    var decodeRecoveries = 0; /* per video; reset() clears it */
    var incidentHangs = 0;    /* of those, watchdog stalls with requests hanging; cleared with it */
    /* Any rescue, whichever ladder ran it — the clock the lesson is measured
     * from. */
    var incidentAt = 0;
    var lastDecodeFailAt = 0;
    var lastDecodeHandled = false;
    var criticalRetries = 0;  /* per video; reset() clears it */
    var lastCriticalAt = 0;   /* refills criticalRetries the same way the
                               * decode ladder refills: a minute of real
                               * playback since the last one */

    /* Hosts that answered 401/403 during this video, kept so no rebuild leads
     * with one. Shaka treats those two statuses as CRITICAL and does *not*
     * advance to the next BaseURL the way it does for a cut connection —
     * measured 2026-08-03 evening: one video had akam truncating segments
     * *and* cosov answering 403, the decode-failure rotation put cosov in
     * front, and every reload died at load() before the codec ladder could
     * run. A 403 host is not "next in line", it is off the list until the
     * next video. Session-scoped on purpose: which mirror is dead varies per
     * video, and tonight proved it both ways within one hour. */
    /* One AV1 attempt per load session. AV1 sits last in the manifest's own
     * preference for a reason (nothing says this SoC decodes it in hardware),
     * but 2026-08-03 a video turned up whose hev1 and avc1 1080p files were
     * being starved by the CDN — 25-50 KB/s from the desktop, flat 403 for the
     * TV — while the av01 file served at full speed. The web player never
     * noticed the incident because av01 is its default. As a desperation rung
     * it outranks dropping to 720p; the 丢帧 counter in the stall lines is the
     * judge of whether the decode is actually holding up. */
    var triedAv01 = false;
    var triedAvc1Rung = false;   /* the H.264 rung, once per video, like triedAv01 */

    /* Builds the av01 manifest or says exactly why there is none — the rung
     * skipped silently once (20:34, P20 straight to 720p with av01 sitting
     * healthy on the CDN) and a silent skip and a missing feature read
     * identically from the sofa. */
    function tryAv01Manifest(dash, capId) {
        var m = Mpd.build(dash, capId || Settings.qnCap(), "av01");
        if (m) { return m; }
        var reps = 0, seg = 0, list = (dash && dash.video) || [];
        for (var i = 0; i < list.length; i++) {
            if (String(list[i].codecs || "").split(".")[0] === "av01") {
                reps++;
                if (list[i].segments) { seg++; }
            }
        }
        log("AV1 档不可用（av01 表示 " + reps + " 个、带段索引 " + seg +
            " 个；0 个是响应没给，非 0 是 isTypeSupported 拒绝或够不到 avc1 基线），跳过");
        return "";
    }

    /* The best tier strictly below `ceiling` that actually has a segment
     * index. The cap rung drops to this: a hardcoded 64 rebuilt the identical
     * manifest on uploads whose ladder already tops out at 64 — one wasted
     * load — and on the video that exposed it, the tier that actually served
     * was 32. */
    function tierBelow(dash, ceiling) {
        var best = 0, list = (dash && dash.video) || [];
        for (var i = 0; i < list.length; i++) {
            var id = list[i].id || 0;
            if (list[i].segments && id < ceiling && id > best) { best = id; }
        }
        return best;
    }

    var badHosts = {};
    /* Which video the blacklist belongs to. reset() must NOT clear it: the
     * in-place restart goes through Player.playDash → reset(), and clearing
     * there wiped the list mid-incident — 19:52 on 2026-08-03 the same cosov
     * had to be re-learned with a fresh 403 on every restart of the same
     * video. The list turns over when the *video* changes, detected from the
     * cid baked into the stream url path. */
    var badHostsScope = "";
    /* Files (representations), same scope and turnover as badHosts. A 403 is
     * usually aimed at one *file*, not one host — 2026-08-06 15:54: a video
     * whose hev1-720p file answered 403 everywhere while its 1080p sibling
     * played fine. Host-level blacklisting cannot express that. */
    var badFiles = {};

    /* Per-video lessons, persisted device-level and expiring. Re-entering a
     * sick video used to re-learn everything from scratch: on 08-09 the same
     * three starved files cost the same watchdog rounds on every entry — 40
     * seconds to a picture the previous entry had already found at av01.
     * The lesson (winning family, bad hosts, bad files, failed route) is
     * keyed by cid and expires after six hours: per-file weather flips
     * between evenings — 08-06 av01 was the disease and H.265 the cure,
     * 08-09 the exact mirror — so yesterday's lesson is not a fact, it is a
     * lie. That TTL is the design, not a nicety. */
    var LESSON_KEY = "bili.lessons.v1";
    var LESSON_TTL = 6 * 3600 * 1000;
    var LESSON_CAP = 100;
    var lessonFamily = "";   /* soft first-choice for the current video */
    var lastSegReq = null;   /* last segment response, measured against itself */
    var lastAskedRange = ""; /* only for responses that carry no content-range */

    /* Counts, not pairs. The question at a stall is whether the player is still
     * asking for bytes, and pairing requests to responses is what this file has
     * already got wrong once today — two counters and two timestamps answer it
     * with nothing to mismatch:
     *
     *   发出 == 回来, 最后一次发出在 12 秒前  → Shaka stopped asking. Nothing is
     *       hanging; the fault is on this side (the buffer logic, the index, the
     *       element) and tearing down to rebuild is the right response.
     *   发出 > 回来, 最后一次回来在 12 秒前   → a request went out and nothing came
     *       back. The connection is hanging, or the CDN is sitting on it — and the
     *       eight-way probe fired in the same breath says which.
     *
     * Those two want opposite fixes (rebuild at once vs back off and wait), and
     * this session has been arguing between them without the one measurement
     * that separates them. */
    var segStarted = 0, segFinished = 0, segLastStart = 0, segLastFinish = 0;

    /* Reset per session, or 「在飞」 is a lie that only ever grows. Every seek and
     * every adaptation switch aborts requests that are already out, and an
     * aborted request increments 发出 and never increments 回来 — so without
     * this, a viewer who scrubs three times gets 「在飞=7」 reported at the next
     * stall with nothing actually in flight, which reads as exactly the
     * diagnosis it is not. Caught in review the same evening the counter was
     * added, and it matters more than usual because this number is the evidence
     * behind the connectionTimeout change: the 08-15 18:31 sample survives it
     * (6→7→7→7 across three rebuilds, not 6→12→18, so those were the same hung
     * requests rather than accumulated debris) but that was luck, not design. */
    function resetSegTraffic() {
        segStarted = 0; segFinished = 0; segLastStart = 0; segLastFinish = 0;
        /* The evidence line too: at a first-load stall it otherwise describes
         * the previous video's last range as 「完整」, pointing the reader at
         * the decoder for a stall that never received a byte. */
        lastSegReq = null; lastAskedRange = "";
    }

    function segTraffic() {
        var now = new Date().getTime();
        return "分段请求 发出=" + segStarted + " 回来=" + segFinished +
               " 在飞=" + Math.max(0, segStarted - segFinished) +
               " 最后一次发出=" + (segLastStart ? ((now - segLastStart) / 1000).toFixed(1) + "s前" : "无") +
               " 最后一次回来=" + (segLastFinish ? ((now - segLastFinish) / 1000).toFixed(1) + "s前" : "无");
    }

    function readLessons() {
        var now = new Date().getTime(), keep = {}, k;
        try {
            var all = JSON.parse(localStorage.getItem(LESSON_KEY) || "{}");
            for (k in all) {
                if (all[k] && now - (all[k].t || 0) < LESSON_TTL) { keep[k] = all[k]; }
            }
        } catch (e) {}
        return keep;
    }

    function writeLessons(map) {
        var keys = [], k;
        for (k in map) { keys.push(k); }
        keys.sort(function (a, b) { return (map[a].t || 0) - (map[b].t || 0); });
        while (keys.length > LESSON_CAP) { delete map[keys.shift()]; }
        try { localStorage.setItem(LESSON_KEY, JSON.stringify(map)); } catch (e) {}
    }

    function objectKeys(o) { var out = [], k; for (k in o) { out.push(k); } return out; }

    /* Raise the "try the app endpoint's strong token" request, once per video,
     * when a web manifest has met a 403 this video. Returns true if it fired —
     * the caller must then stop (not drop a tier). app.js turns the error into a
     * playurlDashStrong call; its result comes back as a fresh manifest whose
     * `strong` flag stops this from firing again. A strong manifest drops tiers
     * as before.
     *
     * `known403` is the load-failure path passing its own 403 directly:
     * playDashWithShaka's catch never calls noteBadFile, so badFiles stays empty
     * there and the badFiles-only guard was a permanent no-op — which for a
     * reupload that 403s at load time (the headline target) meant the strong
     * token fired only after the whole family+tier ladder had flooded the
     * limiter. Either signal — a recorded bad file, or a 403 in hand — is
     * enough. */
    function offerStrongToken(known403) {
        if (strongEmitted) { return false; }
        /* `lastDash.dash.strong` — the flag lives on the playurl payload; the
         * old `lastDash.strong` read an undefined property and never fired. */
        if (lastDash && lastDash.dash && lastDash.dash.strong) { return false; }
        /* A 番剧 manifest has nothing to trade up to (api.js says why): its
         * 403s walk hosts, files and tiers the way a strong manifest's do. */
        if (lastDash && lastDash.dash && lastDash.dash.noStrong) { return false; }
        if (!known403 && !saw403) { return false; }
        strongEmitted = true;
        /* Once per *manifest object*, and remembered on the object: when the
         * strong fetch fails and app.js hands this very web manifest back to
         * walk the tier ladder, the re-arm below must not fire again for it —
         * it did, and the ladder's exit 「回到 web 端点压中低档」 never dropped
         * a tier, it re-asked for a strong token that had just failed. */
        if (lastDash && lastDash.dash) { lastDash.dash.strongTried = true; }
        log("web 令牌高档被 403 拒，压档前先试 app 端点强令牌");
        lastDecodeHandled = false;
        emit("error", "web 令牌 403，交给 app 端点强令牌");
        return true;
    }

    function stashLessonFor(scope, patch) {
        if (!scope) { return; }
        var map = readLessons();
        var l = map[scope] || {};
        if (scope === badHostsScope) {
            l.bh = objectKeys(badHosts);
            l.bf = objectKeys(badFiles);
        }
        if (patch && patch.f) { l.f = patch.f; }
        if (patch && patch.r) { l.r = patch.r; }
        /* `in`, not truthiness: writing 0 is how a lesson is withdrawn. */
        if (patch && ("s" in patch)) { l.s = patch.s; }
        l.t = new Date().getTime();
        map[scope] = l;
        writeLessons(map);
    }

    /* Snapshot what the current video has taught us — called from the same
     * places the in-memory maps learn, so store and session cannot drift. */
    function stashLesson(patch) { stashLessonFor(badHostsScope, patch); }

    function hostOf(u) { return String(u || "").split("/")[2] || ""; }

    function scopeOf(dash) {
        var v = dash && dash.video && dash.video[0];
        var u = (v && (v.baseUrl || (v.urls && v.urls[0]))) || "";
        var m = /upgcxcode\/\d+\/\d+\/(\d+)\//.exec(String(u));
        return m ? m[1] : String(u).split("?")[0];
    }

    /* Returns whether this call taught us something new. The immediate-rebuild
     * below keys on that, and nothing else bounds it: the once-per-session
     * flag it used at first was declared inside playDashWithShaka, so every
     * rebuild arrived with a fresh flag and a video whose files 403 on every
     * host rebuilt itself three times a second, forever — a spinner from the
     * sofa, hundreds of identical lines in the collector. */
    function noteBadHost(err) {
        if (!err || err.code !== 1001 || !err.data) { return false; }
        var status = err.data[1];
        if (status !== 403 && status !== 401) { return false; }
        saw403 = true;
        var h = hostOf(err.data[0]);
        if (h && !badHosts[h]) {
            /* When, so that once every host has refused, the one that refused
             * longest ago can lead again (preferGoodHosts). A lesson's hosts are
             * `true`: older than anything this session learned. */
            badHosts[h] = new Date().getTime();
            log("镜像 " + h + " 返回 " + status + "，这个视频内不再排在前面");
            stashLesson(null);
            return true;
        }
        /* Refused again: the newest refusal, so the next rung leads elsewhere.
         * Not news, so no immediate rebuild — that stays bounded by hosts. */
        if (h) { badHosts[h] = new Date().getTime(); }
        return false;
    }

    function fileTokenOf(u) {
        var path = String(u || "").split(/[?#]/)[0];
        var seg = path.split("/").pop();
        return /\.m4s$/.test(seg) ? seg : "";
    }

    /* Whether a file token names one of this manifest's *video* representations.
     *
     * lastSegReq records whichever stream asked last, and audio asks too. On
     * 2026-08-11 20:52 the parse-failure rung took that token at face value and
     * blacklisted the soundtrack: both audio representations were dropped within
     * twenty seconds, the manifest lost its audio, and the attempt still ended in
     * 有声退出 — the rung made the failure worse than the one it was added to
     * fix. Dropping a video tier leaves other tiers; dropping the audio leaves
     * nothing to play. */
    function isVideoToken(dash, tok) {
        var list = (dash && dash.video) || [];
        for (var i = 0; i < list.length; i++) {
            var u = (list[i].urls && list[i].urls[0]) || list[i].baseUrl;
            if (fileTokenOf(u) === tok) { return true; }
        }
        return false;
    }

    /* Same contract as noteBadHost: returns the newly learned file token, or
     * "" — and *newly learned* is what bounds the rebuild below, exactly the
     * lesson the host blacklist paid for. N poisoned files cost at most N
     * rebuilds per video. */
    function noteBadFile(err) {
        if (!err || err.code !== 1001 || !err.data) { return ""; }
        var status = err.data[1];
        if (status !== 403 && status !== 401) { return ""; }
        saw403 = true;
        var tok = fileTokenOf(err.data[0]);
        if (!tok || badFiles[tok]) { return ""; }
        /* Only what droppable() says can be left out. Recording an undroppable token
         * is a silent side effect: the entry does nothing except pollute the
         * lesson and make the next 403 on the same file unrecognisable as new —
         * 2026-08-11 20:52, the last remaining audio file was learned this way
         * and its second 403 fell straight through to the critical-retry exit.
         *
         * Droppable means: a video representation, or an audio representation
         * with a sibling left to carry the sound. The CDN discriminates
         * per-file on audio too (21:07: akam refused 30232 while cosov refused
         * 30280, and 30216 was healthy the whole time) — refusing to ever drop
         * audio just walks the refused file into the same exit via the retry
         * counter. The last audio file standing is the mirror-rotation rung's
         * job — see the caller. */
        if (lastDash && !isVideoToken(lastDash.dash, tok)) {
            var alist = (lastDash.dash && lastDash.dash.audio) || [];
            var mine = false;
            for (var ai = 0; ai < alist.length; ai++) {
                if (repToken(alist[ai]) === tok) { mine = true; break; }
            }
            if (!mine || unbannedSiblings(alist, tok) < 1) { return ""; }
        }
        badFiles[tok] = new Date().getTime();
        stashLesson(null);
        return tok;
    }

    /* One rotation per audio file per video: enough to reach the other mirror,
     * bounded so two hosts refusing the same file cannot spin a rebuild loop. */
    var audioRotated = {};

    /* Per video: has the "web token 403 → try the app endpoint's strong token"
     * request been raised yet. Raised once, before the first tier drop — the
     * app endpoint mints a token the CDN accepts where the web endpoint's is
     * refused, so restoring 1080p beats degrading to 480p. Reset per video with
     * the rest of the per-video state below. */
    var strongEmitted = false;
    /* Whether this video has actually met a 403/401. `badFiles` is not that:
     * the decode ladder fills it for parse failures and the lesson replay
     * pre-fills it on entry, and the strong-token rung used to fire on either
     * — logging a 403 nobody received and spending the aid+strong+sidx round
     * trip ahead of the avc1 fallback. Reset with the per-video scope. */
    var saw403 = false;

    /* B (2026-10-20): a web-token 403 in the middle of playback no longer tears
     * the player down. 10-20 15:23: refused eleven seconds in, with 30-odd
     * seconds already buffered, the rebuild froze the picture for seven
     * seconds. The strong token names the same files (same path), so app.js
     * mints one in the background while the buffer plays on, and the request
     * filter in ensureShaka rewrites every later segment request for a file it
     * knows to the strong url. `tokenSwap` is that path → urls map, per video;
     * `swapPending` is when the mint was asked for, 0 when none is. */
    var tokenSwap = null, swapPending = 0, swapGen = 0, swapQuiet = 0, tokenSwapFor = null;
    /* deploy.sh --tokenswap: spoil the next media request's signature so the
     * CDN answers a real 403 — a refusal cannot be ordered up otherwise. */
    var fake403 = 0;
    /* The same, for a refusal on the second host after the first one failed —
     * and, for that check, a session that cannot mint (no account). */
    var fakeFailover = 0, fakeNoMint = false, failoverRefusals = 0;
    function swapPathOf(u) { return String(u || "").replace(/^[a-z]+:\/\/[^\/]+/i, "").split(/[?#]/)[0]; }

    /* Only once there is a picture on a web manifest, and only the first time:
     * at load time there is nothing to keep playing (that 403 goes through
     * load()'s own catch), and a second refusal after a swap is a different
     * problem for the ladder. */
    function canSwapToken() {
        return mode === "mse" && !!shakaPlayer && !loadPending && haveTime &&
               !!lastDash && !!lastDash.dash && !lastDash.dash.strong &&
               !lastDash.dash.noStrong && !lastDash.dash.strongTried && !strongEmitted;
    }

    /* Whether app.js could mint a strong token for this session at all — what
     * its tokenSwap handler asks. Without an access_key the swap is declined
     * on the spot, and what that falls back to is the teardown. */
    function strongMintable() {
        if (fakeNoMint) { return false; }
        return typeof Auth !== "undefined" && Auth.isLoggedIn() && !!Auth.accessKey();
    }

    /* A 403 from a host that was not first in its file's list is that host
     * refusing this token — not the file, not the lead: Shaka moves on to the
     * next BaseURL only after a *recoverable* failure on the one before (4.12's
     * NetworkingEngine; a 401/403 is critical and never moves on). 10-29, two
     * sets on no account, akam serving the web token: a cut on akam, the retry
     * on cosov, its 403 — and the ladder took it for the token (a swap that
     * cannot happen without an access_key, a teardown, then the progressive
     * file akam had refused at the start: out, five minutes in) or for the
     * file (480p and 360p excised in turn on a cosov 403 each, the list emptied
     * twice: out, while the probe read 206 from akam for that same file). The
     * pair goes on the manifest — the token is the manifest's, so a refetch or
     * the strong one starts clean — the request filter leaves it out, and the
     * stream goes on from the lead. At most files × hosts. When the lead has
     * refused the file too, this is the ordinary 403 below. Only with a
     * picture up: a load's 403 is load()'s catch's, whose immediate rebuild
     * keys on noteBadHost learning the host *there*. */
    function refusedOnFailover(err) {
        var u = err.data && err.data[0], dash = lastDash && lastDash.dash;
        var h = hostOf(u), tok = fileTokenOf(u);
        if (!h || !tok || !dash || loadPending || !haveTime) { return false; }
        var reps = [].concat(dash.video || [], dash.audio || []), lead = "";
        for (var i = 0; i < reps.length; i++) {
            if (repToken(reps[i]) === tok) { lead = hostOf((reps[i].urls && reps[i].urls[0]) || reps[i].baseUrl); break; }
        }
        var refused = dash.refused || (dash.refused = {});
        if (!lead || lead === h || refused[lead + " " + tok]) { return false; }
        if (!refused[h + " " + tok]) {
            refused[h + " " + tok] = true;
            failoverRefusals++;
            noteBadHost(err);
            var ahead = 0;
            try { ahead = bufferedAhead(el("html5-video")); } catch (e) {}
            log("文件 " + tok + " 在 " + lead + " 失手后换到 " + h + "，被 " + err.data[1] +
                "：是这台主机不认这个令牌，不怪文件、不换令牌；这个文件不再找它要，接着从 " + lead +
                " 放，前方还有 " + ahead.toFixed(1) + " 秒");
        }
        try { shakaPlayer.retryStreaming(); } catch (e2) {}
        return true;
    }

    function startTokenSwap(err) {
        var g = ++swapGen;
        swapPending = new Date().getTime();
        swapQuiet = 0;
        strongEmitted = true;
        lastDash.dash.strongTried = true;
        var ahead = 0;
        try { ahead = bufferedAhead(el("html5-video")); } catch (e) {}
        log("web 令牌被拒（" + hostOf(err.data && err.data[0]) + " " + (err.data && err.data[1]) +
            "），不拆播放器：后台换强令牌，前方还有 " + ahead.toFixed(1) + " 秒");
        emit("tokenSwap", ahead);
        setTimeout(function () {
            if (swapPending && g === swapGen) { swapFailed("10 秒还没换上"); }
        }, 10000);
    }

    /* Back to the old way: app.js's 403 handler tears down and rebuilds. */
    function swapFailed(why) {
        if (!swapPending) { return; }
        swapPending = 0;
        swapGen++;
        log("后台换令牌没成（" + why + "），改回拆掉重建");
        lastDecodeHandled = false;
        emit("error", "web 令牌 403，交给 app 端点强令牌");
    }

    /* The strong manifest app.js minted. Returns how many of the playing
     * manifest's files it covers, 0 when none (and then nothing changed). */
    function swapToken(sd) {
        if (!swapPending || !lastDash || !lastDash.dash || !shakaPlayer || !sd) { return null; }
        var map = {}, lists = [].concat(sd.video || [], sd.audio || []);
        for (var i = 0; i < lists.length; i++) {
            var urls = (lists[i].urls && lists[i].urls.length) ? lists[i].urls : [lists[i].baseUrl];
            for (var j = 0; j < urls.length; j++) { if (urls[j]) { map[swapPathOf(urls[j])] = urls; } }
        }
        var cur = [].concat(lastDash.dash.video || [], lastDash.dash.audio || []);
        var covered = 0, total = 0, inUse = 0, inUseCovered = 0;
        /* What this manifest can ask for: its family's tiers up to the cap
         * (and av01 only to 1080P, 4K in one look, as Mpd.build has it), minus
         * the files it dropped, and the audio. Counting tiers it never listed
         * made a cap of 720P read as partial on every refusal (review, 10-20). */
        var cap = lastDash.capId || Settings.qnCap();
        var asked = Mpd.oneLook(cur.filter(function (r) {
            return r.segments && !badFiles[fileTokenOf((r.urls && r.urls[0]) || r.baseUrl)] &&
                   String(r.codecs || "").split(".")[0] === lastDash.family &&
                   !(r.id > cap) && !(lastDash.family === "av01" && r.id > 80);
        }), cap);
        for (var k = 0; k < cur.length; k++) {
            if (!cur[k].segments) { continue; }
            total++;
            var curUrl = (cur[k].urls && cur[k].urls[0]) || cur[k].baseUrl;
            var isAudio = (lastDash.dash.audio || []).indexOf(cur[k]) >= 0;
            var used = isAudio ? !badFiles[fileTokenOf(curUrl)] : asked.indexOf(cur[k]) >= 0;
            if (used) { inUse++; }
            var cu = cur[k].urls || [cur[k].baseUrl];
            for (var m = 0; m < cu.length; m++) {
                if (map[swapPathOf(cu[m])]) { covered++; if (used) { inUseCovered++; } break; }
            }
        }
        /* Every file the manifest can ask for, or none of this: 10-20 16:37 a
         * swap covering 11 of 15 left one tier of the playing family on the web
         * token, ABR stepped onto it, its 403 stopped the video stream without
         * a word, and seventy seconds later the buffer ran dry into a ladder
         * that ended on a frozen av01 picture. A partial swap is handed back
         * (`partial`) and app.js rebuilds on the strong manifest instead. */
        if (!covered || inUseCovered < inUse) {
            return { covered: covered, total: total, partial: inUseCovered < inUse,
                     inUse: inUse, inUseCovered: inUseCovered };
        }
        tokenSwap = map;
        tokenSwapFor = lastDash.dash;
        swapPending = 0;
        swapGen++;
        /* From here the strong manifest is this player's: every rung of the
         * ladder rebuilds from lastDash.dash, and rebuilding from the web one
         * asked for uncovered files under the refused token; its deadline is
         * also the one that matters for expiry now (review, 10-20). */
        lastDash.dash = sd;
        /* The 403 that started this was the token's, not the file's or the
         * host's — the files are being served now, under the other signature. */
        saw403 = false;
        try { shakaPlayer.retryStreaming(); } catch (e) {}
        return { covered: covered, total: total };
    }

    function leadHostOf(dash) {
        var v = dash && dash.video && dash.video[0];
        return hostOf((v && ((v.urls && v.urls[0]) || v.baseUrl)) || "");
    }

    /* Whether a banned file can be left out at all. Never empty a list — a
     * manifest with no audio (or video) cannot be built, and the honest exit
     * path is a better end than 「拼不出播放清单」 on a self-inflicted wound. */
    function repToken(rep) {
        return fileTokenOf((rep.urls && rep.urls[0]) || rep.baseUrl);
    }

    /* Siblings of `tok` in `list` that are not themselves banned — the number
     * of files that would remain if this one went. Counted against the ban
     * list, not the raw length: the session's payload is never spliced any
     * more, so its length says nothing about what the manifest will hold. */
    function unbannedSiblings(list, tok) {
        var n = 0;
        for (var i = 0; i < list.length; i++) {
            var t = repToken(list[i]);
            if (t !== tok && !badFiles[t]) { n++; }
        }
        return n;
    }

    function droppable(dash, tok) {
        var kinds = ["video", "audio"];
        for (var k = 0; k < kinds.length; k++) {
            var list = (dash && dash[kinds[k]]) || [];
            for (var i = 0; i < list.length; i++) {
                if (repToken(list[i]) === tok) { return unbannedSiblings(list, tok) >= 1; }
            }
        }
        return false;
    }

    /* Fresh playurl responses within the same video (deadline expiry, the
     * app-level restart) arrive with the poisoned representations restored;
     * this re-applies what the video already taught us, the way
     * preferGoodHosts does for hosts. */
    var BAD_FILE_TTL = 5 * 60 * 1000;

    /* A shallow copy of the payload with the banned files left out — the
     * session's own `dash` is never touched. It used to be spliced in place,
     * which quietly broke two promises made around it: the 5-minute TTL
     * (an expired entry could not bring its tier back, the representation was
     * gone), and the 「坏文件名单把清单掏空了，这次忽略名单重建」 rung, which
     * cleared the list and rebuilt from the same gutted arrays — logging a
     * restoration that could not happen. Only a fresh playurl ever restored
     * anything. */
    function withoutBadFiles(dash) {
        /* Expiring, because a 403 from this CDN is the weather of the minute:
         * the same file that refuses everything during a cooldown serves at
         * full speed a few minutes later, and a permanent ban costs a tier for
         * the rest of the video. */
        var now = new Date().getTime();
        for (var tok in badFiles) {
            if (badFiles[tok] !== true && now - badFiles[tok] > BAD_FILE_TTL) {
                delete badFiles[tok];
            }
        }
        var out = {};
        for (var key in dash) { if (dash.hasOwnProperty(key)) { out[key] = dash[key]; } }
        var kinds = ["video", "audio"];
        for (var k = 0; k < kinds.length; k++) {
            var list = dash[kinds[k]] || [], kept = [];
            for (var i = 0; i < list.length; i++) {
                var u = (list[i].urls && list[i].urls[0]) || list[i].baseUrl;
                if (!badFiles[fileTokenOf(u)]) { kept.push(list[i]); }
            }
            if (!kept.length && list.length) {
                log("坏文件名单会把" + (kinds[k] === "video" ? "视频" : "音频") +
                    "列表清空，这一类忽略名单");
            }
            out[kinds[k]] = (kept.length || !list.length) ? kept : list;
        }
        return out;
    }

    /* Every path into playDashWithShaka runs through this, so a manifest can
     * never lead with a host already known to refuse — including the in-place
     * restart, which reuses a session object earlier rotations may have left
     * pointing at exactly the wrong mirror. */
    /* Once every host of a file has refused, the one that refused longest ago
     * leads — 「镜像只排序、不丢弃」. Left in its order, the lead was the host
     * that had just refused, and a rebuild 「换镜像」 changed nothing: 11-25 on
     * this set, a 番剧 whose lesson named akam (the selftest's forged 403) led
     * with cosov, cosov refused that episode's every file, and every tier was
     * asked of cosov alone while akam — serving it ten minutes earlier — was
     * never asked again. */
    function badSince(h) { var b = badHosts[h]; return b === true ? 0 : b; }

    function preferGoodHosts(dash) {
        var kinds = ["video", "audio"], back = "";
        for (var k = 0; k < kinds.length; k++) {
            var list = (dash && dash[kinds[k]]) || [];
            for (var i = 0; i < list.length; i++) {
                var urls = list[i].urls;
                if (!urls || urls.length < 2 || !badHosts[hostOf(urls[0])]) { continue; }
                var pick = -1, oldest = 0;
                for (var j = 1; j < urls.length; j++) {
                    if (!badHosts[hostOf(urls[j])]) { pick = j; break; }
                }
                if (pick < 0) {
                    oldest = 0;
                    for (j = 1; j < urls.length; j++) {
                        if (badSince(hostOf(urls[j])) < badSince(hostOf(urls[oldest]))) { oldest = j; }
                    }
                    if (oldest > 0) { pick = oldest; back = hostOf(urls[oldest]); }
                }
                if (pick > 0) {
                    urls.unshift(urls.splice(pick, 1)[0]);
                    list[i].baseUrl = urls[0];
                }
            }
        }
        if (back) { log("每台主机都拒过，回到最早拒绝的 " + back + " 出发"); }
    }

    /* A cut connection does not always announce itself as one. The failure
     * chain measured all evening on 2026-08-03 was: segment request dies at the
     * transport level, a truncated body reaches the demuxer anyway, and the
     * element reports a *decode* error — so the reload below re-asks the same
     * host for the same range and gets the same corpse, deterministically, at
     * the same second of the same video. The official web player survives the
     * identical CDN weather by leading its retry with the other mirror. Rotating
     * the mirror order before the reload is that, in our shape: the manifest is
     * rebuilt from `urls`, so whichever host burned us last moves to the back of
     * every representation. Mutates the session's own arrays on purpose — the
     * lesson should stick for the rest of this video, including app.js's
     * in-place restart, which rebuilds from the same object. */
    function rotateMirrors(dash) {
        var kinds = ["video", "audio"], lead = "";
        for (var k = 0; k < kinds.length; k++) {
            var list = (dash && dash[kinds[k]]) || [];
            for (var i = 0; i < list.length; i++) {
                var urls = list[i].urls;
                if (!urls || urls.length < 2) { continue; }
                /* Skip mirrors already known to 403: rotating onto one turns a
                 * recoverable decode failure into an instant load failure. If
                 * every host is marked, the loop lands back on the original
                 * order, which is the honest answer — there is nowhere better
                 * to go. */
                for (var r = 0; r < urls.length; r++) {
                    urls.push(urls.shift());
                    if (!badHosts[hostOf(urls[0])]) { break; }
                }
                list[i].baseUrl = urls[0];
                lead = hostOf(urls[0]) || lead;
            }
        }
        return lead;
    }

    /* Reload the same codec *first*, and only change family if that did not
     * settle it.
     *
     * The first version of this went straight to H.264, on the reasoning that a
     * codec probe had lied. The device said otherwise: every decode failure
     * measured arrived a second or two after a segment request had failed at the
     * transport level — Shaka 1002 with an empty `data[1]`, no status code at
     * all, which is this CDN cutting the connection when it decides the client
     * is asking for too much. That leaves a hole in the buffer and the demuxer
     * refuses the next sample. What repairs it is *reloading*; the codec switch
     * was riding along, taking the credit.
     *
     * And it was not free. H.264 carries the same picture at 1771 kbps where
     * H.265 needs 502, so the "fix" tripled the bytes on a link that was being
     * throttled precisely for asking too much — then lasted 25 seconds where
     * H.265 had managed 32. Bytes are the one thing this set cannot spare. */
    /* ---- a request that got no answer at all (12-09) ----
     *
     * Shaka's 1002 (HTTP_ERROR: the connection failed or was cut — data[1] is
     * the XHR's own error, there is no status) and 1003 (TIMEOUT) are not
     * refusals; a refusal is 1001 with the status in data[1]. 12-04, 2reyf972
     * (AU, Tizen 10): the set's network went at 01:12:14 (the progress report
     * HTTP 0), Shaka gave up on a video segment three seconds later, and the
     * critical-error rungs read the rest as refusals — 「音轨 … 被 403，换镜像」,
     * then 「加载连续被拒（code=1002）」 down av01 → qn64 → qn32 → qn16 in ten
     * seconds, the in-place restart did it all again, the durl over AVPlay
     * spent ninety seconds on CONNECTION_FAILED, and the exit said
     * 「播放错误：PLAYER_ERROR_CONNECTION_FAILED」. hfydwkys the same.
     *
     * So first the one question that separates the two: can this set reach
     * bilibili at all (API.reachable — one small anonymous request)?
     *   - No: the television is offline. Changing family, tier or mirror asks a
     *     different file of the same dead network; wait for it instead, asking
     *     every NET_POLL, at least NET_WAIT and for as long as the buffer still
     *     plays — then carry on exactly where it was (`back`). Not back: the
     *     exit says 「网络卡住（电视连不上网…）」, which app.js shows as
     *     NET_STUCK and takes as final (no restart, no durl).
     *   - Yes: the internet is there and this CDN host is not — the 1.6.4 hang
     *     path: the ladder (another mirror first), no file excised, the
     *     exhausted ladder named 网络卡住. */
    function netFailure(err) {
        return !!err && err.category === 1 && (err.code === 1002 || err.code === 1003);
    }
    function netWhat(err) {
        return err.code === 1003 ? "请求超时（code=1003）" : "连接断了、没有 HTTP 状态（code=1002）";
    }
    var NET_WAIT = 40000, NET_POLL = 3000, NET_WAIT_MAX = 180000, NET_WAITS = 3, NET_FROZEN = 30000;
    var netWait = 0;     /* the mseGeneration a wait belongs to; the watchdog stands down meanwhile */
    var netWaits = 0;    /* waits this incident; refilled by a minute of playback after the last */
    var netWaitAt = 0;
    function netRescue(err, where, back, online) {
        var gen = mseGeneration, t0 = new Date().getTime();
        var file = fileTokenOf(err.data && err.data[0]);
        incidentAt = t0;
        netWait = gen;
        emit("status", "网络不顺，正在自动重试…");
        log(where + "：" + (file ? "文件 " + file + " " : "") + netWhat(err) + "（" + hostOf(err.data && err.data[0]) +
            "）—— 没被拒，是没连上；先问一下 B 站接口，看电视在不在线");
        reach(function (up, how, ms) {
            if (gen !== mseGeneration) { return; }
            if (up) {
                netWait = 0;
                log("B 站接口答了（" + how + "，" + ms + "ms）：电视在线，是视频服务器这一路没连上 —— 照阶梯走（先换镜像），不剔文件");
                online();
                return;
            }
            if (netWaits >= NET_WAITS) {
                netWait = 0;
                log("B 站接口也没答（" + how + "），这个视频已经等过 " + netWaits + " 回网络，不再等");
                emit("error", "网络卡住（电视连不上网：" + netWhat(err) + "，B 站接口也没答）");
                return;
            }
            netWaits++;
            netWaitAt = t0;
            log("B 站接口也没答（" + how + "）：电视这会儿连不上网 —— 等网络回来（至少 " + NET_WAIT / 1000 +
                " 秒，画面还在走就接着等），不换编码、不压档、不换镜像");
            var lastPos = -1, lastMove = t0, tries = 1;
            poll();
            /* 等的时候挂起过（2026-12-20，和 app.js 页签加载的 FEED_FROZEN 一回事）：
             * 下一次问晚了 NET_FROZEN 以上，或者问 B 站接口的回答这么久才回来
             * （它 4 秒就超时），就是电视挂起过 —— 等的时间从现在重新算，
             * 不让一段什么都没跑的墙钟一醒来就把这次等待判完。 */
            function thawed(since, expected, what) {
                var late = new Date().getTime() - since - expected;
                if (late < NET_FROZEN) { return; }
                log("等网络期间挂起过（" + what + "晚了 " + Math.round(late / 1000) + " 秒）—— 等的时间从现在重新算");
                t0 = new Date().getTime();
                lastMove = t0;
            }
            function poll() {
                var polledAt = new Date().getTime();
                setTimeout(function () {
                    if (gen !== mseGeneration) { return; }
                    thawed(polledAt, NET_POLL, "下一次问");
                    var now = new Date().getTime(), askedAt = now;
                    var pos = 0;
                    try { pos = el("html5-video").currentTime || 0; } catch (e) {}
                    /* Paused by the viewer counts as still watching: the
                     * picture stopping is theirs, not the network's. */
                    if (pos > lastPos + 0.3 || userPaused) { lastPos = Math.max(lastPos, pos); lastMove = now; }
                    tries++;
                    reach(function (up2) {
                        if (gen !== mseGeneration) { return; }
                        if (!up2) { thawed(askedAt, 0, "问 B 站接口的回答"); }
                        var secs = Math.round((new Date().getTime() - t0) / 1000);
                        if (up2) {
                            netWait = 0;
                            log("网络回来了（等了 " + secs + " 秒，问了 " + tries + " 次）");
                            back();
                            return;
                        }
                        var t = new Date().getTime();
                        if ((t - t0 >= NET_WAIT && t - lastMove >= 15000) || t - t0 >= NET_WAIT_MAX) {
                            netWait = 0;
                            log("等了 " + secs + " 秒（问了 " + tries + " 次）网络还是没回来，" +
                                (t - lastMove >= 15000 ? "画面也停了" : "等够了") + "，交给上层");
                            emit("error", "网络卡住（电视连不上网：" + netWhat(err) + "，等了 " + secs + " 秒没恢复）");
                            return;
                        }
                        poll();
                    });
                }, NET_POLL);
            }
        });
    }
    /* API.reachable, or "up" where there is no API (the desktop harnesses that
     * load player.js alone): the old ladder is the safe default. */
    function reach(cb) {
        if (typeof API === "undefined" || !API.reachable) { cb(true, "没有 API", 0); return; }
        API.reachable(cb);
    }

    /* `hang`: the watchdog found segment requests out and nothing back (see
     * watchdogTick). The rungs still run — another mirror, another family's
     * file, a lighter tier all help a slow or cold edge — but the per-file
     * excision does not: a file nobody received is no evidence against it.
     * A string is the same, with its own words for the log lines (netRescue:
     * a request that got no answer while the internet was up). */
    function recoverFromDecodeFailure(why, hang) {
        if (!lastDash) { return false; }

        /* One failure, announced twice. The media element raises `error 3` and
         * Shaka raises CHUNK_DEMUXER_ERROR_APPEND_FAILED for the same refused
         * sample, milliseconds apart. Counted as two, they burned both rungs of
         * the ladder inside a single second: the same-family reload was
         * declared "没解决" before it had issued one request, and the H.264
         * switch it was meant to replace happened anyway — so the experiment
         * this ladder exists to run never actually ran. Whichever channel
         * arrives first owns the failure; the other is the same event, and gets
         * the same answer. */
        var now = new Date().getTime();
        if (now - lastDecodeFailAt < 3000) { return lastDecodeHandled; }
        lastDecodeFailAt = now;
        /* A stall was noted by the watchdog, which knows whether data was there. */
        if (!hang && /^code=301[56]\b|^video element error/.test(why)) { noteDecoderFail(why.slice(0, 40)); }

        /* 4K on trial on this set: straight to the tier below. The rungs under
         * here would load the same 4K file once more before trying another. */
        var under4k = !hang && now - decoderFailAt < 1000 ? uhdGiveUp("解码失败（" + why + "）", lastDash.dash) : 0;
        if (under4k) {
            lastDecodeHandled = true;
            incidentAt = now;
            emit("status", "这台电视放不了 4K，换成 1080P…");
            playDashWithShaka(lastDash.dash, haveTime ? lastTime : (lastDash.startMs || 0), true, null, under4k);
            return true;
        }

        /* Whatever rung fires next, the screen must say the player is on it.
         * A minute of self-rescue that looks identical to a crash is what got
         * the app force-quit on 08-04 and complained about on 08-09; the log
         * carries the detail, the screen only needs a heartbeat. */
        emit("status", "网络不顺，正在自动重试…");
        incidentAt = now;
        /* Every rescue, whichever ladder runs it. It lived on the watchdog
         * path alone at first and missed the commonest failure of all — the
         * decode error, which this file has claimed for days is a cut
         * connection wearing a mask. That claim has never been measured. A
         * short body here (128KB asked, a fraction returned) is the mask
         * coming off. */
        if (lastSegReq && lastSegReq.want) {
            log("最后一个分段请求 " + lastSegReq.range + " 要 " + lastSegReq.want +
                "B 收到 " + lastSegReq.got + "B" +
                (lastSegReq.got < lastSegReq.want ? "（短了——确实是半截）" : "（完整）"));
        }
        /* Is anyone still asking? Printed at every rescue, because it is the one
         * thing that separates "the wire went quiet" from "we went quiet". */
        log(segTraffic());
        probeStalledStream();
        /* Alongside the probe, and at most once a minute so a ladder storm does
         * not repeat it seven times: the probe says the bytes are reachable,
         * this says over what — and whether the connection the player was using
         * is the same kind of connection the probe just succeeded on. */
        if (now - transportToldAt > 60000) {
            transportToldAt = now;
            tellTransport("卡住时");
            /* The one that settles the argument this session has been having.
             * The claim on the table is that the CDN refuses this client's
             * bursts — single requests pass, streams of them die. If eight at
             * once come back 206 in a hundred milliseconds *while the player is
             * getting nothing*, that claim is dead and the fault is on this side
             * of the wire: a socket hung open, or Shaka not asking. Once per app
             * run, eight kilobytes; the answer is worth more than the bytes. */
            if (!shapeProbedStall) {
                shapeProbedStall = true;
                probeTransportShape("卡住时");
            }
        }

        /* From where the viewer actually got to, not from the original start —
         * this failure arrives mid-playback, and restarting the episode is a
         * worse answer than the stall was. */
        var from = (haveTime ? lastTime : (lastDash.startMs || 0));
        var at = Math.round(from / 1000);
        var skippedReload = false;
        decodeRecoveries++;
        lastDecodeHandled = true;
        if (hang) { incidentHangs++; }
        var what = hang ? (typeof hang === "string" ? hang : "网络卡住（分段请求吊着没回）") : "解码失败（" + why + "）";

        if (decodeRecoveries === 1) {
            /* Once per incident, not per rung: if the rotated-to host also fails
             * decode, the avc1 rung below should keep it in front rather than
             * rotate back onto the host that started the incident. */
            var wasLead = leadHostOf(lastDash.dash);
            var lead = rotateMirrors(lastDash.dash);
            /* This rung repairs a *truncated* stream: a cut connection leaves a
             * hole, the demuxer refuses the next sample, and re-asking — ideally
             * of another host — fills it. It repairs nothing when no byte
             * arrived at all and the rotation had nowhere to go: that is the
             * same file from the same host, asked the same way, and 2026-08-09
             * 20:17 spent twenty seconds proving it (av01 starved, cosov already
             * blacklisted, one host left, reload starved identically). Skip
             * straight to the family below — a different file. */
            if (why === "卡死无进展" && lead === wasLead) {
                log("卡死且没有别的镜像可换，跳过同族重载，直接换编码族");
                decodeRecoveries = 2;
                skippedReload = true;
            } else {
                log(what + "，从 " + at + "s 用 " + lastDash.family +
                    " 原样重载一次" + (lead ? "，镜像改从 " + lead + " 出发" : ""));
                playDashWithShaka(lastDash.dash, from, true, lastDash.family, lastDash.capId);
                return true;
            }
        }
        /* Before blaming the family: the same *file* failing to parse twice is
         * evidence about that file, not about its codec.
         *
         * 2026-08-11《波士顿法律》: av01 played, then died at the identical byte
         * range (bytes=1530210-1571231, 41022B asked, 41022B received, twice on
         * two different hosts) with CHUNK_DEMUXER_ERROR_APPEND_FAILED. The rung
         * below read that as "av01 is bad" and switched to avc1 — whose every
         * tier was 403 that evening — and then walked the tier ladder down a
         * dead family to 有声退出, four times in a row while the viewer kept
         * pressing play. av01 was the only family the CDN was serving at all.
         *
         * 「族和字节区间是两件事」 is already written in CLAUDE.md from 08-09,
         * and the ladder still had no rung that could act on it. This is it:
         * drop that one representation and rebuild. The remaining tiers of the
         * same family are different files and stay reachable. Bounded the way
         * the 403 blacklist is — a file is learned once, so N poisoned files
         * cost at most N rebuilds. */
        if (lastSegReq && lastSegReq.uri && !hang) {
            var badTok2 = fileTokenOf(lastSegReq.uri);
            /* Video only — see isVideoToken for what taking the audio token
             * cost the first evening this rung existed. */
            if (badTok2 && !badFiles[badTok2] &&
                isVideoToken(lastDash.dash, badTok2)) {
                badFiles[badTok2] = new Date().getTime();
                stashLesson(null);
                log(what + "，文件 " + badTok2 +
                    " 在同一处反复解析失败，剔出清单，从 " + at + "s 重建");
                playDashWithShaka(lastDash.dash, from, true, lastDash.family,
                                  lastDash.capId);
                return true;
            }
        }
        /* Same codec, twice, still refused — now the probe is the suspect after
         * all, and H.264 is one reload away. */
        /* `>= 2`, not `=== 2`: the per-file drop above was inserted between
         * the reload and this rung (08-11) and consumes a count of its own, so
         * the equality made H.264 unreachable whenever a file had been dropped
         * — the ladder went reload → drop → av01 → tier, skipping the one rung
         * that answers "the probe lied about H.265". */
        if (decodeRecoveries >= 2 && !triedAvc1Rung && lastDash.family !== "avc1") {
            triedAvc1Rung = true;
            /* Two ways to arrive here and they are not the same event: the
             * reload ran and did not help, or it was skipped as futile. A line
             * claiming a reload that never happened is the kind of small lie
             * that costs an hour when the log is read months later. */
            log(what + "，" + (skippedReload ? "没有镜像可换" : "同族重载没解决") +
                "，从 " + at + "s 退回 avc1");
            playDashWithShaka(lastDash.dash, from, true, "avc1", lastDash.capId);
            return true;
        }
        /* The third 1080p file. hev1 and avc1 dead ≠ 1080p dead: each family
         * is its own file with its own CDN treatment, and the healthy one has
         * been the one we exclude. */
        if (lastDash.family !== "av01" && !triedAv01) {
            triedAv01 = true;
            /* Inspect what the manifest will actually hold — the payload
             * itself keeps its banned files now, and judging the rung on it
             * picked a family whose only file was the one just refused. */
            if (tryAv01Manifest(withoutBadFiles(lastDash.dash), lastDash.capId)) {
                log(what + "，hev1/avc1 都没走通，从 " + at +
                    "s 换 AV1 的同画质（不同的文件，网页端就靠它）");
                playDashWithShaka(lastDash.dash, from, true, "av01", lastDash.capId);
                return true;
            }
        }
        /* Both codec families dead at this tier is not the end: the tiers are
         * different files, and "drop a tier" is the documented escape that
         * carried P17 through its poisoned region — it just relied on ABR
         * getting lucky. Made an explicit rung 2026-08-03 after a video turned
         * up with hev1-1080p truncating, avc1-1080p answering 403 and the
         * spare host dead: every 1080p route was gone while 720p served.
         *
         * It descends one step at a time and it descends as many times as it
         * has to. It used to fire once and once only — the guard was
         * `!capId`, so the first drop set a cap and shut its own door. 2026-08-09
         * 22:30 是它的账单：BV1hCQsBDEAL 的 720P 和 1080P 被 CDN 全数拒绝（两台
         * 主机、hev1/avc1/av01 三个族无一幸免），梯子压到 720P、发现那里也全死，
         * 于是「所有路都试过，有声退出」—— 而同一台 akam 主机上，这个稿件的
         * 480P 和 360P 当时满速可取（各 131072B / 206，实测）。观众本可以看 480P，
         * 拿到的是一句退出。停下来的条件应该是「下面没有档位了」，不是「已经压过
         * 一次了」。 */
        /* Before dropping a tier, offer the incident to the app endpoint: a web
         * token 403 is what strands the high tiers, and the app endpoint mints a
         * token the CDN accepts. Restoring 1080p beats degrading to 480p, so it
         * goes first — but only for a web manifest that has actually met a 403
         * this video, and only once. A strong manifest that still fails has
         * nothing better to escalate to and drops tiers normally. */
        if (offerStrongToken()) { return true; }
        var usableNow = withoutBadFiles(lastDash.dash);
        var capNow = lastDash.capId || tierBelow(usableNow, Settings.qnCap() + 1);
        var below = tierBelow(usableNow, capNow);
        if (below) {
            log(what + "，换编码也没走通，从 qn" + capNow +
                " 再压到 qn" + below + "，从 " + at + "s 再试");
            playDashWithShaka(lastDash.dash, from, true, null, below);
            return true;
        }
        log(what + "，已重载 " + decodeRecoveries + " 次仍然失败，交给上层");
        lastDecodeHandled = false;
        return false;
    }

    /* Past its signatures: every segment of this response now 403s. One
     * definition for both places that must tell expiry from refusal. */
    function manifestStale(dash, nowMs) {
        return !!(dash && dash.deadline &&
                  (!dash.fetchedAt || nowMs - dash.fetchedAt > 60000) &&
                  nowMs / 1000 > dash.deadline - 300);
    }

    function steadyWhy() {
        if (mode !== "mse") { return "走的是 " + (mode || "无") + " 不是 MSE"; }
        if (incidentAt) {
            return "自救后还没稳够一分钟（" + Math.round((new Date().getTime() - incidentAt) / 1000) + "s）";
        }
        var ahead = 0, left = Infinity;
        try {
            var v = el("html5-video");
            ahead = bufferedAhead(v);
            if (v.duration > 0 && isFinite(v.duration)) { left = v.duration - v.currentTime; }
        } catch (e) {}
        /* The rest of the file in the buffer is as steady as it gets: the last
         * 20 seconds can never have 20 ahead, and they are when the next part
         * is prefetched (#25, app.js prefetchSeriesNext). */
        if (ahead >= 20 || (ahead > 0 && ahead >= left - 1.5)) { return ""; }
        return "前方缓冲只有 " + ahead.toFixed(1) + "s";
    }

    /* Everything that is left of this video is in the buffer: whatever is asked
     * of the link now, the one being watched cannot miss. Stricter than steady
     * — twenty seconds ahead is not the end of it (app.js prefetchEpisode) —
     * and without its minute of grace after a rescue: with nothing left to
     * fetch there is nothing to keep out of the way of. */
    function restBuffered() {
        if (mode !== "mse") { return false; }
        try {
            var v = el("html5-video"), ahead = bufferedAhead(v);
            return v.duration > 0 && isFinite(v.duration) && ahead > 0 &&
                   ahead >= v.duration - v.currentTime - 1.5;
        } catch (e) { return false; }
    }

    /* ---------------- an opening already in memory (2027-01-02, #26) ----------------
     * The next episode's headers and first segments, fetched by app.js while
     * the end of this one plays out of the buffer. A 4K first segment is 3–4
     * MB, the longest single wait in the start of an episode. Shaka is not
     * told: its request goes out as usual, and the request filter points the
     * ones that are in here at a scheme of our own. The network's own address
     * stays behind it in the list, so a miss is an ordinary request.
     *
     * Keyed by path and byte range, not by url: the strong token's url and the
     * web one's name the same file. Each answer is a copy, `fromCache` keeps
     * it out of the bandwidth estimate. */
    var held = [], heldTickets = {}, heldNo = 0, heldUsed = { n: 0, bytes: 0 }, heldReady = false;
    function installHeld() {
        if (heldReady) { return true; }
        var NE = shaka.net.NetworkingEngine;
        if (!NE.registerScheme || !shaka.util || !shaka.util.AbortableOperation) { return false; }
        NE.registerScheme("held", function (uri) {
            var t = heldTickets[uri];
            delete heldTickets[uri];
            return new shaka.util.AbortableOperation(
                t ? Promise.resolve(t) : Promise.reject(new shaka.util.Error(1, 1, 1002, uri)),
                function () { return Promise.resolve(); });
        });
        heldReady = true;
        return true;
    }
    function heldFor(request, range) {
        var m = /^bytes=(\d+)-(\d+)$/.exec(range), uri = String(request.uris[0] || "");
        if (!m) { return; }
        var path = swapPathOf(uri), a = Number(m[1]), b = Number(m[2]);
        for (var i = 0; i < held.length; i++) {
            var h = held[i];
            if (h.path !== path || a < h.from || b >= h.from + h.data.byteLength) { continue; }
            if (!installHeld()) { return; }
            var id = "held:" + (++heldNo), data = h.data.slice(a - h.from, b - h.from + 1);
            heldTickets[id] = { uri: uri, originalUri: uri, data: data, status: 206, timeMs: 0, fromCache: true,
                                headers: { "content-range": "bytes " + a + "-" + b + "/" + (b + 1) } };
            request.uris = [id].concat(request.uris);
            heldUsed.n++;
            heldUsed.bytes += data.byteLength;
            return;
        }
    }

    function playDashWithShaka(dash, startMs, isRetry, prefer, capId) {
        cancelHoldRate("rebuild");
        /* Not loaded yet: wait for it, then start — unless this start was
         * superseded while waiting. Every stop and every new start passes
         * reset(), which moves mseGeneration; a start queued behind the
         * script must not fire under whatever the viewer has moved on to. */
        if (typeof shaka === "undefined" || !shaka.Player) {
            var waitGen = mseGeneration, args = arguments;
            log("Shaka 还没加载完，等它（" + shakaScript.state + "）");
            withShakaScript(function (ok) {
                if (mseGeneration !== waitGen) { log("Shaka 加载完时这次起播已经被换掉，丢弃"); return; }
                if (!ok) { emit("error", "播放器脚本加载失败"); return; }
                playDashWithShaka.apply(null, args);
            });
            return;
        }
        /* Every rung of the recovery ladder funnels back through here with the
         * response it already holds — and a kept response outlives its
         * signatures (`deadline`, about two hours). 2026-08-12 the TV woke
         * from an overnight suspend and the ladder rebuilt a ten-hour-dead
         * manifest nine times across two incidents — avc1, qn64, qn32, qn16,
         * every rung a guaranteed 403 — and the second incident ended in
         * 有声退出, while the one fresh playurl fetched in between played
         * instantly. Expiry is a property of the whole response, not of any
         * tier or family, so no rung can fix it; only a refetch can. A
         * response fetched within the last minute is trusted regardless of
         * the clock comparison — it is the freshest truth available, and that
         * exemption is also what makes a refetch loop impossible even if this
         * TV's clock drifts. */
        var nowMs = new Date().getTime();
        if (manifestStale(dash, nowMs)) {
            log("清单已过期（deadline 已过 " +
                Math.max(0, Math.round(nowMs / 1000 - dash.deadline)) +
                "s），拒绝用它重建");
            emit("error", "清单已过期");
            return;
        }
        /* A fresh top-level handoff of a *web* manifest re-arms the
         * strong-token escalation. Spent-once-per-video it locked the door
         * for good: the 00:05 strong rebuild used the flag, the 12:46 兜底
         * fetched a brand-new web manifest, and when cosov refused that one
         * at 12:48 the ladder had nowhere to escalate and ground through six
         * rungs to 有声退出. The flag means "tried for this manifest", and a
         * new web manifest is a new incident. */
        if (!isRetry && dash && !dash.strong && !dash.strongTried) { strongEmitted = false; }
        mode = "mse";
        var gen = ++mseGeneration;
        loadPending = true;
        pendingSeekMs = -1;
        var retriedLoad = !!isRetry;

        var scope = scopeOf(dash);
        if (scope !== badHostsScope) {
            badHostsScope = scope; badHosts = {}; badFiles = {}; audioRotated = {};
            saw403 = false;
            strongEmitted = false;
            lessonFamily = "";
            var lesson = readLessons()[scope];
            if (lesson) {
                var li;
                for (li = 0; li < (lesson.bh || []).length; li++) { badHosts[lesson.bh[li]] = true; }
                /* Replayed with the lesson's own age, not as `true`.
                 *
                 * `true` means "never expires" to withoutBadFiles, so a
                 * bad-file verdict up to six hours old outlived every file
                 * learned in this session — which expires in five minutes,
                 * because a 403 here is the weather of the minute. The two
                 * paths disagreed and the stricter one was the one built on
                 * the older evidence.
                 *
                 * 2026-08-11 20:14 是它的账单：《波士顿法律》20:07 那次失败
                 * （日志正好断着）学到 9 个坏文件，七分钟后回放成永久黑名单，
                 * 把 av01 整族从清单里删空 —— 日志写着「AV1 档不可用（av01
                 * 表示 0 个）」。而同一分钟从开发机逐个探这个稿件的每一份文件：
                 * avc1/hvc1 的 480P 和 360P、av01 的 480P 全部 403，**只有
                 * av01 的 360P 是 206**。教训里「编码从 av01 出发」说对了，
                 * 是这份名单让它没机会兑现，观众拿到的是「所有路都试过」。
                 *
                 * 现在它们按 lesson.t 计龄，过了 BAD_FILE_TTL 在第一次清扫时
                 * 自然消失。六小时的保留期继续为「赢的族」和「渐进式败绩」服务
                 * —— 那两样不是按分钟翻脸的。*/
                var lessonAt = lesson.t || new Date().getTime();
                var freshFiles = 0;
                for (li = 0; li < (lesson.bf || []).length; li++) {
                    badFiles[lesson.bf[li]] = lessonAt;
                    if (new Date().getTime() - lessonAt <= BAD_FILE_TTL) { freshFiles++; }
                }
                lessonFamily = lesson.f || "";
                /* Written before 10-20 16:40 an av01 lesson could exist; it no
                 * longer leads (see where lessons are written). */
                if (lessonFamily === "av01") { lessonFamily = ""; }
                log("沿用 " + Math.round((new Date().getTime() - (lesson.t || 0)) / 60000) +
                    " 分钟前的教训：" +
                    (lessonFamily ? "编码从 " + lessonFamily + " 出发" : "编码不限") +
                    "，坏主机 " + (lesson.bh || []).length +
                    "，坏文件 " + (lesson.bf || []).length +
                    "（还在保鲜期内的 " + freshFiles + " 个）");
            }
        }
        preferGoodHosts(dash);
        var usable = withoutBadFiles(dash);
        var manifest = Mpd.build(usable, capId || Settings.qnCap(), prefer, lessonFamily);
        if (!manifest && !prefer) {
            /* The preferred family had nothing usable. H.264 is always there. */
            manifest = Mpd.build(usable, capId || Settings.qnCap(), "avc1");
        }
        if (!manifest && prefer && objectKeys(badFiles).length) {
            /* A pinned family emptied by the ban. The per-file rung pins the
             * family it just excised a file from; when that file was the
             * family's top tier, what is left cannot reach the H.264 baseline
             * and the pinned build is empty. Unpin before ignoring the list —
             * another family is another file, which is the whole point of
             * excising this one. 2026-09-28 22:07: without this, a 1080p hvc1
             * file the decoder froze on at 3s was excised, the pin emptied the
             * manifest, the list was ignored, the same file came back, and the
             * loop ran every twenty seconds with the viewer on a black screen. */
            manifest = Mpd.build(usable, capId || Settings.qnCap(), null, lessonFamily) ||
                       Mpd.build(usable, capId || Settings.qnCap(), "avc1");
            if (manifest) {
                log("指定的 " + prefer + " 剔掉坏文件后够不到基线，放开族的限制，改用 " + Mpd.chosen());
                prefer = null;
            }
        }
        if (!manifest && objectKeys(badFiles).length) {
            /* Twice per video, then out: ignoring the list brings back the
             * very file that was banned, and a file the decoder freezes on
             * will freeze it again — each round a fresh ban of the same file,
             * since the list was just cleared. Past two, the honest exit
             * belongs to app.js's fallbacks, not to another silent lap. */
            if (++listIgnored > 2) {
                log("坏文件名单已经忽略过两次还是掏空清单，不再原地重建，交给上层");
                emit("error", "坏文件名单掏空了清单（已忽略两次）");
                return;
            }
            /* The blacklist ate the manifest. Seven files banned inside one
             * video on 2026-08-09 left nothing to build and the video exited
             * with 「拼不出播放清单」 — the per-file ban repeating, at file
             * scale, the mistake 08-03 taught at mirror scale (rank, do not
             * discard). A tier that 403s is still better than no tier at all,
             * so the ban yields rather than the video. */
            log("坏文件名单把清单掏空了，这次忽略名单重建");
            badFiles = {};
            manifest = Mpd.build(dash, capId || Settings.qnCap(), prefer, lessonFamily) ||
                       Mpd.build(dash, capId || Settings.qnCap(), "avc1");
        }
        if (!manifest) {
            log("拼不出播放清单：" + Mpd.shape(dash, capId || Settings.qnCap()) +
                (prefer ? "，指定族 " + prefer : "") + (objectKeys(badFiles).length ? "，坏文件 " + objectKeys(badFiles).length : ""));
            emit("error", "拼不出播放清单");
            return;
        }
        var usedFamily = Mpd.chosen();
        if (usedFamily === "av01") { triedAv01 = true; }
        /* The look-ahead, sized to the top tier. 72 s (the web player's figure)
         * at 1080P is 15–35 MB; a 4K tier (大会员, cap at 4K — 2026-10-18) runs
         * 15–25 Mbit/s, so 72 s would be 130–220 MB, more than this set's
         * SourceBuffer holds (telegram-tizen measured the audio buffer alone
         * refusing at ~8 MB). Above 10 Mbit/s the goal comes down to what fits
         * in ~80 MB, never under 20 s, and the trail behind the playhead to 10 s. */
        var topBw = Mpd.topBandwidth(), bufGoal = 72, bufBehind = 30;
        if (topBw > 10000000) {
            bufGoal = Math.max(20, Math.min(72, Math.floor(80 * 8 * 1000000 / topBw)));
            bufBehind = 10;
        }
        log("编码 " + usedFamily + (prefer ? "（指定）" : "") +
            (capId ? "，画质压到 qn" + capId : "") +
            (dash.silent && !(dash.audio || []).length ? "，B 站没给音轨（无声的稿件），清单只有视频" : ""));
        lastDash = { dash: dash, startMs: startMs, family: usedFamily,
                     capId: capId || 0 };
        onScreen = 0;
        loweredBy = isRetry ? "自救重建（" + usedFamily + (capId ? "，压到 qn" + capId : "") + "）" : "";
        /* The swap map rewrites the web manifest it was made for. A build from
         * anything else — the strong manifest after a swap, above all — asks
         * with its own urls, in the order rotateMirrors and preferGoodHosts
         * gave them; rewriting those put the strong list's first host back in
         * front of every rotation (review, 10-20). */
        if (tokenSwap && dash !== tokenSwapFor) { tokenSwap = null; tokenSwapFor = null; }
        var player = ensureShaka();
        if (!player) {
            emit("error", "这台设备的浏览器内核不支持 DASH 播放");
            return;
        }
        uhdLimit(player, true);
        holdAhead = Math.min(HOLD_TIER_S, bufGoal / 2);
        player.configure({ streaming: { bufferingGoal: bufGoal, bufferBehind: bufBehind } });
        if (bufGoal !== 72) {
            log("最高一档 " + (topBw / 1000000).toFixed(1) + " Mbit/s，前方缓冲压到 " + bufGoal + " 秒、身后留 " + bufBehind + " 秒");
        }

        var v = el("html5-video");
        bindMediaElement();
        startWatchdog();
        v.className = "";
        duration = (dash.duration || 0) * 1000;
        /* Start the moment there is something to show, rather than waiting for
         * load() to resolve and only then asking. */
        /* ...unless the viewer has paused. A rescue rebuild keeps userPaused
         * (no reset()), and so does a pause pressed on the spinner — starting
         * anyway left the flag saying paused under a playing video: the
         * watchdog off for the rest of it, the banner never hiding, and the
         * first 确认 "resuming" something already playing. */
        v.autoplay = !userPaused;

        mark("manifest");
        var url = URL.createObjectURL(new Blob([manifest], { type: "application/dash+xml" }));

        /* The start position goes into load(). Loading at zero and seeking
         * afterwards buffers the opening and throws it away, which is exactly
         * what made resuming a video take forever. */
        var startAt = startMs > 1000 ? startMs / 1000 : undefined;
        shakaOp = shakaOp.then(function () {
            if (gen !== mseGeneration) { return null; }
            /* New manifest, new accounting: unload() aborts whatever the last
             * one had in flight, and those aborts never reach a response
             * filter. Every rebuild rung would otherwise leave its debris in
             * 在飞 and the next stall would read as a hung connection. */
            resetSegTraffic();
            shakaLoadGen = gen; staleErrors = 0;
            return player.load(url, startAt);
        }).then(function () {
            try { URL.revokeObjectURL(url); } catch (e) {}
            if (gen !== mseGeneration) { return; }
            mark("loaded");
            loadPending = false;
            try { noteTierCap(player); } catch (eT) { log("画质对照没做成：" + (eT && eT.message)); }
            if (pendingSeekMs >= 0) {
                var ps = pendingSeekMs;
                pendingSeekMs = -1;
                log("加载期间按的跳转，现在补上：→ " + Math.round(ps / 1000) + "s");
                noteAppSeek(ps);
                try { v.currentTime = ps / 1000; } catch (e) {}
            }
            if (!duration) {
                try { duration = (v.duration || 0) * 1000; } catch (e) {}
            }
            var t = currentVideoTrack(player);
            if (t) { emit("quality", { id: t.originalVideoId || t.id, width: t.width, height: t.height }); }
            if (playRate !== 1) { applyRate(); }   /* each load starts Shaka's rate at 1 */
            if (userPaused) { return; }
            startPlaying(v, function (e) {
                if (gen !== mseGeneration) { return; }
                if (/interrupted|aborted/i.test(e.message || "")) { return; }
                emit("error", "play(): " + e.message);
            });
        })["catch"](function (e) {
            try { URL.revokeObjectURL(url); } catch (e2) {}
            if (gen !== mseGeneration) { return; }
            /* 7000 is LOAD_INTERRUPTED, which is a newer load winning. */
            if (e && e.code === 7000) { return; }

            /* No answer at all (1002 / 1003) is asked about before any rung
             * runs: offline, wait and load the same again; online, the rungs
             * below with the network's words (netRescue). */
            if (netFailure(e)) {
                if (netWait && netWait === mseGeneration) { log("等网络期间加载又没连上，先不动"); return; }
                netRescue(e, "加载", function () {
                    log("网络回来了，按原样重新加载（编码、画质、位置照旧）");
                    playDashWithShaka(dash, startMs, true, prefer, capId);
                }, function () { loadLadder(true); });
                return;
            }
            loadLadder(false);

            /* `net`: this failure got no answer while bilibili itself did —
             * the host, not the file and not a refusal. */
            function loadLadder(net) {
                var failWord = net ? "没连上" : "被拒";

                /* Category 3 is the media itself: 4K on trial, refused while loading. */
                var under4k = !net && e && e.category === 3 ? uhdGiveUp("加载时解码失败（" + describeShakaError(e) + "）", dash) : 0;
                if (under4k) {
                    emit("status", "这台电视放不了 4K，换成 1080P…");
                    playDashWithShaka(dash, startMs, true, null, under4k);
                    return;
                }

                /* A refusal from a host we only just blacklisted is worth one
                 * immediate rebuild — preferGoodHosts changes the lead. Keyed on
                 * *newly learned*, which is what bounds it: with N hosts this can
                 * fire N times and then never again, and a video refused on every
                 * host falls through to the family ladder below instead of
                 * rebuilding in a circle. Ahead of the 3-second retry on purpose:
                 * a fresh lead needs no cooldown. */
                if (noteBadHost(e)) {
                    log("排头镜像 403 已拉黑，立即换镜像重建清单");
                    emit("status", "网络不顺，正在自动重试…");
                    incidentAt = new Date().getTime();
                    playDashWithShaka(dash, startMs, true, prefer, capId);
                    return;
                }

                /* A load 403 is a web-token refusal. When it comes from a host the
                 * lesson already lists as bad, the cooldown below is a 3 s wait for
                 * news that arrived hours ago: noteBadHost learned nothing (known
                 * host), so the immediate-rebuild path above was skipped, and the
                 * retry re-asks the same known-bad host. 2026-09-07 20:12: exactly
                 * this, 6 s instead of 2 s on a re-entry. */
                var is403Load = !!(e && e.code === 1001 && e.data &&
                                   (e.data[1] === 403 || e.data[1] === 401));
                var knownBadHost = is403Load && !!badHosts[hostOf(e.data[0])];
                if (knownBadHost && !retriedLoad) {
                    log("403 来自教训里已知的坏主机 " + hostOf(e.data[0]) + "，跳过 3 秒冷却");
                }

                /* One more go, after a pause, when the failure was the network.
                 * Shaka's own retries all happen inside a few seconds; this CDN's
                 * refusals outlast that, and a second attempt half a minute later
                 * routinely succeeds where the first was turned away. */
                if (e && e.category === 1 && !retriedLoad && !knownBadHost) {
                    retriedLoad = true;
                    var lead0 = net ? rotateMirrors(dash) : "";
                    log("首次加载" + failWord + "（" + describeShakaError(e) + "），3 秒后重来一次" + (lead0 ? "（镜像改从 " + lead0 + " 出发）" : ""));
                    emit("status", "网络不顺，正在自动重试…");
                    setTimeout(function () {
                        if (gen !== mseGeneration) { return; }
                        playDashWithShaka(dash, startMs, true, prefer, capId);
                    }, 3000);
                    return;
                }

                /* A load 403 is a web-token refusal — go straight to the app
                 * endpoint before switching families or dropping tiers, each of
                 * which is another burst of refused requests into the limiter that
                 * then throttles the strong token's own sidx reads. After the one
                 * cooldown retry above, this is the earliest honest point. */
                if (offerStrongToken(is403Load)) { return; }

                /* Anything that is not the network, on a stream this set said it
                 * could decode, is the set having been wrong — and a 401/403 counts
                 * too, despite being category 1: the CDN discriminates per *file*,
                 * a family's files can be refused on every host while another
                 * family's serve (both directions seen on 2026-08-03, one video
                 * each way), and once the host list is exhausted changing family
                 * is the only move that changes the file being asked for. */
                if (usedFamily && usedFamily !== "avc1" &&
                        (!e || e.category !== 1 ||
                         (e.code === 1001 && e.data &&
                          (e.data[1] === 403 || e.data[1] === 401)))) {
                    log("走 " + usedFamily + " 时失败（" + describeShakaError(e) + "），退回 avc1");
                    playDashWithShaka(dash, startMs, retriedLoad, "avc1", capId);
                    return;
                }

                /* Same tier, third file: the CDN treats each codec's file on its
                 * own terms, and av01 has been the healthy one while both others
                 * starved. Try it before surrendering resolution. */
                if (usedFamily !== "av01" && !triedAv01) {
                    triedAv01 = true;
                    if (tryAv01Manifest(withoutBadFiles(dash), capId)) {
                        log("加载连续" + failWord + "（" + describeShakaError(e) + "），换 AV1 的同画质再试");
                        playDashWithShaka(dash, startMs, true, "av01", capId);
                        return;
                    }
                }
                /* The top tier can be refused while lower tiers serve — the tiers
                 * are different files, and a 403 on one says nothing about the
                 * next. Keep stepping down for as long as there is a step: this is
                 * the exit tonight's 有声退出 came out of, already capped at 720P and
                 * refused there, with 480P serving all along. */
                var usable2 = withoutBadFiles(dash);
                var capNow2 = capId || tierBelow(usable2, Settings.qnCap() + 1);
                var below2 = tierBelow(usable2, capNow2);
                if (below2) {
                    log("加载连续" + failWord + "（" + describeShakaError(e) + "），从 qn" + capNow2 +
                        " 再压到 qn" + below2 + " 试一次");
                    playDashWithShaka(dash, startMs, true, prefer, below2);
                    return;
                }
                emit("error", net ? "网络卡住（视频服务器连不上：" + netWhat(e) + "），加载阶梯用尽"
                                  : "shaka load 失败 " + describeShakaError(e));
            }
        });
    }

    /* `code` alone names the class of failure and nothing about this one.
     * `data` carries the part that matters — the url and the HTTP status for a
     * network error, the offending codec for an unsupported one — and without
     * it a 1001 is just "something was refused somewhere". */
    /* Host, path and the handful of query parameters that decide whether a
     * stream url is accepted. Deliberately does NOT include `upsig` or the
     * Akamai `hdnts` token: those are credentials for the stream, they are
     * enormous, and knowing they are present is all a log needs. */
    var URL_PARAMS_WORTH_SEEING =
        ["os", "platform", "mid", "uipk", "deadline", "trid", "og", "bvc",
         "nettype", "gen", "buvid", "orderid", "agrr"];

    function summariseStreamUrl(u) {
        var out;
        try {
            var noScheme = u.replace(/^https?:\/\//, "");
            var slash = noScheme.indexOf("/");
            var host = slash < 0 ? noScheme : noScheme.slice(0, slash);
            var rest = slash < 0 ? "" : noScheme.slice(slash);
            var q = rest.indexOf("?");
            var path = q < 0 ? rest : rest.slice(0, q);
            var query = q < 0 ? "" : rest.slice(q + 1);

            out = host + " " + path;
            var seen = {};
            var pairs = query.split("&");
            for (var i = 0; i < pairs.length; i++) {
                var eq = pairs[i].indexOf("=");
                if (eq <= 0) { continue; }
                seen[pairs[i].slice(0, eq)] = pairs[i].slice(eq + 1);
            }
            for (var j = 0; j < URL_PARAMS_WORTH_SEEING.length; j++) {
                var k = URL_PARAMS_WORTH_SEEING[j];
                if (seen[k] !== undefined) { out += " " + k + "=" + seen[k]; }
            }
            out += " upsig=" + (seen.upsig ? "有" : "无") +
                   " hdnts=" + (seen.hdnts ? "有" : "无") +
                   " buvid=" + (seen.buvid ? "有" : "空");
        } catch (e) { out = u.slice(0, 80); }
        return out;
    }

    /* 直播 (2026-10-18): an HLS media playlist from bilibili's live CDN, fMP4
     * segments of a second each (measured from here: playlist, init and
     * segments all answer 200 with no Referer). None of the on-demand
     * machinery applies — there is no manifest of ours, no file to blacklist,
     * no position worth keeping — so this is its own short path: Shaka loads
     * the playlist and stays near the live edge, and anything it gives up on
     * goes to app.js, which asks for a fresh address (they are signed and
     * expire) and starts again. */
    var liveBound = false;
    function bindLiveElement() {
        if (liveBound) { return; }
        liveBound = true;
        var v = el("html5-video");
        v.addEventListener("playing", function () {
            if (mode !== "live") { return; }
            mark("playing");
            emit("playing", { duration: 0 });
        });
        v.addEventListener("waiting", function () { if (mode === "live") { emit("buffering", true); } });
        v.addEventListener("canplay", function () { if (mode === "live") { emit("buffering", false); } });
        v.addEventListener("error", function () {
            if (mode !== "live") { return; }
            emit("error", "直播：媒体元素出错 code=" + (v.error ? v.error.code : 0));
        });
    }

    /* Shaka asks again for a live playlist 0.1 s after a failure, for as long as
     * it takes. Two Tizen 5.5 sets (11-21, 12-31) had theirs refused with a 403
     * a second after the picture: 112 and 122 of them in 12–14 s, never one
     * answered, until the viewer left — and as many lines in the log that was
     * sent. So the same error is written three times and then counted, and a
     * playlist refused for LIVE_REFUSED on end goes to app.js as a
     * failure: a fresh address, from the other host. Only an answer (1001)
     * counts: no answer at all is the network, which the watchdog waits for. */
    var LIVE_REFUSED = 3000;
    var liveErr = null;     /* the recoverable error that keeps coming */
    function liveErrDone() {
        if (liveErr && liveErr.n > 3) {
            log("直播：上面那个错误一共来了 " + liveErr.n + " 次，前后 " + ((liveErr.last - liveErr.first) / 1000).toFixed(1) + " 秒");
        }
        liveErr = null;
    }
    function liveHiccup(err) {
        var data = (err && err.data) || [], t = new Date().getTime();
        var refused = !!err && err.code === 1001 && /\.m3u8(\?|$)/.test(String(data[0]));
        var key = (err ? err.code : "?") + (err && err.code === 1001 ? " " + data[1] : "") + (refused ? " m3u8" : "");
        /* Two seconds without it: something was answered in between. */
        if (!liveErr || liveErr.key !== key || t - liveErr.last > 2000) {
            liveErrDone();
            liveErr = { key: key, n: 0, first: t, last: t };
        }
        liveErr.n++;
        liveErr.last = t;
        if (liveErr.n <= 3) { log("直播：shaka 可恢复的错误 " + describeShakaError(err)); }
        if (refused && !userPaused && t - liveErr.first >= LIVE_REFUSED) {
            var n = liveErr.n, ms = t - liveErr.first;
            liveErr = null;
            emit("error", "直播：播放列表连着 " + (ms / 1000).toFixed(1) + " 秒答 HTTP " + data[1] + "（" + n + " 次），换一个地址");
        }
    }

    function playLive(url) {
        reset();
        mode = "live";
        liveSeen = "";
        var gen = ++mseGeneration;
        withShakaScript(function (ok) {
            if (gen !== mseGeneration) { return; }
            if (!ok) { emit("error", "播放器脚本加载失败"); return; }
            var player = ensureShaka();
            if (!player) { emit("error", "这台设备的浏览器内核不支持这种播放"); return; }
            /* A live window is a few seconds wide; the on-demand 72 s goal
             * means nothing here. playDashWithShaka sets its own on every load. */
            uhdLimit(player, false);
            player.configure({ streaming: { bufferingGoal: 10, bufferBehind: 10 } });
            bindLiveElement();
            var v = el("html5-video");
            v.className = "";
            v.autoplay = !userPaused;
            mark("manifest");
            shakaOp = shakaOp.then(function () {
                if (gen !== mseGeneration) { return null; }
                resetSegTraffic();
                shakaLoadGen = gen; staleErrors = 0;
                return player.load(url, null, "application/x-mpegurl");
            }).then(function () {
                if (gen !== mseGeneration) { return; }
                mark("loaded");
                var t = currentVideoTrack(player);
                if (t) {
                    log("直播画面 " + t.width + "x" + t.height + " " + (t.videoCodec || "") +
                        (t.audioCodec ? " / " + t.audioCodec : ""));
                }
                if (userPaused) { return; }
                startPlaying(v, function (e) {
                    if (gen !== mseGeneration || /interrupted|aborted/i.test(e.message || "")) { return; }
                    emit("error", "直播：play() " + e.message);
                });
            })["catch"](function (e) {
                if (gen !== mseGeneration || (e && e.code === 7000)) { return; }
                emit("error", "直播：加载失败 " + describeShakaError(e) + (liveSeen ? "（清单里：" + liveSeen + "）" : ""));
            });
        });
    }

    /* play() returns a promise from Chromium 50. On Tizen 3.0 (Chromium 47) it
     * returns undefined and plays all the same, so `v.play().catch(…)` threw
     * right after every load had succeeded, and the ladder read that TypeError
     * as a refusal — down every quality, then the progressive route and its
     * 403 (issue #5, 10-22: 「Cannot read property 'catch' of undefined」 on
     * every video). On the old engine there is no promise to reject; a play
     * that never starts is the watchdog's (10 seconds to the first frame). */
    function startPlaying(v, onRefused) {
        var p = v.play();
        if (p && typeof p.then === "function") { p.then(null, onRefused); }
    }

    /* What Shaka's Tizen branch of its hardware-resolution check (yc() in the
     * vendored 4.12.5) gets on this set, step by step: it starts from
     * 1920x1080, then takes webapis.systeminfo.getMaxVideoResolution() if it
     * exists, else 7680x4320 if productinfo.is8KPanelSupported(), else
     * 3840x2160 if productinfo.isUdPanelSupported() — and any exception on
     * the way leaves 1920x1080 (「Tizen: Error detecting screen size」 on the
     * console, which no diagnostic upload carries). 2026-12-13: of 22 sets
     * that were offered qn=120, none of the 15 on Tizen 3–6.5 ever switched
     * to a 2160 picture and all 7 on Tizen 9/10 did. Asked the same way, once
     * per run, so the log says which step failed. */
    var hwProbe = "", hwAnswer = null;   /* {width, height} as answered, null: no answer */
    function hardwareResolutionProbe() {
        if (hwProbe) { return hwProbe; }
        var out = [], threw = false;
        function step(name, fn) {
            try { var r = fn(); out.push(name + "=" + (r && typeof r === "object" ? (r.width + "x" + r.height) : String(r))); return r; }
            catch (e) { threw = true; out.push(name + " 抛错（" + ((e && (e.name || "")) + " " + (e && e.message || "")).trim() + "）"); return undefined; }
        }
        if (typeof webapis === "undefined") {
            hwProbe = "没有 webapis 对象 → Shaka 按 1920x1080";
            return hwProbe;
        }
        var si = webapis.systeminfo, pi = webapis.productinfo, res = null;
        if (si && si.getMaxVideoResolution) {
            res = step("systeminfo.getMaxVideoResolution", function () { return si.getMaxVideoResolution(); });
            if (res && res.width) { hwAnswer = res; }
        } else {
            out.push("没有 systeminfo.getMaxVideoResolution");
            if (!pi) { out.push("没有 productinfo"); }
            else {
                var k8 = pi.is8KPanelSupported ? step("is8KPanelSupported", function () { return pi.is8KPanelSupported(); }) : (out.push("没有 is8KPanelSupported"), undefined);
                var ud = !k8 && pi.isUdPanelSupported ? step("isUdPanelSupported", function () { return pi.isUdPanelSupported(); }) : undefined;
                if (!k8 && !pi.isUdPanelSupported) { out.push("没有 isUdPanelSupported"); }
                res = k8 ? { width: 7680, height: 4320 } : ud ? { width: 3840, height: 2160 } : null;
                /* One exception anywhere and Shaka stops at 1920x1080, whatever the other call said. */
                if (threw) { res = null; } else { hwAnswer = res || (ud === false ? { width: 1920, height: 1080 } : null); }
            }
        }
        hwProbe = out.join("，") + " → Shaka 按 " + (res && res.width ? res.width + "x" + res.height : "1920x1080");
        return hwProbe;
    }

    /* 4K on a set that cannot say what its panel is (issue #26, 2026-12-31:
     * QN95B, Tizen 6.5, 大会员, nothing above 1080P+). webapis.productinfo
     * wants a privilege this app was never installed with, so every set before
     * Tizen 9 throws or has no such call; Shaka then takes 1920x1080 and throws
     * the 4K tier away *without asking the decoder* (measured with the vendored
     * Shaka on a desktop: isTypeSupported is never called with 3840). A Tizen
     * 6.0 set said yes to that same HEVC file in our own log line (dkkrv284).
     *
     * So where there is no answer, the decoder decides: Shaka's limit goes to
     * 3840x2160 and its sized isTypeSupported — the question YouTube asks these
     * sets — still drops what the set says no to. Not where the panel did
     * answer; not under Tizen 6.0, whose sets run with tens of MB free
     * (douyin-tizen, 12-31); not where the decoder says yes to any size.
     *
     * A yes can be wrong. Until ten seconds of 4K have moved on this set, one
     * decoder failure takes 4K away for the run and the video goes on at the
     * tier below (uhdGiveUp); the same with the app gone in the middle of the
     * first try. Twice, and it is not tried again for thirty days. */
    var UHD_KEY = "bili.uhd", UHD_REST = 30 * 86400000;
    var uhd = { on: false, off: false, proven: false, trying: false };
    function uhdNote(v) {
        try {
            if (v === undefined) { return JSON.parse(localStorage.getItem(UHD_KEY) || "{}") || {}; }
            if (v) { localStorage.setItem(UHD_KEY, JSON.stringify(v)); } else { localStorage.removeItem(UHD_KEY); }
        } catch (e) {}
        return {};
    }
    /* bilibili labels 4K as level 4.0 from the app endpoint and 5.x from the
     * web one; a yes to either will do, Shaka asks again per file. */
    function sizedYes(w, h) {
        return ["L153", "L120"].some(function (level) {
            try { return MediaSource.isTypeSupported('video/mp4; codecs="hvc1.1.6.' + level + '.90"; width=' + w + "; height=" + h + "; framerate=25"); }
            catch (e) { return false; }
        });
    }
    /* Put away while on trial, and killed there: not 4K's doing. */
    document.addEventListener("visibilitychange", function () { if (document.hidden) { uhdLeft(); } });
    function openUhd(player) {
        var m = /Tizen\s(\d+)/.exec(navigator.userAgent || ""), said = hardwareResolutionProbe();
        if (!m || hwAnswer || !player.setMaxHardwareResolution) { return; }
        var n = uhdNote(), why = "";
        if (n.trying) {          /* the app went away during the first try */
            n = { fails: (n.fails || 0) + 1, at: n.trying };
            uhdNote(n);
        }
        if (n.at && new Date().getTime() - n.at > UHD_REST) { n = {}; uhdNote(null); }
        if (Number(m[1]) < 6) { why = "Tizen 6.0 以下内存小，不放开"; }
        else if ((n.fails || 0) >= 2) { why = "这台放 4K 失败过 " + n.fails + " 次，先不试"; }
        else if (!sizedYes(3840, 2160)) { why = "解码器说放不了 HEVC 4K"; }
        else if (sizedYes(99999, 99999)) { why = "解码器对什么尺寸都说行，不能信"; }
        if (!why) { uhd.on = true; }
        log("4K：电视答不上面板分辨率（" + said + "），" + (why || "解码器说放得了 HEVC 4K，按解码器的来"));
    }
    /* Before every load: videos only. A live room goes through the same player
     * and keeps the limit it always had — over it, AVPlay takes the room. */
    function uhdLimit(player, video) {
        if (uhd.on) { player.setMaxHardwareResolution(video ? 3840 : 1920, video ? 2160 : 1080); }
    }
    /* Playing the 4K tier now, as far as anything here can tell. */
    function uhdPlaying() {
        var v = el("html5-video"), t = shakaPlayer ? currentVideoTrack(shakaPlayer) : null;
        return Math.min(v.videoWidth || 0, v.videoHeight || 0) > 1080 || !!(t && Math.min(t.width || 0, t.height || 0) > 1080);
    }
    var uhdMoved = 0;
    function uhdTick() {         /* every second the playhead moved */
        if (!uhd.on || uhd.proven || !uhdPlaying()) { return; }
        if (!uhd.trying) {
            uhd.trying = true;
            var n = uhdNote(); n.trying = new Date().getTime(); uhdNote(n);
        }
        if (++uhdMoved < 10) { return; }
        uhd.proven = true; uhd.trying = false;
        uhdNote(null);
        log("4K：放了 10 秒，这台放得了");
    }
    /* The viewer left, or the app was put away: not a failure. */
    function uhdLeft() {
        uhdMoved = 0;
        if (!uhd.trying) { return; }
        uhd.trying = false;
        var n = uhdNote(); delete n.trying; uhdNote(n.fails ? n : null);
    }
    /* A decoder failure while 4K is still on trial: the tier to go on at, or 0
     * when this is not that. */
    function uhdGiveUp(what, dash) {
        if (!uhd.on || uhd.proven || !uhdPlaying()) { return 0; }
        var below = tierBelow(withoutBadFiles(dash), 120);
        if (!below) { return 0; }
        var n = uhdNote();
        uhd.on = false; uhd.off = true; uhd.trying = false; uhdMoved = 0;
        uhdNote({ fails: (n.fails || 0) + 1, at: new Date().getTime() });
        shakaPlayer.setMaxHardwareResolution(1920, 1080);
        log("4K：" + what + "，这台放不了，这次运行不再给 4K（第 " + ((n.fails || 0) + 1) + " 次），换到 qn" + below);
        return below;
    }
    /* What Shaka is limited to, for noteTierCap. */
    function hardwareLimit() {
        if (!/Tizen/.test(navigator.userAgent || "")) { return { width: Infinity, height: Infinity }; }
        if (uhd.on) { return { width: 3840, height: 2160 }; }
        hardwareResolutionProbe();
        return !uhd.off && hwAnswer ? hwAnswer : { width: 1920, height: 1080 };
    }

    /* The decoder question Shaka's Tizen decodingInfo stand-in (BA()) asks:
     * the content type plus width/height/framerate/bitrate, to
     * MediaSource.isTypeSupported. */
    function sizedQuestion(r, answerOnly) {
        var fr = String(r.frameRate || "25"), f;
        if (fr.indexOf("/") > 0) { f = Number(fr.split("/")[0]) / (Number(fr.split("/")[1]) || 1); } else { f = Number(fr) || 25; }
        var q = 'video/mp4; codecs="' + r.codecs + '"; width=' + r.width + "; height=" + r.height +
                "; framerate=" + Math.round(f * 1000) / 1000 + "; bitrate=" + r.bandwidth;
        var a;
        try { a = MediaSource.isTypeSupported(q) ? "是" : "否"; } catch (e) { a = "抛错"; }
        if (answerOnly) { return a; }
        return r.width + "x" + r.height + " " + r.codecs + "@" + Math.round(f) + " " + Math.round(r.bandwidth / 1000) + "kbps=" + a;
    }

    /* Tiers this run's player could not use (qn → height), learned when a
     * manifest carried them and Shaka dropped them; the panel 「画质」 stops
     * offering them. A later manifest whose same tier is kept clears it. */
    var unusable = {}, tierToldFor = "";
    function noteTierCap(player) {
        var built = Mpd.builtVideos();
        if (!built.length) { return; }
        var variants = [];
        try { variants = (player.getManifest() || {}).variants || []; } catch (e) { return; }
        var present = {}, allowed = {}, i;
        for (i = 0; i < variants.length; i++) {
            var vs = variants[i] && variants[i].video;
            if (!vs) { continue; }
            var id = String(vs.originalId || vs.id);
            present[id] = true;
            if (variants[i].allowedByApplication !== false && variants[i].allowedByKeySystem !== false) { allowed[id] = true; }
        }
        /* Why a tier is missing. Shaka removes one over the hardware limit from
         * the manifest outright, before asking the decoder — until 12-31 this
         * line called those 「解码问询说不行」, and two weeks of logs pointed at
         * the decoder. The decoder is asked here, and what it does not refuse is
         * Shaka's own choice (a lower tier with more bits than the one above). */
        var limit = hardwareLimit(), overLimit = [], refused = [], notChosen = [], kept = null;
        for (i = 0; i < built.length; i++) {
            var key = String(built[i].id), b = built[i];
            if (allowed[key]) { if (!kept) { kept = b; } delete unusable[key]; continue; }
            unusable[key] = b.height;
            (present[key] || Math.max(b.width, b.height) > limit.width || Math.min(b.width, b.height) > limit.height ? overLimit
                : sizedQuestion(b, true) !== "是" ? refused : notChosen).push(b);
        }
        var gone = overLimit.concat(refused, notChosen);
        if (!gone.length) { return; }
        var top = built[0];
        emit("tiercap", { dropped: gone.map(function (r) { return r.id; }), kept: kept ? kept.id : 0 });
        var tellKey = badHostsScope + "|" + top.id + "|" + (kept ? kept.id : 0);
        if (tellKey === tierToldFor) { return; }
        tierToldFor = tellKey;
        function qns(list) { return list.map(function (r) { return "qn" + r.id; }).join("/"); }
        log("画质：清单最高 qn" + top.id + "（" + top.width + "x" + top.height + " " + top.codecs + "），播放器能用的最高 " +
            (kept ? "qn" + kept.id + "（" + kept.width + "x" + kept.height + "）" : "没有") +
            (overLimit.length ? "；超过面板分辨率上限 " + qns(overLimit) + "（" + (uhd.off ? "4K 放失败过，收回了" : hardwareResolutionProbe()) + "）" : "") +
            (refused.length ? "；解码器说放不了 " + qns(refused) : "") +
            (notChosen.length ? "；Shaka 挑档时去掉 " + qns(notChosen) + "（码率不比上一档低）" : "") +
            "；带尺寸问解码器：" + sizedQuestion(top));
    }

    function describeShakaError(e) {
        if (!e) { return "(no error object)"; }
        /* Shaka's own errors always carry a numeric category. Anything else is
         * a script error thrown inside the library or the engine — a TypeError,
         * a DOMException — and printed as code/category/severity it read
         * 「code=undefined category=undefined severity=undefined」 on a
         * Tizen 3.0 set (issue #5, 10-22), every load and every live room,
         * while the ladder above treated it as a refusal. Its name, message
         * and where it was thrown are the only evidence there is. */
        if (typeof e.category !== "number") { return describeScriptError(e); }
        var out = "code=" + e.code + " category=" + e.category +
                  " severity=" + e.severity;
        try {
            var d = e.data || [];
            for (var i = 0; i < d.length; i++) {
                var part = d[i];
                if (part && typeof part === "object") {
                    try { part = JSON.stringify(part).slice(0, 200); }
                    catch (e2) { part = "[object]"; }
                } else {
                    /* CDN refusals carry a whole HTML error page here, newlines
                     * included — printed raw, its tail lands in the collector as
                     * orphan lines with no timestamp (the untimestamped
                     * 「An error occur…」 lines of 08-06). One report, one line. */
                    part = String(part).replace(/\s+/g, " ");
                    /* A stream url is 800 characters of which about ten matter.
                     * Truncating it hid exactly the ten — three rounds of
                     * "why does the television get 403 where a browser gets
                     * 206" went unanswered because the parameters that differ
                     * were past the cut. */
                    if (part.indexOf("http") === 0 && part.indexOf("upgcxcode") > 0) {
                        part = summariseStreamUrl(part);
                    } else if (part.length > 400) {
                        /* Was 60 characters, which is how
                         * `CHUNK_DEMUXER_ERROR_APPEND_FAILED: RunSegmentParserLoop:
                         * str…(127 chars)` reached the collector all evening —
                         * the tail it cut carries the data size, the one number
                         * that says whether the segment arrived truncated. These
                         * strings are bounded (a few hundred characters); the
                         * 800-character monster this rule was written for is a
                         * stream url, and that goes through summariseStreamUrl
                         * above. */
                        part = part.slice(0, 400) + "…(" + part.length + " chars)";
                    }
                }
                out += " data[" + i + "]=" + part;
            }
        } catch (e3) {}
        return out;
    }

    /* 「不是 shaka 的错误 TypeError: … @ shaka-player.compiled.js:1234:56 < …」:
     * the first three frames as file:line:col, which point into the vendored
     * build even though its names are minified. */
    function describeScriptError(e) {
        var out = "不是 shaka 的错误 ";
        try {
            out += (e.name || typeof e) + (typeof e.code === "number" ? "(" + e.code + ")" : "") +
                   ": " + String(e.message !== undefined ? e.message : e).replace(/\s+/g, " ").slice(0, 300);
            var frames = String(e.stack || "").split("\n"), at = [];
            for (var i = 0; i < frames.length && at.length < 3; i++) {
                var m = /([^\/\s()]+:\d+:\d+)\)?\s*$/.exec(frames[i]);
                if (m) { at.push(m[1]); }
            }
            out += at.length ? " @ " + at.join(" < ") : " (没有调用栈)";
        } catch (e2) { out += "(读不出来)"; }
        return out;
    }

    function currentVideoTrack(player) {
        try {
            var tracks = player.getVariantTracks();
            for (var i = 0; i < tracks.length; i++) {
                if (tracks[i].active) { return tracks[i]; }
            }
        } catch (e) {}
        return null;
    }

    /* Fragmented MP4 is a run of moof+mdat boxes after the init segment, so
     * sequential byte ranges can be appended as-is — no sidx parsing needed to
     * get playback going, and memory stays bounded on long videos. */
    /* The single source of truth for which video representation is played, so
     * the quality badge cannot name a different one. */
    function pickDashVideo(dash) {
        /* Of 4K's two looks, the one the manifest will carry (Mpd.oneLook):
         * an episode lists 「SDR增强」 first, and 4K in its ordinary look would
         * have worn its name. */
        var list = Mpd.oneLook(dash.video || [], Settings.qnCap());
        return list.filter(function (s) {
            return s.codecs && s.codecs.indexOf("avc1") === 0;
        })[0] || list[0];
    }

    return {
        on: function (fn) { onEvent = fn; },
        /* qn ids this run's player dropped from a manifest that carried them
         * (noteTierCap): the panel 「画质」 does not offer them. */
        unusableQns: function () { return objectKeys(unusable).map(Number); },
        /* The steps of Shaka's Tizen hardware-resolution check on this set, for
         * --selftest (the log line only appears when a tier is dropped). */
        hardwareProbe: hardwareResolutionProbe,
        /* 自测 --uhd、uhd-verify：现在这台对 4K 是什么态度；force 当作答不上面板分辨率、从没试过。 */
        uhd: function (force) {
            if (force) {
                uhdNote(null); hwProbe = "自测：当作答不上来"; hwAnswer = null;
                uhd = { on: false, off: false, proven: false, trying: false }; uhdMoved = 0;
                var p = ensureShaka();
                if (p) { p.setMaxHardwareResolution(1920, 1080); openUhd(p); }
            }
            return { on: uhd.on, off: uhd.off, proven: uhd.proven, trying: uhd.trying, note: uhdNote(), playing: uhdPlaying() };
        },

        /* Both renderers must use the same TV-space rectangle. Remember it
         * through a stream rebuild: reset() may recreate the AVPlay object. */
        setViewport: function (x, y, w, h) {
            viewport = { x: x, y: y, w: w, h: h };
            if (obj) {
                obj.style.left = x + "px";
                obj.style.top = y + "px";
                obj.style.width = w + "px";
                obj.style.height = h + "px";
            }
            var v = el("html5-video");
            v.style.left = x + "px";
            v.style.top = y + "px";
            v.style.width = w + "px";
            v.style.height = h + "px";
            if (mode === "avplay") {
                try { webapis.avplay.setDisplayRect(x, y, w, h); } catch (e) {}
            }
        },

        /* The real playhead, in ms — video.currentTime, and what seeks write.
         * app.js's own lastKnownPosition freezes at 0 through a stall (no
         * timeupdate fires), so the strong-token rebuild must ask here for where
         * the viewer actually is, not there. When lastTime itself has been
         * zeroed by rebuild churn, lastDash.startMs carries where the ladder
         * was rebuilding *from* — which is where the viewer is; reset() clears
         * lastDash, so a stopped player still answers 0. */
        position: function () {
            /* Not `lastTime || …` — see haveTime. A zero somebody asked for is
             * a position; a zero nobody has written is not. */
            if (haveTime) { return lastTime; }
            return (lastDash && lastDash.startMs) || 0;
        },
        /* Whether the number above means anything. Callers that would otherwise
         * write `Player.position() || somethingElse` need this: that `||` is
         * the same falsy-zero trap one level up, and fixing only position()
         * would have changed nothing at all. */
        hasPosition: function () { return haveTime; },

        /* The clock starts when the button is pressed, which is before the
         * player is involved at all — so app.js owns starting it. */
        startTiming: startTiming,
        mark: mark,
        timings: timings,

        /* Build the player before anyone asks for it. It is kept for the life
         * of the app, so this is paid exactly once either way — the only
         * question is whether it is paid while the viewer is reading the grid
         * or while they are staring at a black screen waiting for the first
         * video. Called on a timer rather than at init so it lands after the
         * feed has painted. */
        prewarm: function () { withShakaScript(function (ok) { if (ok) { ensureShaka(); } }); },

        /* Route lessons live in the same per-video store as codec lessons but
         * are written by app.js, which owns routing: 「渐进式打平胜出」 sent
         * 平凡之路 to AVPlay for seven doomed seconds on every entry, because
         * the tie-break had no memory of the last defeat. */
        routeHint: function (cid) {
            var l = readLessons()[String(cid)];
            return (l && l.r) || "";
        },
        learnRoute: function (cid, route) {
            stashLessonFor(String(cid), { r: route });
        },
        /* 「This video needs the app-endpoint token」, with the aid the token
         * is minted from. Measured 2026-09-07: re-entering such a video 12
         * minutes later paid the web refusal again — 6 s (two hosts 403,
         * 3 s cooldown retry, 403) before escalating, and the bad-host lesson
         * made it *slower* (a known host teaches nothing, so the immediate
         * rebuild path is skipped). Token strength is a property of the
         * endpoint, not of the minute, but it shares the 6 h TTL: nothing
         * here is worth a second constant. Withdrawn (0) when the strong
         * fetch itself fails, so a bad lesson costs one entry, not a day. */
        /* File tokens known bad for this cid right now — this session's list
         * if it is this cid's, plus a lesson's still inside BAD_FILE_TTL. For
         * the strong-token path's choice of which family's headers to read
         * first: reading a family whose top file is banned lands on its
         * lower tiers with nothing yet read to compare against (22:11 that
         * evening: 720p hvc1 while the 1080p avc1 sat unread). */
        badFilesFor: function (cid) {
            var out = {}, now = new Date().getTime(), tok;
            if (String(cid) === badHostsScope) {
                for (tok in badFiles) {
                    if (badFiles.hasOwnProperty(tok) &&
                            (badFiles[tok] === true || now - badFiles[tok] <= BAD_FILE_TTL)) { out[tok] = 1; }
                }
            }
            var l = readLessons()[String(cid)];
            if (l && l.bf && now - (l.t || 0) <= BAD_FILE_TTL) {
                for (var i = 0; i < l.bf.length; i++) { out[l.bf[i]] = 1; }
            }
            return objectKeys(out);
        },
        strongHint: function (cid) {
            var l = readLessons()[String(cid)];
            return (l && l.s) || 0;
        },
        learnStrong: function (cid, aid) {
            stashLessonFor(String(cid), { s: aid || 0 });
        },
        /* B: the answer to a `tokenSwap` event — the strong manifest, or why
         * there is none (which falls back to the rebuild). */
        swapToken: swapToken,
        swapFailed: swapFailed,
        test: {
            fake403: function () {
                if (typeof SELFTEST !== "undefined" && SELFTEST) { fake403 = 1; }
            },
            fakeFailover: function () {
                if (typeof SELFTEST !== "undefined" && SELFTEST) { fakeFailover = 1; fakeNoMint = true; }
            },
            heldNow: function () {
                return { n: held.length, kb: Math.round(held.reduce(function (sum, h) { return sum + h.data.byteLength; }, 0) / 1024) };
            },
            endFakes: function () { fakeFailover = 0; fakeNoMint = false; },
            /* Seconds the file falls short of its declared length (0 ends the
             * pretence); answers how many ends the watchdog has called. */
            shortEnd: function (sec) {
                if (typeof SELFTEST !== "undefined" && SELFTEST && arguments.length) { shortEnd = sec || 0; }
                return endsCalled;
            },
            swapInfo: function () {
                return { pending: !!swapPending, swapped: !!tokenSwap, fakeLeft: fake403, mode: mode,
                         failoverLeft: fakeFailover, failovers: failoverRefusals };
            }
        },

        playProgressive: function (url, startMs) { reset(); playAvplay(url, startMs); },
        playLive: playLive,
        /* What the MSE live watchdog in app.js reads each second: the playhead,
         * and enough around it to tell a playlist that stopped growing (the
         * live edge standing still) from bytes that arrived and are not being
         * shown (seconds buffered ahead, readyState). */
        liveProgress: function () {
            if (mode !== "live") { return null; }
            var v = el("html5-video"), edge = -1, buffering = false;
            try {
                if (shakaPlayer) {
                    edge = shakaPlayer.seekRange().end;
                    buffering = !!shakaPlayer.isBuffering();
                }
            } catch (e) {}
            return { t: v.currentTime || 0, ahead: bufferedAhead(v), ranges: bufferedRanges(v),
                     readyState: v.readyState, edge: edge, buffering: buffering };
        },
        /* 直播 through AVPlay, from an HLS-TS playlist: for an engine whose MSE
         * cannot decode the live fMP4 (Tizen 3.0, issue #5). The AVPlay
         * listener's events are the same ones app.js already reads for live. */
        playLiveNative: function (url) { reset(); mark("manifest"); playAvplay(url, 0, { bufferSec: 3, live: true }); },
        playDash: function (dash, startMs) {
            reset();
            /* Half a second goes missing between `playurl` and `manifest` and
             * has done since before Shaka. `reset()` is the only thing in
             * there besides building the manifest, and it calls into AVPlay —
             * whose stop/close are native and are not free even when nothing
             * is playing. Split the mark rather than guess at it. */
            mark("teardown");
            playDashWithShaka(dash, startMs);
        },

        pause: function () {
            cancelHoldRate("pause");
            userPaused = true;
            if (mode === "avplay") { try { webapis.avplay.pause(); } catch (e) {} }
            else if (mode === "mse" || mode === "live") { el("html5-video").pause(); }
        },
        resume: function () {
            userPaused = false;
            watchdogSeen = -1;
            watchdogPos = -1;
            watchdogAt = new Date().getTime();
            if (mode === "avplay") { try { webapis.avplay.play(); } catch (e) {} }
            else if (mode === "mse" || mode === "live") { el("html5-video").play(); }
        },
        /* What the viewer pressed, as opposed to what the element reports — the
         * element is paused for the whole of a load, and code that hides chrome
         * or watches for stalls has to tell those two apart. */
        userPaused: function () { return userPaused; },
        /* The speeds this route can do: AVPlay only whole numbers. */
        rates: function () { return mode === "avplay" ? [1, 2] : [0.75, 1, 1.25, 1.5, 2]; },
        /* The viewer's choice, for the panel: the hold-OK boost is not in it.
         * A 1.5x chosen on DASH is still 1x on AVPlay. */
        rate: chosenRate,
        /* What is playing right now, boost included — for the danmaku clock. */
        effectiveRate: function () { return heldRate || chosenRate(); },
        canHoldRate: canHoldRate,
        holdRate: function (r) {
            if (r !== 2 || !canHoldRate()) { return false; }
            var before = heldRate || playRate;
            heldRate = r;
            if (before === r || applyRate()) { return true; }
            heldRate = 0;
            applyRate();
            return false;
        },
        releaseHoldRate: releaseHoldRate,
        setRate: function (r) {
            cancelHoldRate("speed choice");
            var before = playRate;
            playRate = r;
            if (!applyRate()) { playRate = before; return false; }
            log("倍速 " + before + "x → " + r + "x");
            return true;
        },
        /* Playing on MSE with no rescue under way and a comfortable buffer —
         * the one state in which app.js may spend the link on a prefetch
         * while a video plays. AVPlay says nothing about its buffer, so it
         * is never "steady" here: no evidence, no extra requests. */
        steady: function () { return steadyWhy() === ""; },
        restBuffered: restBuffered,
        /* See 「an opening already in memory」. `url` with its query or without. */
        hold: function (url, from, data) { held.push({ path: swapPathOf(url), from: from, data: data }); },
        dropHeld: function () {
            var was = heldUsed;
            held = []; heldTickets = {}; heldUsed = { n: 0, bytes: 0 };
            return was;
        },
        /* The tier on screen, as bilibili numbers it; 0 when there is none to name. */
        nowQn: function () {
            var t = mode === "mse" && shakaPlayer ? currentVideoTrack(shakaPlayer) : null;
            return t ? Number(t.originalVideoId || t.id) || 0 : 0;
        },
        /* The short side of the picture on screen, 0 when not known. Not the
         * tier being fetched: that one is up to a whole buffer ahead of what
         * the viewer sees. */
        shownHeight: function () { return mode === "mse" ? onScreen : 0; },
        loweredBy: function () { return loweredBy; },
        appSeeks: function () { return appSeeks; },
        /* Waiting for the television's own network to come back (netRescue). */
        netWaiting: function () { return !!netWait && netWait === mseGeneration; },
        /* What the link looked like at a stop: no urls, no titles. */
        netInfo: function () {
            var out = "";
            try {
                var v = el("html5-video"), st = (mode === "mse" && shakaPlayer && shakaPlayer.getStats()) || {};
                out = (st.height ? st.width + "x" + st.height + " " : mode + " ") +
                      (st.estimatedBandwidth ? "估 " + Math.round(st.estimatedBandwidth / 1000) + "kbps " : "") +
                      (mode === "mse" ? "前方 " + bufferedAhead(v).toFixed(1) + "s readyState=" + v.readyState + " " : "") +
                      (lastSegReq && lastSegReq.uri ? hostOf(lastSegReq.uri) : "");
            } catch (e) {}
            return out.replace(/\s+$/, "");
        },
        /* The set stopped decoding, whatever it is given (see noteDecoderFail). */
        decoderDead: decoderDead,
        /* "" when steady, otherwise what failed — for the 预取=无 note. */
        steadyWhy: steadyWhy,
        isPaused: function () {
            if (mode === "avplay") {
                try { return webapis.avplay.getState() === "PAUSED"; } catch (e) { return false; }
            }
            if (mode === "mse") { return el("html5-video").paused; }
            return true;
        },
        /* Seeking is now unconditional. It used to be refused unless the target
         * was already buffered, because a hand-rolled reader had no way to know
         * which byte a given second lived at; the player fetches what it needs
         * and "seek-refused" no longer happens. */
        seekBy: function (deltaMs) {
            var target = Math.max(0, lastTime + deltaMs);
            if (duration) { target = Math.min(target, duration - 2000); }
            noteAppSeek(target);
            if (mode === "avplay") { try { webapis.avplay.seekTo(target); } catch (e) {} }
            else if (mode === "mse" && loadPending) { pendingSeekMs = target; }
            else if (mode === "mse") { seekElement(target / 1000); }
            lastTime = target;
            haveTime = true;
            emit("time", { position: target, duration: duration });
        },
        /* Absolute seek, for the scrub bar. seekBy stays for the +/-10 s keys. */
        seekTo: function (ms) {
            var target = Math.max(0, ms);
            if (duration) { target = Math.min(target, duration - 2000); }
            noteAppSeek(target);
            if (mode === "avplay") { try { webapis.avplay.seekTo(target); } catch (e) {} }
            else if (mode === "mse" && loadPending) { pendingSeekMs = target; }
            else if (mode === "mse") { seekElement(target / 1000); }
            lastTime = target;
            haveTime = true;
            emit("time", { position: target, duration: duration });
        },

        /* How much is ready to play, so the bar can show it. */
        bufferedMs: function () {
            if (mode === "avplay") {
                /* AVPlay exposes no buffered range; report the playhead so the
                 * bar simply shows no lead rather than a wrong one. */
                return lastTime;
            }
            if (mode === "mse") {
                var v = el("html5-video");
                try {
                    if (v.buffered && v.buffered.length) {
                        return v.buffered.end(v.buffered.length - 1) * 1000;
                    }
                } catch (e) {}
            }
            return 0;
        },

        durationMs: function () { return duration; },
        pickDashVideo: pickDashVideo,
        stop: function () { reset(true); },
        lastUnload: function () { return lastUnload; },
        mode: function () { return mode; }
    };
})();
