# bilibili on Samsung TV

**[中文](README.md) · English**

A bilibili client for Samsung Tizen TVs, used with the remote. The TV connects
to bilibili directly, with no server in between, and your credentials stay on
the TV.

Several accounts can be signed in on one TV, each with its own watch history,
and a video you started on your phone can be continued on the TV.

> LG webOS TVs already have [bili-webos](https://github.com/asdf17128/bili-webos);
> there was nothing like it for Samsung TVs, so I wrote this.
>
> **Not affiliated with bilibili or Samsung.** Personal project, MIT.
>
> Sibling projects: [douyin-tizen](https://github.com/titlog/douyin-tizen) (Douyin on Samsung TVs) and
> [telegram-tizen](https://github.com/titlog/telegram-tizen) (the videos in your Telegram groups and channels).

|  |  |
|---|---|
| ![Home](docs/screenshots/01-home.jpg) | ![Playback](docs/screenshots/03-player-danmaku.jpg) |
| Three large cards per row; signed in, the first row is 「continue watching」 and the cursor starts there | Danmaku drift right to left without overlapping, and pause and change speed with the video; scrubbing with thumbnail previews; up to 1080p H.265 when signed in, 4K with a 大会员 (premium) account |
| ![Panel](docs/screenshots/04-panel.jpg) | ![Comments](docs/screenshots/05-comments.jpg) |
| Press down while playing for the panel — **the video keeps running**: danmaku on/off, like, coin, favourite, comments and speed in one row, a follow button by the uploader; parts, the collection (long ones folded into ranges of 50, listed on the right) and related videos. Back from a related video or the uploader's page returns to the video you were watching | Comments and replies beside the video, which keeps playing |
| ![Settings](docs/screenshots/06-settings.jpg) | ![Search](docs/screenshots/02-search.jpg) |
| Settings: autoplay, subtitles, danmaku, quality cap, clearing watch history, self-update, diagnostic logs, and cards per row to suit the TV's size and viewing distance | Search, with the TV's own Chinese IME one button away |
| ![Live](docs/screenshots/07-live.jpg) | ![Top bar](docs/screenshots/08-bar.jpg) |
| Live: the streamers you follow who are on come first, then the whole site by popularity; inside, up and down change room like channels | Your own top bar: pick a tab up and move it left or right, take it off with down, add from the row below with one press |

## Will it run on my TV

| | |
|---|---|
| **Verified** | Samsung 2023 65" **CU7090**, firmware Tizen 9.0 (Chromium 120). Development and testing happen on this set |
| **Community-tested** | Samsung 2020 55" **Q90T**, Tizen 5.5 (Chromium 69), tested by the author of [PR #2](https://github.com/titlog/bilibili-tizen/pull/2) on their own branch; support for older systems like Tizen 5.5 was added in that PR |
| **Community-tested** | Samsung 2020 55" **Q60T**, Tizen 5.5 (Chromium 69). Runs smoothly ([#21](https://github.com/titlog/bilibili-tizen/issues/21)) |
| **Community-tested** | Samsung 2018 49" **UA49NU7100**, Tizen 4.0 (Chromium 56). 1.4.0 installed from source works ([#4](https://github.com/titlog/bilibili-tizen/issues/4)) |
| **Community-tested** | Samsung 2018 75" **Q8C**, Tizen 3.0 (Chromium 47). Videos play from 1.3.4, live streams from 1.3.6 ([#5](https://github.com/titlog/bilibili-tizen/issues/5)) |
| **In use** | Samsung sets from 2020 onwards (Tizen 5.5+): the diagnostic logs show sets on Tizen 5.5, 6.0, 6.5, 8.0, 9.0 and 10.0 playing normally |
| **In use** | Samsung sets from 2017–2019 (Tizen 3.0–5.0, Chromium 47–63), installable from 1.2.5: the diagnostic logs show sets on 3.0, 4.0 and 5.0 playing normally too |
| **No** | Non-Samsung sets; Samsung models from 2016 and earlier (Tizen 2.x): the engine is too old for bilibili's current streams (tried by a Tizen 2.4 owner in [#17](https://github.com/titlog/bilibili-tizen/issues/17)), and the package needs Tizen 3.0 or later |

The two "In use" rows come from the diagnostic logs: they are on by default,
and a problem report includes the engine version and the codecs the TV supports.
**If it works or fails on another model, please open an issue with the model and
firmware version**, and I'll add it to the table.

## Install

Samsung's store does not accept third-party clients for other people's services
(it pulled the unofficial Twitch app in 2019 for exactly that), so this is
sideloaded. **You only do this once**; after that the app opens from the TV like any
other, and installs new versions itself (from 1.2.0 on). There are two ways:

| | Release package (recommended) | From source |
|---|---|---|
| For | Watching bilibili on the TV | Changing the code, reading diagnostics |
| Needs | A computer (Windows / macOS / Linux) **or an Android phone** with [Apps2Samsung](https://github.com/Apps2Samsung/Apps2Samsung) | macOS, Node 22.13+, Python 3, Tizen Studio CLI |
| Upgrade | Automatic from 1.2.0 on; older versions: install again with Apps2Samsung | Automatic from 1.2.0 on too; or `git pull`, run `deploy.sh` again |

**From 1.2.0 on, the app updates itself**: a minute after every launch, when
nothing is playing, it checks for a new version, then every 6 hours while open; it downloads a
newer version, verifies its signature and runs it from the next launch; a version
that fails to start falls back to the one installed.

- **"The next launch" means really quitting and reopening it**: press Back on the
  推荐 (recommended) page to quit the app, then open it again from the TV's home
  screen. Pressing Home to switch to another app, or turning the TV off and on,
  usually just suspends the app, and it comes back on the same version.
- The 设置 (settings) tab can switch self-update off and check now; the line
  below says which version is installed, which is running and which is
  downloaded.
- Built from source and changed the code? Switch self-update off in 设置, or the
  next higher version in this repository replaces your code on the next launch.
- Versions before 1.2.0 (and going back to an older version) upgrade by hand.

**Both ways start here:** enable Developer Mode on the TV — on the Apps screen,
type `12345` with the remote, switch it on, and set Host PC IP to the computer or
phone you will install from — then **power-cycle the set completely**. Without
that the registration does not take, and the symptom is the TV not being found,
or connections timing out silently.

Both ways also need a Samsung account (free to create): the first install asks
you to sign in, to get this TV a certificate, and that is all.

### Release package

1. Install [Apps2Samsung](https://github.com/Apps2Samsung/Apps2Samsung/releases),
   desktop or Android.
2. Open it and select your TV (enter its IP if it is not listed).
3. Find **bilibili** in its app list (the community catalog) and install it. The
   first time, it asks you to sign in to Samsung and issues the certificate for
   this TV.

The community catalog picks up the latest release from here once a day. For a
version it has not picked up yet, or a specific one, download
`bilibili-tizen-<version>.wgt` from
[Releases](https://github.com/titlog/bilibili-tizen/releases/latest) and choose a
custom `.wgt` in step 3 instead.

The package is re-signed with your own certificate on install, so the same file
works for everyone.

**Only an iPhone?** Apps2Samsung has no iOS version; sideloading takes a computer
or an Android phone. It is needed once (after that the TV installs new versions
itself), so borrowing a computer for the install is enough.

### From source

You need Node 22.13 or newer (`node --version`), Python 3, and the
[Tizen Studio](https://developer.tizen.org/development/tizen-studio/download)
command-line tools (**not the IDE**). Samsung sets from 2023 on only accept
Samsung-issued distributor certificates — the ones that ship with Tizen Studio
all fail with `Invalid certificate chain` — and the certificate is bound to the
TV's DUID. `setup.sh` opens the Samsung account login and requests that
certificate for you, without Eclipse, sudo or the certificate manager GUI.

```bash
git clone https://github.com/titlog/bilibili-tizen.git && cd bilibili-tizen
zsh tools/setup.sh      # once: installs the packages, finds the TV, reads its DUID, issues the certificate; config lives outside the repo
zsh tools/deploy.sh     # check, sign, install, launch — about 15 seconds
```

> **Do not switch between the two.** They sign with different certificates, and
> the TV will not let a package signed with one replace the same app signed with
> the other. To switch, delete the app on the TV first, then install — that wipes
> the QR sign-ins and local watch history, so accounts need scanning again;
> progress already reported to the bilibili account is kept.

> If you only need the certificate, the certificate part is also available as a
> separate tool, **[samsung-tv-cert](https://github.com/titlog/samsung-tv-cert)**
> [![npm](https://img.shields.io/npm/v/samsung-tv-cert.svg)](https://www.npmjs.com/package/samsung-tv-cert):
> `npx samsung-tv-cert --duid <your DUID>`. It works for Jellyfin, community
> Twitch, or anything else you sideload onto a Samsung TV.

## Accounts and privacy

- QR sign-in, any number of accounts, switching needs no rescan.
- **Credentials are stored only in the TV's local storage.** The app has no
  analytics, ads or third-party SDKs. Stream URLs come pre-signed by bilibili,
  so media requests don't carry your account.
- Watch progress is reported back to bilibili (every 30 s), so the phone and the
  web can pick up where the TV left off — and vice versa.
- Like, coin and favourite write to your bilibili account, and only when you pick
  them on the TV; a coin cannot be taken back, so you pick how many first.
- Sign-in uses the **TV login** by default, signed with the official TV client's
  appkey; multiple accounts and progress reporting depend on it. It also means
  bilibili sees your client as the official TV client. If you'd rather not, you
  can use the web QR sign-in instead, but then only one account works and
  progress isn't reported. The differences are in [`docs/登录路径.md`](docs/登录路径.md) (Chinese).
- An expired token means scanning again (token refresh isn't implemented,
  because its endpoint hasn't been verified).
- **Diagnostic logs (from 1.3.2)**: when something goes wrong, or when playback
  keeps stopping to buffer (from 1.6.16) or keeps falling from 4K to a lower
  quality (from 1.6.18; at most once a day for the two together), the app
  sends the developer the information needed to find out why, and nothing that
  identifies you. It can be switched off in 设置 (settings); when reporting a problem, quote
  the TV's code shown there.
- Builds installed from source send diagnostic logs the same way as the release
  package (from 1.4.1), and can be switched off in 设置; or put `BILI_DIAG_TO=off`
  in `~/.bilibili-tizen.conf` and the builds you install send none.

## What it does and doesn't do

**Does**: recommendations / live / popular / rankings / anime / zones / dynamic feed /
watch-later / search with the TV's own Chinese IME, multi-part uploads, resume
(remembers which part, picks up from the phone), autoplay next, scrub previews,
parts and related videos over a running video, uploader pages (press the
uploader's name in the panel, or 右 on the end-of-video screen, for everything
they have posted; 返回 goes back to the tab you came from). It takes about
**2.5–3.5 s** from pressing OK to a picture, 1080p H.265.

**Anime** (番剧 in the top bar): whole series as posters, with their score and latest
episode; the popular ones come first, then everything you can watch where you
are. OK carries on with the episode you watched last, and the playback panel lists
the rest. Chinese animation (国创), films (电影), TV drama (电视剧) and documentaries
(纪录片) have the same page: add them to the top bar in 设置. Titles marked 大会员 need
a bilibili membership.

**Live** (直播 in the top bar): the streamers you follow who are live come first,
then everything live on the site by popularity; inside a room, up and down change
room the way a TV changes channel (a setting makes up / down open a room list
instead, switching only on OK). Signed out it is 720p. **Live danmaku** are on by
default; left / right open a small panel for their amount, opacity and size, and the
room's quality. **Your own top bar**: in 设置, add or remove 直播, 动态, 我的, 稍后, 热门, 排行,
番剧, 国创, 电影, 电视剧, 纪录片 and any of the 30 zones, and put them in your own order (推荐 stays first, 搜索
and 设置 last); the bar slides sideways with the focus when it does not fit. Multi-part
uploads list their parts in one sliding row in the playback panel.

Also: danmaku (off / sparse / standard / dense, in 设置; on/off in the panel);
collections (合集 — tiled in the panel, folded into ranges of 50 past that with
the range listed on the right, and the next episode plays when one ends);
following uploaders (in the panel and on their page); a quality cap (highest by default: 4K for 大会员 accounts) and
clearing this set's watch history; favourite folders and followed uploaders under 「我的」; comments (with
replies) beside the running video; subtitles; like, coin and favourite (three
buttons in the playback panel, as on the web page — 投币 asks how many coins in
the row below and likes too; holding OK on a card still works); and a
「设置」 tab — autoplay next, subtitles on/off, and cards per row (3 / 4 / 5, to
suit how big the TV is and how far the sofa). These come from
[PR #2](https://github.com/titlog/bilibili-tizen/pull/2).

The playback panel also has a row of **quality · subtitles · autoplay**: quality applies to the video you are watching only, or to every episode of the season for a series (it carries on from where it was and leaves the quality cap in settings alone), and is where 4K's "SDR 增强" (SDR enhanced) is picked on the series that have it; subtitles can be switched on or off and a track picked, and the language you pick is remembered (human subtitles first within a language); autoplay is one press, and for a series it has the opening of the next episode loaded before this one ends. Back collapses the choices first, then closes the panel. This row comes from PRs #11 and #18.

**Does not**:
- **Casting from the phone.** A cast receiver has to listen on a network port,
  and a Tizen web app can't. Watch-later works instead: add a video on the phone,
  open it on the TV.
- **Liking or posting comments.** The TV's direct calls to the comment write endpoints are refused (403); comments are read-only.

## FAQ

**The TV is not found, or `sdb` cannot reach it.** Is the IP registered in
Developer Mode the *current* IP of the computer (or phone) you install from, and
did you power-cycle the set after changing it? A DHCP change means re-registering.

**`Invalid certificate chain` (from source).** You are using a Tizen-bundled
certificate. Run `zsh tools/setup.sh` for a Samsung-issued one.

**You already made a signing profile in Tizen Studio's Certificate Manager.** No
need to edit the scripts: put `BILI_PROFILE="<profile name>"` in
`~/.bilibili-tizen.conf` and `deploy.sh` signs with it instead of the
certificates `setup.sh` issues.

**The install says the TV already has this app signed with a different
certificate.** It was installed the other way; see "Do not switch between the
two" above.

**A video will not open: 「视频流被拒绝（403）」.** Usually CDN throttling or a
per-file refusal. The app rotates mirrors, escalates the token, switches codec
family and drops tiers on its own; the message means all of that was tried. Wait
a few minutes or pick another video.

**The dynamic feed / watch-later tab is empty.** Both need a signed-in account;
scan from 「我的」 first.

**A code change has no effect.** Check the boot line the TV reports; `deploy.sh`
derives the package name from `config.xml`, so after renaming the app make sure
it is pushing the new package.

## For developers: platform quirks

Each of these took at least a day to figure out, and I couldn't find them
written down anywhere else:

- **bilibili needs no `Referer`, but rejects by UA.** With `curl`'s default UA,
  every response looks like it wants a Referer, which nearly led to adding a
  proxy that wasn't needed.
- **A web app on this firmware can't send a `Cookie` header.** Chromium 120
  ignores restricted headers, so the signed-in session goes in the query as
  `access_key`. The earlier conclusion that it could was tested with only one
  account signed in, so the test couldn't tell the difference.
- **A video that plays on the phone but not on the TV: it comes down to
  playurl's `platform` parameter.** Tokens from the web endpoint are refused (403)
  by some CDN nodes; tokens from the app endpoint are accepted.
- **AVPlay plays DASH, but only from a manifest served over HTTP**, and a web app
  can't listen on a port, so DASH goes through MSE. That's also why casting isn't
  possible.
- **Switching CDN nodes doesn't work, throttling is per IP, and mirrors can only
  be reordered, not dropped.** Which mirrors fail changes from day to day: the
  same host returned 403 all evening and worked fine the next.

The details for each are in [`docs/平台坑.md`](docs/平台坑.md) (Chinese).
[`CLAUDE.md`](CLAUDE.md) has the current conclusions and how to deploy and debug;
measurements, how to read the logs and the investigations (including conclusions
that were later overturned) are in [`docs/`](docs/) by topic, with an index at the
top of CLAUDE.md (all in Chinese).

## Layout

```
app/          the client (ES5, IIFE, no build step)
  vendor/     Shaka Player, precompiled, checked in
spike/        the rigs that established the platform facts
tools/
  setup.sh            once: your TV, your certificate
  deploy.sh           check, sign, install, launch
  release.sh          build the release package: from HEAD, no diagnostics address, no personal certificate
  check.sh            the checks deploy and release share; any failure refuses to package
  samsung-cert.mjs    Samsung certificate issuance without a GUI
  devserver.mjs       run the client in a desktop browser (screenshots, UI work without deploying)
  collect.mjs         diagnostics collector on :8099
  lint.mjs            catches calls to things that do not exist
  *-verify.mjs        manifest / accounts / md5 / QR / interaction APIs / hold-to-open
                      navigation / old-engine layout — any failure refuses to ship
docs/         investigations and measurements by topic: playback and CDN, the log-line table, accounts, UI, self-update…
CLAUDE.md     what is currently true, deploying and debugging, the traps (with a map of docs/)
```

## Debugging

On a retail TV the usual debugging tools are switched off: `dlog` returns
nothing, the Web Inspector port never opens, and `sdb shell` is `closed`. So the
app sends its own logs: `tools/collect.mjs` listens on 8099, and `deploy.sh`
writes its address into the build.

```bash
node tools/collect.mjs | tee /tmp/bili.log   # terminal 1, first
zsh tools/deploy.sh                          # terminal 2
```

With no collector the reports fail silently; after five failures in a row the
app sleeps five minutes and tries again, so a collector started late receives
lines within five minutes, and a redeploy restores it at once.

```bash
zsh tools/deploy.sh --selftest
```

goes through the whole app on the TV by itself (grid, playback, panel,
scrolling, scrubbing, long seeks across the buffer, pause, resume, exit,
accounts, settings, favourites and followings, comments, subtitles) and reports
each step, so nobody has to sit at the TV. Install a normal build again when it
is done.

## Licence

MIT. bilibili is a trademark of its owner; this project is not affiliated. The
precompiled Shaka Player in `app/vendor/` carries third-party code under
Apache-2.0, MIT and BSD-3-Clause; see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
