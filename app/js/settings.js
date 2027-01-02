/* Preferences that outlive a session. Small enough not to warrant more. */
var Settings = (function () {
    "use strict";
    var KEY = "bili.settings";
    var data = null;

    function load() {
        if (data) { return data; }
        try { data = JSON.parse(localStorage.getItem(KEY) || "{}"); }
        catch (e) { data = {}; }
        if (!data || typeof data !== "object" || Array.isArray(data)) { data = {}; }
        return data;
    }

    /* 画质上限（设置页「画质」，2026-10-18 起；此前是 config.js 里写死的 PREFERRED_QN = 80）。
     * 默认 4K：账号拿不到的档 bilibili 根本不给 —— 非大会员的 dash.video 只到 1080P（「4K 查过了」那节的表），
     * 所以默认值只在大会员身上起作用，其他人和以前一模一样。8K / HDR / 杜比视界不在选项里：这台电视 4K、
     * 那几档要别的 fnval 位和色彩处理，没验证过。 */
    var QN_STEPS = [120, 112, 80, 64, 32];
    /* 「SDR增强」(#26): 4K in another look. The panel offers it on the episodes
     * that have it; a television-wide setting for what most videos do not
     * have would only be a second name for 4K. */
    var QN_PICK_ONLY = 122;
    /* 播放面板「画质」(11-08): the playing video's own cap, set and cleared by
     * app.js. Never stored — it is not a preference of this television — but
     * it lives here so that everything that asks qnCap(), player.js's manifest
     * build included, gets the cap of the video on screen. */
    var videoCap = 0;

    function language(track) {
        var lang = String((track || {}).lan || "").toLowerCase().replace(/^ai-/, "");
        /* Bilibili calls AI simplified Chinese ai-zh, but human tracks zh-CN. */
        if (/^(zh|zh-cn|zh-sg|zh-hans)$/.test(lang)) { return "zh-hans"; }
        if (/^(zh-tw|zh-hk|zh-hant)$/.test(lang)) { return "zh-hant"; }
        if (lang === "en" || lang.indexOf("en-") === 0) { return "en"; }
        return lang;
    }

    return {
        qnSteps: function () { return QN_STEPS.slice(); },
        /* The settings page's cap. */
        savedQnCap: function () {
            var q = Number(this.get("maxQn", 120));
            return QN_STEPS.indexOf(q) >= 0 ? q : 120;
        },
        /* The cap for what plays now: the video's own pick, else the saved one. */
        qnCap: function () { return videoCap || this.savedQnCap(); },
        setVideoQnCap: function (q) {
            q = Number(q) || 0;
            videoCap = QN_STEPS.indexOf(q) >= 0 || q === QN_PICK_ONLY ? q : 0;
        },
        subtitleLanguage: function () {
            var lang = this.get("subtitleLanguage", "");
            return typeof lang === "string" && /^[a-z0-9-]{1,32}$/.test(lang) ? language({ lan: lang }) : "";
        },
        subtitleLanguageOf: language,
        chooseSubtitle: function (tracks) {
            var preferred = this.subtitleLanguage(), best = null, score = -1, bestAI = false;
            for (var i = 0; i < tracks.length; i++) {
                var t = tracks[i];
                if (!t || !t.subtitle_url) { continue; }
                var lang = language(t), ai = !!t.ai_type || /^ai-/.test(t.lan || "");
                /* Keep the original fallback language: human Chinese, AI
                 * Chinese, then the first other language. Human preference
                 * must not promote a different non-Chinese language. */
                var rank = preferred && lang === preferred ? 100 : /^zh/.test(lang) ? (ai ? 2 : 3) : 1;
                if (rank > score || (rank === score && lang === language(best) && bestAI && !ai)) {
                    best = t; score = rank; bestAI = ai;
                }
            }
            return best;
        },
        get: function (k, fallback) {
            var v = load()[k];
            return v === undefined ? fallback : v;
        },
        set: function (k, v) {
            load()[k] = v;
            try { localStorage.setItem(KEY, JSON.stringify(data)); } catch (e) {}
        }
    };
})();
