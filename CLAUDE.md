# 三星电视（Tizen）上的 bilibili 客户端

给客厅那台三星电视做的 bilibili 客户端。`app/` 是客户端本体：浏览、搜索、扫码
登录、播放。`spike/` 是当初摸清平台能力的诊断工装，不参与发布，但要重新验证一个
媒体层的问题时，它仍然是最快的路径。

**这份文件只放现在成立的结论和每次都要的操作。** 排查经过、现象、测量表格在 `docs/`
（见「文档地图」）；每条规矩后面的「→」指向它的出处。改了行为，就改这里的结论，把经过
写进对应的 docs 文件 —— 不要再往这里追加流水账。**不要凭直觉重新推导，也不要相信任何
没有附带测量的说法**：这个项目好几次被「说得通的机制」带偏，见「踩过的坑」。

## 目标设备

这份文档里所有的测量都来自同一台参考机。**换一台电视之前，先怀疑数字，别怀疑
结论** —— 平台行为（哪些 API 存在、哪条投递路径能用）在同代机型上是一致的，而带宽、
到画面时间这类数字是这一台的。

| | |
|---|---|
| 型号 | 三星 2023 年款 65 吋（`CU7090` 系列） |
| 固件 | **Tizen 9.0，Chromium 120** —— 已经升级过，不是出厂那一版，见「约定」 |
| Wi-Fi | 5 GHz，协商速率 433 Mbit（1×1 天线），RSSI −43 —— 全屋信号最好的一台，也是链路最慢的一台 |

具体的电视地址、型号串、DUID 和网卡**不写在这里,也不写在脚本里** ——
`zsh tools/setup.sh` 问一次，写进 `~/.bilibili-tizen.conf`（仓库外，权限 600），
`deploy.sh` 每次读取。

开发者模式要开，并且把开发机地址登记进去。sdb 连不上时先查这条登记 —— 电视只接受
那一个地址，而且改完要**完整断电重启**才生效。

## 文档地图

| 文件 | 里面是什么 |
|---|---|
| `docs/播放与CDN.md` | 播放路径实测表、Referer/UA、Shaka 配置为什么是这些数、换节点为什么不行、限流、传输形状、网页端参照、按文件/稿件的歧视、强令牌（含 10-20 的三处提速和换令牌的边界）、两个悬案 |
| `docs/播放流令牌-app端点根治.md` | `platform` 决定令牌强度的完整排查 |
| `docs/播放-启动与编码.md` | 到画面时间去哪了、预取预热、默认编码族 H.265 / AV1 的来回 |
| `docs/调试与日志.md` | 日志通道、启动行、**播放日志对照表**（每行日志回答什么问题）、无人值守自测 |
| `docs/踩过的坑.md` | 下面「踩过的坑」每一条的原始经过 |
| `docs/账号与登录.md` | 多账号、`Cookie` 头被丢、access_key、写接口、Token 续期；另见 `docs/登录路径.md` |
| `docs/界面与交互.md` | 浏览、搜索、UP 主页、返回栈、面板（三个按钮、排法、合集分 P 折叠、关注）、顶栏、番剧（两个 playurl 对各种集答什么、为什么不中途换路）、长按确认临时 2 倍速 |
| `docs/历史续播与唤醒.md` | 观看记录合并与上报、继续观看、下架稿件、续播点、关机再开机 |
| `docs/功能-弹幕直播画质投屏.md` | 投屏为什么做不了、稍后再看、4K / 画质上限、弹幕、直播 |
| `docs/自动更新.md` | 可行性探测、签名与信任根、坏了怎么退回、发布一版的步骤 |
| `docs/部署与发布.md` | 部署脚本、发布包（签名、读回验证）、证书 |
| `docs/约定.md` | 「约定」一节的原文 |
| `docs/平台坑.md` | 平台层面的坑（space 接口被 IP 闸等） |

## 部署

```bash
zsh tools/setup.sh              # 只跑一次：这台电视、这台电脑、证书
node tools/collect.mjs | tee /tmp/bili.log   # 终端 1，一直开着（收集器不落盘，要回读就 tee）
zsh tools/deploy.sh             # 终端 2：检查、签名、安装、启动（约 15 秒）
zsh tools/deploy.sh --selftest  # 同上，构建自己走一遍全流程并上报（约 4 分钟，会自己放视频）
zsh tools/deploy.sh --tokenswap # 只测「播放中 web 令牌被拒 → 换强令牌」和「排头失手、下一台 403」（约 1 分钟，给 CDN 两个坏请求）
zsh tools/deploy.sh --subtitles  # 字幕开关、语言选择与即时清除，使用真实媒体
zsh tools/deploy.sh --dmperf    # 弹幕帧耗时
zsh tools/deploy.sh --diag      # 诊断日志上传：设置里手动传一次、造一次出事自动传（先开 node tools/diag-local.mjs）
BILI_UPDATE_MANIFEST=http://<这台电脑>:<端口>/manifest.json zsh tools/deploy.sh --wakeupdate  # 醒来时换上下好的版本（三轮页面加载，本机更新源给两个测试版本）
BILI_UPDATE_MANIFEST=… zsh tools/deploy.sh --wakereal  # 同上走真的挂起：查到测试版本后切到别的应用一分多钟再切回来，网络通了应当重新加载
node tools/diag-logs.mjs        # 读别人电视传上来的诊断日志（--device 编号 / <id>）
zsh tools/release.sh            # 给陌生人的发布包 → dist/
```

- 开发机要 **Node 22.13 以上**（`diag-verify` 用 `node:sqlite`；18、20、22.12 在那一步崩）和 `tools/` 的依赖（`setup.sh` 会装；`mpd-verify` 要
  `fast-xml-parser`）。`check.sh` 开头先问这两样，缺了直接说缺什么（issue #4 里 Node 18、旧 clone 各撞了一次）。
- `tools/check.sh` 是 deploy 和 release 共用的门禁：`node --check`、`lint.mjs`（调用了不存在的东西、
  `el("…")` 的 id 不在 index.html）和一串 `*-verify.mjs`，**任何一个失败就拒绝安装**。
- 环境变量覆盖配置文件（`BILI_TV_IP=… zsh tools/deploy.sh`）；自己在证书管理器里建的签名档写
  `BILI_PROFILE="<名字>"`。→ `docs/部署与发布.md`
- `deploy.sh` 把开发机地址写进 `config.js` 的 `REPORT_TO`、按需写 `SELFTEST`，打完包、任何退出都改回去 ——
  **地址和 `SELFTEST=true` 都不能进提交**。换了网络要重新部署，否则电视往旧地址报。
- **测试构建不能留在电视上**：`--subtitles` / `--selftest` / `--tokenswap` / `--dmperf` / `--diag` / `--wakeupdate` / `--wakereal` 跑完马上 `zsh tools/deploy.sh` 装回正常构建
  （`--wakeupdate`、`--wakereal` 之后电视上跑着测试版本的更新包，装回的正常构建版本号要比测试版本高，否则 boot.js 接着跑那份测试包）。
- 应用编号 `BiliTvApp0.Bilibili`；签名档 / 证书目录叫 `BiliSpike` 是证书的名字，和编号无关。
- 分发证书大约 **2027-08 过期**，重签：`node tools/samsung-cert.mjs`。这一代电视必须用三星签发的
  分发证书，Tizen 自带的一律 `Invalid certificate chain`。证书、密码都在仓库外。→ `docs/部署与发布.md`

### 发版

1. 改 `app/config.xml` 的版本号和 `app/js/boot.js` 的 `PACKAGED_FALLBACK`（要一致，update-verify 卡着），提交。
2. `node tools/update-release.mjs`（取自 `git archive HEAD`，`app/` 有未提交改动就拒绝），
   `git add update && git commit -m "更新包 x.y.z" && git tag vx.y.z && git push origin master vx.y.z`
   —— tag 要一起推：manifest 从 master 取，bundle 从 tag 取。
3. `zsh tools/release.sh` 出 wgt，`gh release create`，说明中英双份（照前几版的格式）。
4. 装着 1.2.0 以后版本的电视会自己更新：下次打开生效，**睡了半小时以上醒来、停在首页或退出播放回到网格时，网络通了就重新加载换上**（1.6.3 起；1.6.4 起先等网络，`Update.applyWhenOnline`，
   40 秒没网或者等的时候观众按了键就这次不换、退出下一个视频再换；扫码页、账号页、搜索、「我的」不换；挂起 23 小时醒来还跑旧版的那台见 `docs/自动更新.md`「醒来时换上」）。
   开着视频不查，**连着开了一小时就只查清单**，有新版本等暂停或退出视频再下载（12-09，`Update` 的 `due()`）。用更新包启动、两秒内出了 js 错误或屏幕是空的，下次就退回安装包、那一版标坏；
   没出错就没了的（开机时被打断之类，11-07、11-14 各有一台因此丢了 1.4.14）再给一次，**连着两次**才标坏 —— 这条在 boot.js 里，
   只随安装包走，1.5.1 以前装的电视还是一次就标坏。**两秒的检查之前就被藏到后台的，app.js 当场按那一刻判**（11-29，随更新包走，
   老安装包也管用：五台老安装包这样丢过版本，启动写了头几行就被藏起来、进程没了）。**发布包绝不能用 `SamsungBili` 签**（里面有账号邮箱、真名、DUID），
   `release.sh` 用一次性作者证书并读回验证。→ `docs/自动更新.md`、`docs/部署与发布.md`
5. 不用管 Apps2Samsung 的社区目录（README 里推荐的装法）：它每天按 `releases/latest` 自己取新的 wgt
   （`Apps2Samsung/tizen-community-packages` 的 `packages/titlog__bilibili-tizen.json`，按 `bilibili-tizen-.*[.]wgt$` 挑资产），
   所以 wgt 要一直叫 `bilibili-tizen-<版本>.wgt`。

## 调试

零售机上 `dlog`、Web Inspector、`sdb shell` 全是关的，**应用自己往 8099 的 `collect.mjs` 报日志**。新会话第一件事
就是把通道建起来。→ `docs/调试与日志.md`

- 8099 被占用时收集器直接崩，而电视照常往那个孤儿进程报 —— 先 `lsof -nP -iTCP:8099`。
- 通道连撞五次失败会睡五分钟再试；重新部署立刻恢复。`engine:` / `account:` 几秒内自己出现，才说明通道是好的；
  `curl -X POST .../report` 落不落盘，分开「收集器死了」和「电视不发了」。
- 每次启动必有：`engine:`（UA、ES6、MSE、各编码能不能解、封面格式、`布局=现代/无flex-gap/无grid`）、`account:`、
  三行 `whoami:`（判据是 **mid 对不对得上**，不是「认不认得出人」）、`update:`。
- **读启动时间先读 `到画面 按下起=…`**：从按下确认键算，是观众真等的时间；后面那串刻度是这一段播放器自己的，
  走过强令牌会从重建重起。
- 每条播放日志都带 bvid 和一段标题；流地址只打能区分情况的字段（`summariseStreamUrl`），`upsig`/`hdnts` 是凭证。
- 判别实验常驻：AVPlay 失败时 `probe:`（XHR 再要一次：403 是被拒、206 是 AVPlay 的问题）；DASH 卡住时
  `判别探测`、`分段请求 发出/回来/在飞`、`传输形状`。日志对照表在 `docs/调试与日志.md`。
- **别人的电视**（2026-10-21 起，`diag.js`）：出事（播放全部失败、页面加载失败、js 报错、更新包被标坏……调 `trouble()` /
  `Diag.incident()` 的地方）时把最近 600 行传到 `server/diag-worker.mjs`（Cloudflare Worker + D1，在自己的域名上 —— 10-25 起域名挂在 `~/code/diag` 那个统一入口上、它把这几条路径转过来，这里**不挂 routes**；`workers.dev`
  在有的网络里连不上），设置里能手动传（不到 5 行不传）、能关，默认开。`node tools/diag-logs.mjs --device <设置页里的编号>` 读。**往 `report()` 里放标题、
  用户名、UP 主名、收藏夹名、搜索词，一律包 `Diag.priv()`**（`diag-verify` 卡着 `.title` / `.uname` / `.author`），mid、签名参数
  和 IP 由 `scrub()` 兜底（接收端存之前再去一遍）。新的失败出口用 `trouble(文字)` 而不是 `toast()`。**没传上的下次启动一分钟后补传一次**
  （10-25：接收端 404 了八小时，那段时间的全丢了；认旧版本写的「没传上」，不占三分钟间隔）。**上传本身「连不上 / 超时」、出事原因又全是
  HTTP 0 / network error / timeout（12-09 起还有 CONNECTION_FAILED、「网络一直不顺」）的，不补传**：那是电视断网（11-17…11-25 三分之一的上传是这个）；B 站连不上而上传连得上的照传。
  **补传那份的「跑的」是补传时的版本，不是出事时的**（11-24：一台在 1.4.14 上出的事，次日以 1.6.0 的名义补上来）—— 先看日志里出事那段的 `update:` 行。**从源码装的构建也传**（1.4.1 起：#7 那台源码构建出了事，一行都没到我们这）；
  自测构建不传，`BILI_DIAG_TO=off` 不传（**这台开发机的 `~/.bilibili-tizen.conf` 里写着**，换电脑要补上），`BILI_DIAG_TO=<地址>` 传到那里。
  **桌面浏览器（UA 里没有 Tizen）一律不传**（10-23：抖音的桌面测试台没拦接收端，写到一半的代码报的错传上去两条，像两台新电视）。→ `server/README.md`
- **直播弹幕**（PR #14，11-08 合入）：**默认开**，跟着设置里的「弹幕」档位走；第一帧之后连 WebSocket（匿名，`getConf` 取令牌，zlib 包用 `inflate.js` 解 ——
  不用 pako 之类放在 `vendor/` 的库：更新包只带 `SCRIPTS` 里的 `js/`，靠自动更新升上来的电视没有 `vendor/` 里新加的文件）。直播间里
  **左 / 右 打开「弹幕与画质」面板**（数量含「关」、透明度和字号两个滑块、直播画质；透明度、字号设置页也能改）。日志 `danmaku:` 只数条数、不写内容。→ `docs/功能-弹幕直播画质投屏.md`
- 无人值守：`--selftest` 派发和遥控器一样的按键走全流程（现在 196 步），最后一行 `SELFTEST 结束，全部通过 / N 步失败`。
  **能靠按键复现的 bug，就给它加一步。** 等网络的步骤返回 `WAIT` 轮询，不写死等待；每次放的视频是推荐流里随手拿的，
  一步失败先看是不是只对那一部片子成立。

## 约定

- `app/js/` 是包在 IIFE 里的纯 ES5，没有构建步骤；`tools/` 是 Node ESM。唯一的依赖是预编译的
  `app/vendor/shaka-player.compiled.js`。
- **最老要跑在 Chromium 47**（`required_version="3.0"`，Tizen 3.0；4.0 是 56、5.5 是 69）：不能用 ES6 语法、
  CSS 变量、CSS grid（`compat.js` 加 `legacy-no-grid`）、flex 的 `gap`（加 `legacy-flex-gap`）。**`app.css` 每加一个
  带 `gap` 的 flex 容器，都要在 `legacy-layout.css` 里补替身**（`legacy-css-verify` 卡着）。**`play()` 在 Chromium 50 以前返回
  `undefined`**，不能接 `.then` / `.catch`，用 `startPlaying()`（`lint.mjs` 卡着）。Tizen 3.0 有人用过（issue #5）：点播能放，直播的 MSE
  解码失败、改走 AVPlay（见「播放」）。Tizen 4.0（2018 款 NU7100）有人从源码装了 1.4.0，说正常（issue #4）；5.0 还没人试过。
- **一切由 D-pad 驱动**，焦点是几何的（`nav.js` 挑方向上最近的 `.focusable`）；横向同一行优先、纵向同一列优先；播放面板（`#options` 带 `rows`）里上下键先到紧挨着的那一排再挑最近的（10-25：收藏、看评论、倍速按下键越过了上一集 / 下一集）。
  **新加的东西必须能这样够到**；滚动容器靠 `scroll` 这个词识别，横排用 `hscroll`；兜底的「真溢出了」只认能滚的（`overflow-y` 不是
  `visible`）—— Chromium 56 上设置页走到半路一个自称溢出的盒子就停了，焦点往下走、页面不动（#8）。→ `docs/界面与交互.md`
- **屏幕上的字只给观众要用的信息**：观众看了会做出不同的事吗？不会就进日志。留下的：打不开的原因、自救时的
  「网络不顺，正在自动重试…」。提示框（`#toast`）在**屏幕正中**，四秒。成功不弹提示，按钮变化就是回答。
- **要登录才能用的，没登录时直接说先去「我的」扫码登录**，不报错误码：动态、稍后再看、点赞投币收藏、视频流 403、直播 403 各有自己的那句；
  其余失败出口把原因过一遍 `loginNeeded(why)`（没登录、且 B 站回 -101「账号未登录」或 -352 时给那句话）。新加的失败出口也一样。
  **有账号、但它的 access_key 被 B 站作废了**（启动或「我的」带 access_key 问 nav 答 `isLogin:false`），-101 说「登录已失效，先去「我的」重新扫码登录再试」（10-30）。
  **这句提示不算出事**（`askLogin` / `troubleOrLogin`，`showError` 的第三个参数）：只记一行日志，不上传 —— 10-26 一天三台没登录的电视把它当出事传了上来。
- 设置属于这台电视（`settings.js`），观看记录、搜索历史属于人（`Accounts.scope()`）。
- 提交信息不带 Claude 落款（见用户记忆）。

## 规矩：现在成立的结论

### 网络与 CDN → `docs/播放与CDN.md`

- **bilibili 不需要 Referer**：不发 Referer（`<meta name="referrer" content="no-referrer">`），发浏览器形状的 UA。
  **永远别用裸 `curl` 试探**，它的 UA 在黑名单里，每个响应都像「需要 Referer」。电视直连，不需要代理和后端。
- AVPlay 只有 `COOKIE` 和 `USER_AGENT` 两个流属性；**`COOKIE` 不设**（空字符串搞坏一切，有值则把账号凭证发给 CDN）。
- 单文件（`durl`）封顶 720P，DASH 给到 1080P+；**两种形式并行请求，打平时 DASH 胜**。DASH 只能走 MSE（Shaka，
  清单以 `blob:` 交给它）：AVPlay 只肯从 HTTP 拿 MPD，而 widget 不能监听端口。
- **换 CDN 节点不行**（签名绑主机）。**镜像只排序、不丢弃**（哪台是死的是当天的天气）；Shaka 对 401/403 不做
  BaseURL 转移，所以 403 过的主机按视频拉黑、清单重建前 `preferGoodHosts`；**每台都拒过时，最早拒绝的那台（教训里读来的算最早）重新排头**，
  再拒一次就刷新时间、下一档换另一台（11-25：教训说 akam 坏，从 cosov 出发，cosov 拒了这一集的每个文件，各档压到底都只问 cosov）。`mirrors-verify` 卡着。**可恢复的失败之后它会换到下一台**：排头掐一下线，
  重试就落到不认这个令牌的那台。接手的那台 403、排头没拒过这个文件 = 那台主机的事：记（主机, 文件）、之后不再把它放进这个文件的
  候选，接着从排头放，不剔文件、不换令牌、不拆播放器（10-29，两台没登录的电视因此退出）。
- CDN 按 IP 对突发请求限流，冷却以秒计：Shaka 重试跨度约十秒、首次加载被网络类错误拒了隔几秒重来一次；
  **从开发机探测要节制**，电视和开发机是同一个出口 IP。
- **令牌强度由 playurl 的 `platform` 决定**：web 端点（`pc`）的令牌常被 403，app 端点（`android`，带 access_key）
  的强令牌被接受。撞 403 就换强令牌，缺 aid 先用 bvid 换。**番剧的 app 端点是 `api.bilibili.com/pgc/player/api/playurl`**（11-29，TV appkey 签名、
  access_key 在签名里；自带 SegmentBase 和 codecs，不读文件头；普通稿件那个对番剧答 -404）。→ `docs/播放流令牌-app端点根治.md`
- 强令牌（2026-10-20 起）：文件头**沿用 web 清单的分段索引**（同一路径即同一文件），不再现读；**播放中被拒不拆播放器**，
  后台铸好之后改写之后的分段请求、`retryStreaming`，换上后播放器的清单也换成强令牌那份；在用的文件对不全就整个重建一次；
  **任何视频被拒后 15 分钟内**，新视频开播直接铸强令牌。没 access_key 时不去换（当场换不了，退路是拆掉重建）。`--tokenswap` 测这条路。
  **铸的时候没连上（HTTP 0 / network error / timeout）再铸一次**：很快就失败的隔 2 秒；吊着失败的先问 B 站接口（`API.reachable`），答了马上再铸、不答不铸
  （12-01：一次吊了二十秒就退出，四分钟后再铸 382 ms；12-05：网断了，又吊了 22 秒）。回了错误码的不再铸。
- **没登录时 `ranking/v2`（排行、分区页签）会 -352**：认 buvid3 cookie，不认签名。回 -352 就改走 app 端排行（`rank/region`，
  认 1000 号段分区号和全站；四次里约有一次随机回空，空了再问一次；条目没有 bvid，`bvidOf()` 从 aid 算），两次都空再带 `buvid3` 问一次 web。
  **「资讯」（1009）哪里都没有排行**（web -400、app 端空）：问旧版资讯的四个叶子分区（203–206）近三天播放最多的（`newlist_rank`，不签名不带 cookie），合起来按播放数排；
  都没有再退到 app 端的分区最新（12-09）。→ `docs/平台坑.md`
- **`view` 和 `wbi/view` 会一起 412**（同在 `api.bilibili.com` 的闸后面）：两个都被闸就问 app 端的 view（`app.bilibili.com/x/v2/view`，
  TV appkey 签名、按 aid 问，aid 由 `aidOf()` 从 bvid 算），答上了之后 30 分钟先问它。它对充电专属答 -404，**不当稿件没了**。
  强令牌要 aid 而 view 问不到时也用 `aidOf()`。→ `docs/平台坑.md`
- **番剧**（11-16 测，未登录）：普通 `x/player/playurl` 对免费集给和 PGC 一样的全长 DASH，对会员集、地区限制的集答 **-404**，**从不给试看**；
  `pgc/player/web/playurl` 对会员集答 code 0 + `is_preview=1`（试看），地区限制答 -10403。番剧的 `archive/related` 是空的，推荐问
  `pgc/season/web/related/recommend`。`view` 的 `redirect_url` 指向 `/bangumi/play/ep…` / `ss…` 的是番剧的一集，**不是稿件没了**。→ `docs/界面与交互.md`
- 哪台镜像、哪份文件、哪个编码族坏，都是**分钟级的天气**：坏文件 5 分钟过期，按视频的教训 6 小时过期，教训只当软偏好。
- 流地址约两小时过期（`deadline`）：任何重建前先验，过期就重取 playurl；签名过期之后的网络错误按过期处理，不记坏主机。
  **Shaka 的 `error` 事件也认代**（2026-12-13，9aw3c885：挂起 22 小时醒来，过期重取的 `Player.stop()` 排上的 unload 报 7003，被当成重取那次的终局错误退出）：
  `shakaLoadGen` 在 load 那一步真开始时记下，不是当前代的错误、以及 7000 / 7003（拆播放器本身就会报）只记一行「…丢弃」。`netfail-verify` 卡着。
- **只有单个文件的老稿件被拒、又没有 DASH**（2026-12-13，nstyr8q8，qn=16）：DASH 兜底失败后先问一次 app 端点强令牌的单文件
  （`API.playurlProgressiveStrong`，fnval=1），走 AVPlay；没有才退出，屏幕说「这个视频 B 站只给了单个文件，而那个文件被服务器拒绝了（403）」，不再是英文的
  「播放失败：no dash streams」。app 端点对这种稿件给不给单文件、CDN 认不认，**没在真稿件上验证过**。`netfail-verify` 卡着。
- **老 Tizen 放不出 4K**（2026-12-13）：拿到过 qn=120 的 22 台电视里，Tizen 3–6.5 的 15 台一次都没切到 2160，Tizen 9/10 的 7 台都切到过。
  Shaka 4.12.5 在 Tizen 上把硬件分辨率先定成 1920x1080，只有 `webapis.systeminfo.getMaxVideoResolution` 或 `productinfo.is8K/isUdPanelSupported`
  答了才放宽，中间抛错就是 1920x1080；另一道闸是带尺寸的 `isTypeSupported`。现在每次加载后对照清单和 Shaka 留下的，**被丢的那档**记一行
  `画质：清单最高 qn120 …，播放器能用的最高 …；被硬件分辨率上限挡住 …（webapis 每一步的回答）/ 解码问询说不行…；带尺寸问解码器：…`（每个视频一次），
  面板「画质」不再列这台播放器用不了的档，观众自己选的档被丢了就提示一次。**哪道闸、面板是不是 4K 都还没有老电视的日志**；
  `productinfo` 多半要 `http://developer.samsung.com/privilege/productinfo` 权限（没核对），权限只能随重装加，所以没有绕过检测。`video-quality-verify` 卡着。
  渐进式的回答也记 `deadline`，DASH 全灭后的最后一手用它之前先验（11-15：挂起 11 小时醒来，放了睡前那份地址，必然 403）。
- **「拼不出播放清单」那一行写着缺的是哪一侧**（`Mpd.shape`：视频 / 音频各几条、有索引的几条、上限内能用的、有没有 flac / 杜比）。
  11-14/15 两台电视 DASH 一开始就拼不出、渐进式被 403，屏幕上说「可能是临时限流」—— 等多久都不会好，现在说「播放地址不完整，换一个视频」。
  **B 站一条音频都没列（`dash.audio: null`）的是无声稿件**（11-20 一部十秒的稿件，四条视频，web 和 app 端点、开发机再问都一样）：
  `api.js` 标 `silent`，`Mpd.build` 拼只有视频的清单，`编码` 那行写「B 站没给音轨」；列了音频却没索引的照旧拼不出。→ `docs/播放与CDN.md`
- 传输「排队」是和播放器竞争，不是链路上限；电视的 HTTP 栈本身慢（同链路开发机 12 MB/s，电视最好 5.8 MB/s）。

### 播放 → `docs/播放与CDN.md`、`docs/播放-启动与编码.md`

- **DASH 是 Shaka 的事**：分段索引、请求大小、缓冲回收、跳转中止、重试、自适应全交给它，**不要重写库已经做好的事**。
  它的配置是量出来的（`defaultBandwidthEstimate 6e6`、`rebufferingGoal 1`、`bufferingGoal 72` / `bufferBehind 30`、重试约十秒），
  动之前先读 `到画面`。播放器只建一次、反复复用，`load()` / `unload()` 串在一个 promise 上。
- 编码族序 `hev1 → hvc1 → av01 → avc1`（hev1、hvc1 都是 H.265）；**av01 在这块芯片上绿过屏、卡死过画面**
  （有声音没画面），只作换族档的逃生路，**不记成任何视频的教训**。够不到 avc1 那一档的族不要。
- 自救阶梯：同族重载（换镜像出发）→ 换 avc1 → 换 av01 → 逐级压档；坏文件剔出清单；预算按事故计，真实前进后回血。
- **看门狗是每秒一跳的常驻心跳**，不靠媒体事件叫醒；播放头和缓冲末端两个水位线各记各的；首帧前 10 秒、播放中
  15 秒、字节在而首帧出不来 4 秒。**「画面卡住、时间在走」从网页这一侧看不出来**：`requestVideoFrameCallback`、
  `getVideoPlaybackQuality` 在这台电视上都不报帧。**卡在片尾**（缓冲用完、缓冲末端离标的时长不到 1.5 秒）3 秒就当播完、
  走 `ended`：有的文件比标的时长短半秒，`ended` 永远不来（11-12，看门狗当断连重建了 12 分钟，最后报「视频流被拒绝（403）」）。
- **番剧走 PGC**（`playPgc`：先 `pgc/view/web/season` 拿这一集的 bvid/cid，再 `play()` 一个带 `epId` 的 detail）：入口只有搜索置顶、
  记着 `epId` 的继续观看卡片、没带 cid 的卡片被 view 指到番剧、开播 -404 之后 view 指到番剧。每一条要地址的路都经过 `playDetailDash`、
  **都拒 `is_preview=1`**（漏一条就把试看当正片放）；不走渐进流和 UGC 预取。**web 令牌被拒就换番剧 app 端点的强令牌**（`mintStrong(…, epId)` →
  `API.playurlPgcStrong`，11-29：三台 web 令牌整天被拒的电视一集番剧都放不了，阶梯每一档都 403）：开播「近来被拒」、播放中换令牌、出错重建、
  过期重取都走它，教训（带 aid）番剧不写不读。**没有 access_key 时番剧的清单标 `noStrong`，播放器遇到 403 不「交给强令牌」**，
  走换主机、剔文件、换族、压档（11-21、11-25 两台电视：4K hev1 一个 403 就交给强令牌，app.js 对番剧不铸，两秒退出，低档一个没试）。
  `--selftest` 番剧那段造一次 403，要接着放、换上强令牌。→ `docs/播放与CDN.md`「番剧换强令牌」。**带 cid 的卡片是番剧的一集也照旧按普通稿件放，
  不中途换路**：普通那路不会放试看（上一条），PR #19 第一版的中途换路是它七轮审查的大半。→ `docs/界面与交互.md`
- **任何会启动新播放的入口，第一件事是拆掉旧的**（`Player.stop()`，世代计数器让旧回调闭嘴）；每个视频的状态在
  `play()` 顶部清，不在拆除时清；`lastKnownPosition` 不是「已经看到哪」，进度要相对 `playing.startMs`。
- 两种卡顿要分开：通道空着（我们自己不要字节了 → 立刻重建）和请求吊着没回（连接或 CDN → 才轮到退避）。
  **看门狗见请求吊着没回（有在飞的、10 秒没回来一个）照走重载阶梯，但不剔文件**；这样卡了两次以上、阶梯用尽，屏幕说「网络一直不顺」而不是渐进式的 403
  （12-01：一台网络断流的电视被剔了四份好文件、退出说「临时限流」）。→ `docs/播放与CDN.md`「请求吊着没回」
- **Shaka 自己放弃的没有回答的请求（1002 / 1003，没有状态码）不是被拒**（12-09，`netRescue`）：先问 B 站接口（`API.reachable`）。不答 = 电视断网 →
  不换编码、不压档，等网络（至少 40 秒、缓冲还在放就接着等，看门狗不出手），回来了原样接着；没回来 → `网络卡住（电视连不上网…）`，app.js 直接退出（不原地重启、
  不试渐进式），屏幕「网络一直不顺」。答了 = 这台视频服务器连不上 → 照上一条（先换镜像、不剔文件）。带状态码的 403 照旧。
- **B 站的视频文件比标的时长短**（12-02，每份视频文件都只到 5:16、标 31:41）：看门狗见没在飞的分段、正在放的那路分段索引在播放头之后没有了，先换 avc1 一次，
  还一样就退出说「B 站那边这个视频的画面只到 m:ss（标的时长 …）」，不走阶梯。重取播放地址答 -404（挂起时稿件没了）说「B 站上已经没有它了」、不算出事。→ `docs/播放与CDN.md`
- **直播**走 Shaka + HLS-fMP4，音视频混在一路里（点播是分开的）。**MSE 解不了（`3016`、`data[0]=3`）是这一路流的事，不是整台电视的**
  （#7，10-24：Tizen 4.0 上编码串、尺寸都一样，一个直播间放得了、下一个解不了）：这个直播间先降一档还是 MSE（最多两次），哪档都不行才这个
  直播间改走 AVPlay；只有这次运行 MSE 还没放出过一个直播（Tizen 3.0 那样）才整次运行改走。整次运行在 AVPlay 上、AVPlay 放不了的直播间，
  再用 MSE 试一次，放出来了之后的直播间又先走 MSE —— 那台 Tizen 4.0 的 AVPlay 什么都放不了，一次解码失败曾经把后面所有直播间连同刚放过的都带走；
  两个直播间 MSE 哪档都解不了、又一个都没放出来过，就不再试（Tizen 3.0 上 1.4.3 每个直播间白试三次）。
  AVPlay 依次给 **HTTP-FLV → TS → fMP4**（每种都取两台主机里第一个 4 秒内答了的，10-24）：只有原画的小直播间只给 TS 和 FLV，它们的 TS
  两台主机 20 秒都不回、FLV 一两秒就来（Tizen 3.0 那台一上午 65 个直播间就这样关掉，所有电视都一样）；FLV 在 `ov-gotcha05` 上答 403 的直播间，
  TS 是通的。Tizen 9 的 AVPlay 放得了 FLV（原画 1080p，到画面后 0.5 秒时间就走）；Tizen 3.0 的还不知道，一个直播间起不来就这次运行不再给 FLV。
  Tizen 3.0 的 AVPlay 放得了 TS、**放不了 fMP4**（停在 prepare 里不报错）。
  TS 是天气，所以 15 秒不出画面当失败；**AVPlay 的「到画面」只是 prepare 完**，之后它的时钟 10 秒不走也当失败（原画 TS 会「准备好了」
  然后一直缓冲，不报错 —— #5 那句「部分直播不能播放」却一份日志都没有）；还没走起来、AVPlay 说在缓冲的，给 20 秒。直播给 AVPlay
  `setBufferingParam` 3 秒（起播和恢复）：不设时 fMP4 原画 prepare 完要缓冲 6–9.5 秒才走，设了 ~1 秒。时钟走起来之前失败：prepare 不回 /
  格式不支持 → TS 降一档、fMP4 这次运行不再用（Tizen 3.0 的 AVPlay 放不了 fMP4）；prepare 完但不走 → 这一档太重，**两种都降一档**（每个直播间最多三次）。
  `ov-gotcha105` 那台 TS 主机从这边几乎都不回，降档在这台电视上走不到。`--selftest` 里四步强制走这条路（一步是 FLV），另有三步造解码失败 / 让 AVPlay 什么都不给。
  **按直播间改走 AVPlay**（任何电视，issue #7）：只给了 TS 没给 fMP4 的；Shaka 报 `4032`（清单里没有这个引擎放得了的一路，10-23 一个竖屏
  1080x1920 原画）的 —— 重连拿回来的是同一路，不重连。Shaka 加载失败的日志带「清单里」每一路的编码和尺寸。
  **挑流时跳过这台电视解不了的编码**（`liveDecodable`：引擎问 `isTypeSupported`，av1 / hevc）：有的直播间 fMP4 同时给 avc@250、hevc@250、av1@400，
  无论问什么 qn、codec 都一样（11-25 开发机匿名量了一个热门直播间），原来挑画质最高的 av1，`av01=false` 的 Tizen 4.0 / 5.0 三台 MSE 4032、AVPlay 没画面、关掉。
  `av01=true` 的电视照旧挑 av1@400（直播 AV1 在这块芯片上放没放坏过，没量过）。**av1 用 Shaka 自己会问的完整串问**（`av01.0.08M.08.0.110.01.01.01.0`，
  12-03 一台 Tizen 5.5 对短串说能、Shaka 4032）；还是 4032 的 av1 / hevc 这次运行不再挑，同一个直播间换别的编码、还走 MSE（`API.liveCodecRefused`）。B 站整个 `playurl` 为空、`all_special_types` 里有 1 的，说「可能是付费直播」、
  不算出事（「1=付费」是读文档，开发机问房间信息是 -352，没量到）。
  **MSE 直播出了画面之后，播放头 15 秒不走（不是观众暂停的）就重连**（10-25：放着放着停了，Shaka 和媒体元素都没报错，日志里一行都没有）；
  那一行说直播边缘还在不在往前、前方有几秒缓冲，分得开「播放列表不长了」和「数据到了画面不走」。
  **MSE 解不了时，先回到这个直播间在 MSE 上放过的那档**（`room.mseOk`），再轮到两次降档、AVPlay；观众在面板里选档也重新给两次降档（11-16：
  一台 Tizen 4.0 进房降到超清，观众选回原画，一次 3016 就改走了什么直播都放不了的 AVPlay，直播间关了三次）。AVPlay 的 `prepare failed`
  （那台每个 FLV、TS 都是 `undefined: Unknown error`）算「起不来」，不当断线重连；但 `prepare failed … CONNECTION_FAILED` 是连不上主机，照旧重连（不然一次连不上就这次运行不再给 FLV）。重连用完时，没出过画面的直播间说「这个直播间现在放不了」，
  不说「直播断了」。`live-errors-verify` 卡着。→ `docs/功能-弹幕直播画质投屏.md`

### 账号 → `docs/账号与登录.md`

- **这个固件静默丢弃 widget 设的 `Cookie` 头**。被选中的账号靠 `access_key` 走 query（`withSession()`，只发给
  `api.bilibili.com`）；判断「请求带上了谁」看 **mid 对不对得上**。
- 默认走 TV 扫码登录（用官方 TV 客户端的 appkey 签名，**刻意的决定**），拿得到能存、能切换的凭证；网页扫码是兜底，
  它的凭证在引擎全局 cookie jar 里、看不见，`withCredentials` 只在活动账号是 jar 的主人时设。
- 写接口：点赞、投币、收藏、关注、播放进度上报都认 access_key；评论的写接口从电视发是 403，评论只读；
  **没有凭证时一个写请求都不发**（`compat-api-verify` 卡着）。
- **老引擎（Chromium 56）的 POST 带着 widget 自己的 Origin**，进度上报和关注的路径被网关按 Origin 拒（HTTP 403 网页，不是 JSON）；
  点赞、投币、收藏的路径不查。撞到那页 403 后这次运行的 api.bilibili.com 写请求改从 `api.bilibili.com/robots.txt` 的隐藏框里用 `fetch` 发
  （同源，Origin 是 bilibili 的；带 access_key 时不带框里的 cookie）。**Tizen 3.0（Chromium 47）进得了框**（11-16 日志：
  `从框里发过去了（118ms，code 0）`）；Chromium 56 还没见过，日志 `api:` 那行会说。→ `docs/账号与登录.md`
- 写操作答 **-352**（B 站风控拦下了这一次）：屏幕说「B 站这次拦下了，过一会儿再试」，记一行、**不算出事**（`actionRefused`）；别的失败照旧上传。
- Token 续期没做：参数没对着服务器验证过，不往保管全家凭证的路径里塞猜测；`isLogin:false` 二义，不据此销毁账号。
  带 access_key 问的那个不二义（key 被作废了），也只用来改提示（`keyRefused()`），不删账号。
- 账号层的 bug 是静默的，所以在设备之外测（`accounts-verify.mjs`）。

### 界面 → `docs/界面与交互.md`、`docs/历史续播与唤醒.md`

- **播放中长按确认临时 2 倍速**（借官方 TV 端，`hold-speed.js`）：只在全屏、正在播放的 MSE 点播；短按在松手时暂停一次，长按 650 ms 临时 2 倍，松手恢复用户速度，不补暂停。暂停时按下确认立即恢复。临时速度是会话内覆盖（`Player.holdRate`），不改面板的倍速选择；其他按键、新视频（含换画质）、停止、播完、失焦都取消这次确认；覆盖层靠 250 ms 一跳的屏幕检查；播放器自己打断（重试、出错、重建）只结束加速、松手照样暂停，缓冲中按住就变暗等着。加速时显示「2 倍速」，弹幕跟 `Player.effectiveRate()`。按键抬起先走 `Nav.onKeyUp`，卡片长按照旧。AVPlay、直播、媒体键照旧，只是播放中确认的连发不再动作（原来 AVPlay 上按住会反复暂停 / 播放）。`hold-speed-verify` 卡发布。S85F 的原装遥控器按住确认只有一次按下和一次抬起、没有连发（11-17 量过）；别的遥控器看 `nav: 确认键按住` 那行。→ `docs/界面与交互.md`
- 播放中下键拉出面板，视频不停：一排「弹幕开关 · 点赞 · 投币 · 收藏 · 看评论 · 倍速」（和网页一样三个按钮，不弹窗；
  投币在按钮下面那行选枚数、同时点赞），UP 主旁边能关注，下面是「上一集 · 下一集」、分 P、合集、相关推荐。上一集 / 下一集
  先走分 P、再走合集，**和自动连播共用 `episode-nav.js`**，有下一集时面板开在它上面。合集和分 P **50 以内平铺，
  更长的按 50 折成段**，选一段借评论的侧栏列出。**番剧的正片照官方 TV 端 20 集一组**：上面一排「1~20」，下面这一组的格子（一行五个），
  一组头尾左右键换组；花絮和其他季另起一组，**每段也 20 个一页**（2026-12-13，k3rpfhtm：一部番剧的花絮各段共 1131 个，每次开面板全画，
  Tizen 5.5 上开面板 1.1 秒；桌面 6 倍降速量两次强制排版 100+110ms → 9+9ms），两头一个翻页的格子，开面板那行写「花絮 已画/总数」。搜索综合结果里的番剧 / 影视置顶在视频网格前。
- **自动连播开着时，分 P、合集、番剧的下一段播完直接放**（issue #25，12-14）：`seriesNext()` 给的下一段不出「即将播放」、不倒计时（`straightOn`），
  倒计时只留给相关推荐；自动连播关着、连播到 100 个上限照旧停在「即将播放」。下一段在这一段**最后 20 秒预取**（`prefetchSeriesNext`，每段一次，要 `Player.steady()` ——
  「剩下的全在缓冲里」也算稳），番剧不预取。`autonext-verify` 卡着；自测测选择界面的那两段用 `__stSeriesChooser` 把分 P 挡回选择界面。→ `docs/界面与交互.md`
- 面板里那一排下面是「画质 · 字幕 · 自动连播」（PR #11 / #18，11-08 合入，挑过）。**画质只管正在看的这个视频**（这个稿件的每个分 P，换视频、
  退出就清），不写设置页的 `maxQn`：存在 `Settings.setVideoQnCap()`，因为 player.js 按 `Settings.qnCap()` 建清单；设置页读 `savedQnCap()`。
  换档走 `play(detail, cid, 位置, 暂停着)` 从原处重开（和换集同一条路），不在播放器里原地换轨；选项一档一个结果、按视频实际有的档命名。
  预取记着当时的上限，上限不同就不用（`takePrefetch`）。字幕能开关、选轨、记语言（`Settings.chooseSubtitle`）；返回键先收选项再关面板。
  没要：#11 重写的 AVPlay 起播（`PREBUFFER_MODE` 预滚和几个新硬失败出口，只在 Tizen 9 上测过）和 DASH 原地切档。→ `docs/界面与交互.md`
- 设置里的「直播方向键打开面板」默认关：直播中上下键直接换直播间。打开后，上下键拉出同一块底部面板，播放不中断；
  面板只列当前直播间和同页其他直播间，方向键移动焦点，确认才换直播间。返回关面板，顶行上键也关。
  直播没有点播的点赞、投币、分 P、进度等按钮。左 / 右照旧开「弹幕与画质」，两个面板不同时开。
  → `docs/功能-弹幕直播画质投屏.md`
- **从相关推荐或 UP 主页按返回，回到刚才那个视频**的那一秒，面板开着、焦点在点过的地方（`backStack`、`upReturn`、
  `returnTo`）；回 UP 主页之前那个页签只改 `state.screen`、不画它，免得它的请求回来抢走焦点。
- **播放时浏览界面是 `veiled`（`visibility: hidden`），不是 `display:none`**：返回时不用重新排版整个界面（这一步原来 70–120 ms）。
  所以「看不看得见」不能只看 `offsetParent`：`nav.js` 跳过 `.veiled` 里的 `.focusable`（`nav-verify` 卡着），app.js 用 `browseHidden()`。
  返回时网格还是这个页签画的那份就**直接用**，只更新放过的视频的进度条和「继续观看」（后者挪到第一帧之后）。
- **换掉 `#screen` 的内容一律走 `setScreen()`**：它先把当前页签完整的网格整块收起（最近三个页签，跟 `feedCache[kind].items` 绑定，
  列表一换就作废），切回来、从 UP 主页 / 我的 / 设置回来都原样放回。返回键回推荐也是恢复，不再重新拉一页。
- 慢的按键（第一帧或之后 0.6 秒里有一帧超过 100 ms）、慢的整屏绘制（超过 50 ms）、慢的返回 / 打开面板各记一行 `perf:`，
  诊断日志会带上 —— 想知道哪里卡，先跑 `--selftest` 再 `grep perf:`。→ `docs/界面与交互.md`
- 每个会绘制界面的异步回调都要视图令牌（`newView()` / `stillViewing()`）；焦点落到已脱离文档的节点上，遥控器就「失灵」，
  而日志里什么都没有。
- 首页最上面是「继续观看」（合并本机和账号的历史）；下架的稿件从这一行拿掉但记录不删。
  选「推荐」（包括从别的页签切回）重取账号的观看记录，**上次回答不到 20 秒就不重取**；失败只记日志。已有的续播行回来就地重画，
  **光标在这一行的后几张上时先不重排**（卡片会在光标底下挪），整行插入 / 移除仍要光标停在首张卡。→ `docs/历史续播与唤醒.md`
- 番剧的续播点和普通稿件一样按 `bvid:cid` 记，卡片带着 `epId` / `seasonId`（合并账号历史时同一 P 内带过去），点开走 PGC；
  **进度不上报服务端**：`history/report` 的番剧参数没验证过。
- 番剧入口、充电专属放不了时照搬 B 站给的原因。**没登录时充电专属是认不出来的**（不问 app 端点，就没有 87007）：B 站对它不给 DASH、给一份 CDN 403 的渐进式
  （11-20 一台没登录的电视，开发机核实 `is_upower_exclusive`）；所以「dash 兜底」失败退出前，detail 还没从 view 来过的，先问一次 view（`learnCharge`，至多 3 秒）。
  搜索结果等没带 cid 的卡片，view 答 -404 / 62002 时说「这个视频看不了：可能已经被删除，或者在你所在的
  地区不能看」，日志写 bvid，不算出事。view 答上了**却没有 cid**（10-30，登录后 UP 主页上多出来的两个稿件）不去要 playurl，
  说「这个视频现在看不了」，**算出事**（B 站答的是什么还不知道）；打开没 cid 的卡片每次一行 `meta:` 写着是哪个端点答的，「打开失败」也写一行
  bvid / aid；卡片有 aid 没 bvid 的先 `bvidOf()`（11-19 一份光秃秃的「打开失败：code -400」，像是问了 `bvid=undefined`，日志里没有是哪张卡）。→ `docs/平台坑.md`
- Tizen 常常是挂起不是杀进程：离开一分钟以上回来就重取首页，靠 `visibilitychange` 和心跳停跳两路信号，
  **两路都删不得**（后台走前者，挂起走后者）。醒来头几秒网络可能还没好（日志里 6–20 秒）：首页加载失败静默重试一次（3 秒后）；
  **任何页签**的加载 5 秒内就答 HTTP 0 / network error 的（真连不上，不是等满 20 秒的超时），25 秒内按 2、3、5、8 秒再要，屏幕写「网络不顺，正在自动重试…」，
  **吊了 5 秒以上才答 HTTP 0 的先问 B 站接口**（2026-12-13，ey3h266y：冷启动约 11 秒才 HTTP 0、直接错误页，8 秒后上传就连上了）：答了马上再要，不答照上面的间隔，
  下一次也要在 25 秒内开始。`netfail-verify` 卡着。
  最后才出错误页，写「连不上 B 站，检查一下电视的网络（HTTP 0）」（11-22 一台电视醒来按「推荐」六秒里撞了五次错误页）；
  开播时两种播放地址都是 HTTP 0 / network error（没连上 B 站）就 1.5 秒后原样再要一次，屏幕写「网络不顺，正在自动重试…」，
  再失败才提示、算出事（10-30 一台电视醒来 7 秒按播放撞上，观众隔一秒再按就放了）；超时不重来。播放中挂起、醒来清单过期，**重取没连上的
  隔 3 秒再要，最多三次**（11-24 一台 Tizen 10：挂起八小时，醒来重取 HTTP 0，退出、上传）。

## 踩过的坑 → `docs/踩过的坑.md`

诊断任何问题之前先读这一节。每一条都至少花掉过一小时，多数是好几小时。

- **说得通的机制不等于诊断。** 至少五次，一个错误被第一个能自圆其说的机制解释、据此设计、然后发布（「CDN 需要
  Referer」「AVPlay 看不到 cookie 所以只能 MSE」「AVPlay 做不了 DASH」……），每次都错。上一个解释仍然成立，也仍然
  不是原因。
- **真正管用的是判别实验**：一个实验，两种结果分别指向不同的原因。**下笔之前先问：如果我的结论是错的，这个测量会给出
  不同的结果吗？** 不会，它就不是证据 —— 不具备区分能力的「实测」会以权威的名义把错误钉进文档（`Cookie` 头那条错了七天）。
- **在围绕一个约束做设计之前，先让它自证。**「设备是 Tizen 7、引擎老」从没测过，却决定了不用现成播放器；测它只要十行代码。
- **一个错误码可能意味着好几件事**（`CONNECTION_FAILED` 同时覆盖被拒、没路由、拿不到 socket），找能把它们分开的东西。
- **一个只会在已知选项里挑的分类器，就是一个会撒谎的分类器**：给它「不属于已知的任何一种」这个出口。
- **静默的空操作才是最贵的故障**：焦点落在脱离文档的节点、滚动容器丢了 class、回调重绘了已离开的屏幕 —— 都不抛异常。
  症状是「它什么都没做」时，怀疑状态，不是错误。`if (x !== session) return` 这种出口也要说一句话。
- **自救路径的入口条件不能依赖只有「不需要自救」时才拿得到的东西**（强令牌要 aid，而起不来的视频恰恰没有 aid，漏了五天）。
- **永远不要靠记忆替换文本，先读那一段再编辑**；改动本该改变行为时，去日志里找它生效的证据。`node --check` 证明不了应用可用
  （一次块删除带走了 `playVideo`，每个文件都能解析）。
- **每个 AVPlay 回调都要世代计数器**：`setListener` 在单例上，`close()` 不解绑；两条播放路交接的地方（`downgrade`、原地重启、
  换集）也算拆除。
- **为某个机制写的文案会比那个机制活得更久**：机制换了，检查为它写的提示还在声称什么。
- **截断会把答案藏起来**：日志只打能区分情况的字段，不打前 N 个字符。
- **测量本身也要合格**：配对错了的仪表（一个全局槽记 range）、从一个 t0 起算的并发探测，都曾把自己的错读当成发现。

## 目录结构

```
app/          客户端
  vendor/shaka-player.compiled.js   DASH 播放器；预编译，不需要打包工具
  js/compat.js   量引擎有没有 flex gap，没有就给 <html> 加 legacy-flex-gap；连 grid 都没有（Chromium 56 及以前）再加 legacy-no-grid
  css/legacy-layout.css  只在这两个类下生效，用 margin / grid-gap 顶替 flex gap
  js/config.js   UA、首选画质、上报地址
  js/md5.js      TV 登录接口的签名摘要
  js/mpd.js      写出交给 Shaka 的 DASH 清单
  js/api.js      bilibili 接口与响应归一化
  js/accounts.js 这台电视上登录的人，以及各自的存储命名空间
  js/auth.js     两条扫码登录流程，以及它们产出的会话
  js/qr.js       二维码编码器，由 tools/qr-verify.mjs 验证
  js/nav.js      基于几何位置的 D-pad 焦点
  js/player.js   两条路：渐进式走 AVPlay，DASH 走 Shaka
  js/boot.js     启动时跑哪份代码（安装包的，还是下载过、验过签名的新版本）；自更新的信任根，永远不随更新下发
  js/update.js   查新版本、下载、验签名、存起来；本身随更新下发
  js/diag.js     诊断日志：记一圈去掉身份的日志，出事或手动时传给开发者；接收地址在这里（config.js 不随更新下发）
  js/danmaku.js  弹幕：取、解析、按轨道画
  js/inflate.js  ES5 的 zlib 解码（直播弹幕的包是 zlib），由 tools/livedm-verify.mjs 对着 node 验证
  js/livedm.js   直播弹幕：getConf 取令牌、WebSocket、拆包、挑出文字弹幕；左 / 右键开关在 app.js 的 liveKey
  js/episode-nav.js  上一集 / 下一集：先分 P、再合集（面板按钮和自动连播共用），由 tools/episode-nav-verify.mjs 验证
  js/hold-speed.js   播放中长按确认临时 2 倍速：一次按压从按下到松开的状态，由 tools/hold-speed-verify.mjs 验证
  js/pgc.js      番剧 / 影视（PGC）响应的归一化：搜索置顶、season、redirect_url、试看判定
  js/resume.js   每个视频看到哪了 —— 按账号隔离，也按分 P 记录
  js/settings.js 跨会话保留的偏好（属于这台电视，不属于某个人）
  js/app.js      各屏幕与路由
  js/selftest.js 设备上的自动走查，非 --selftest 构建里关闭
spike/        当初摸清平台事实的工装；不参与发布
server/       诊断日志的接收端：Cloudflare Worker + D1 的表结构，部署步骤在 server/README.md
tools/
  setup.sh            只跑一次：把电视地址/证书写进仓库外的 ~/.bilibili-tizen.conf
  deploy.sh           一条命令完成构建 + 安装 + 启动
  release.sh          打给陌生人的发布包，见「发布包」
  check.sh            deploy 和 release 共用的检查；卡发布
  collect.mjs         :8099 上的诊断收集器
  lint.mjs            抓「调用了不存在的东西」；卡发布
  accounts-verify.mjs 用假设备驱动整个账号层；卡发布
  md5-verify.mjs      把 md5.js 对着 node 的实现回环验证；卡发布
  mpd-verify.mjs      检查清单是否合法且转义正确；卡发布
  mirrors-verify.mjs  检查镜像是排序而不是丢弃；卡发布
  legacy-css-verify.mjs  app.css 里带 gap 的 flex 容器在 legacy-layout.css 里都有替身；卡发布
  compat-api-verify.mjs  收藏、关注、评论、点赞/投币/收藏的请求去向，以及没凭证不写；卡发布
  nav-verify.mjs      长按确认键开菜单、短按照常播放、方向键跨行；卡发布
  update-verify.mjs   自更新：签名、篡改、旧版本、shell 太新、标坏，以及 boot.js 在每种本地状态下选对代码；卡发布
  update-e2e.mjs      自更新在桌面浏览器里走一遍真的启动（临时钥匙，不碰 bilibili），不在 check.sh 里
  update-release.mjs  打更新包、签名，写 update/manifest.json 和 update/bundle-<版本>.json
  readme-shots.mjs    README 的截图（首页、搜索、弹幕、面板、设置、直播、顶栏；SHOTS=01,02 只拍几张；桌面浏览器、未登录、
                      会连哔哩哔哩，跑一次就好），先出到 dist/readme-shots 挑过再放进 docs/screenshots
  update-key.mjs      生成签名钥匙（只在换钥匙时用；--show 查对不对得上）
  pgc-verify.mjs      番剧：响应归一化、试看拒播、哪些卡片走番剧、开哪一集、搜索置顶折段、继续观看保留 ep_id、花絮 20 个一页；卡发布
  gated-verify.mjs    绕过 bilibili 的几道闸：排行 -352 的退路、写操作被网关按 Origin 拒后改走框、view 两个都 412 改问 app 端、aid↔bvid；卡发布
  diag-verify.mjs     诊断日志：去隐私、什么时候传什么时候不传、worker 收什么拒什么（node:sqlite 冒充 D1）、app.js 里没包的标题；卡发布
  diag-logs.mjs       读接收端里的诊断日志（令牌在 ~/.bilibili-tizen-diag-token）
  diag-local.mjs      本机冒充接收端（:8097），给 deploy.sh --diag 用
  d1-sqlite.mjs       上面两个用的 D1 替身
  history-refresh-verify.mjs  选推荐重取观看记录：20 秒下限、在途合用、续播行什么时候重画、焦点落在哪；卡发布
  live-options-verify.mjs     直播方向键：默认直接换台、打开设置后开直播间列表、确认才换、返回只关面板；卡发布
  live-errors-verify.mjs      直播出错：选的档解不了回到放过的档、prepare failed 算起不来、没出过画面不说「断了」、av1/hevc 的 4032 换编码还走 MSE；写操作 -352 不算出事；卡发布
  netfail-verify.mjs  没有回答的请求：断网等网络、在线走吊着的阶梯、403 照旧；铸强令牌吊着且断网不再铸；视频文件比时长短；app.js 那几个最终出口；
                      拆掉的播放器报的 7003 不算；单文件被拒又没 DASH 先要强令牌单文件；冷启动吊着的 HTTP 0 先问通不通；卡发布
  subtitle-controls-verify.mjs  面板里的字幕开关、选轨、语言偏好、迟到的响应作废；卡发布
  video-quality-verify.mjs    面板「画质」：一档一个结果、只管这个视频（到得了 player.js、不动设置页）、换了上限的预取不用、
                              播放器丢掉的档不列；被丢的档是哪道闸丢的（硬件分辨率 / 解码问询）记一次；卡发布
  autonext-verify.mjs         自动连播：分 P / 合集 / 番剧直接接着放、推荐照旧倒计时、片尾 20 秒预取、剩下的全在缓冲里算稳；卡发布
  hold-speed-verify.mjs       长按确认 2 倍速：短按、长按、连发、缓冲、播放器打断、覆盖层、播完（走 app.js 的 ended）、连发测量；卡发布
  livedm-verify.mjs   直播弹幕：inflate 对 zlib、拆包、过滤、连接重试 / 放弃（假 socket 假时钟）；--live 连一个真房间；卡发布
  danmaku-verify.mjs  弹幕：解析、去重、轨道不重叠；--browser 在桌面浏览器里量帧耗时；卡发布（node 那部分）
                      （电视上的帧耗时用 deploy.sh --dmperf 量，见「弹幕」）
  devserver.mjs       在开发机上跑 playurl/清单那套，不碰电视
  samsung-cert.mjs    无 GUI 的三星证书签发
  qr-verify.mjs       把 qr.js 过一遍真实解码器
  probe-gating.py     从开发机重新核对 CDN/API 的门禁规则
docs/         排查经过和测量（见「文档地图」）；screenshots/ 是 README 的截图
  操作手册-原始.md    最初的方案，留作参考；其中第 3 步
                     （用 VS Code 插件搞证书）是行不通的
```

## 仍然缺失

**仍然缺失**，大致按缺失感强弱排序：番剧进度同步到账号（上报参数没验证）；推荐里带 cid 的番剧集的面板没有正片和推荐（按普通稿件放）；（全站以外的分区 2026-10-18 做了，见「直播、自选分区页签」；UP 主页 2026-09-16 做了，见上；画质、清历史 2026-10-18 做了。）渐进式那条路的重启不验 `deadline`（DASH 侧
验；DASH 全灭后的最后一手 11-16 起验了）—— 要走到那一步得同时满足「这个稿件没有 DASH」加「暂停两小时后播放中出错」，
真遇到了表现仍是有声退出，不是冻屏。「拼不出播放清单」时列了音频却没有索引的那种还没见过。
5 小时的长稿件续播到 1 小时处卡死、判别探测在 598MB 处拿到 416（11-20 一台 Tizen 9）：像是文件比索引说的短，只此一例，没查。

还没在野外触发过的：番剧的地区限制提示、其他季；换令牌时在用的文件对不全、整个重建那条路；直播 TS 出画面前失败、降一档那条路。两个悬着的观测（有的稿件
AVPlay 必然打不开而地址是好的；播放头自己往回跳）见 `docs/播放与CDN.md` 末尾。
