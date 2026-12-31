# TaskLoot Mobile

手机版任务管理 + 老虎机 + 内置抖音浏览器网页锁（可选 Via 用户脚本）。纯 Java WebView 壳，Termux 内手工打 APK，不依赖 HBuilderX / Android Studio / 电脑。

底部四个标签页：**首页**（奖励条 + 未完成任务树 + 最近开奖）、**任务管理**（新建任务 + 进行中 / 已暂停 / 已完成）、**抖音**（打开内置浏览器）、**设置**（计时、音效、网页锁模式、数据导入导出与重置）。

## 规则

- 完成任务或子任务：先发基础奖励（顶级 金 1 / 钻 0.2；子任务 金 0.5 / 钻 0.1）
- 老虎机触发：每次完成任务 / 子任务 / 分组都会弹出（对齐桌面版，无触发概率与保底设置）
- 子任务必须全部完成，才能完成父任务；子任务完成也触发老虎机判定
- 任务树（对照桌面版 AimLoot）：子任务可继续分解成嵌套分组；未完成叶子子任务可「分解」为多个子项，已有运行进度迁入「原标题（原进度）」叶子；legacy 节点不可再分解
- 任务 UI 对齐桌面版：文件夹式先序扁平树（按层级缩进、叶子保留折叠列占位、同级按创建时间倒序且完成不换位、折叠隐藏整棵子树、空文件夹显示提示；折叠 / 状态圆点 / 进度 / 选中与聚焦路径高亮），默认不显示详情面板，点击节点后才在下方显示该节点详情与操作（再点一次收起）；根任务与叶子详情按桌面版显示「创建 YYYY-MM-DD HH:MM / 完成 YYYY-MM-DD HH:MM」（分组不显示时间，未完成或无时间不显示完成项）；首页「任务」区是一个统一文件夹面板，所有未完成顶层任务作为同级根目录按创建时间倒序排列（不再各自成卡片），底部共享「添加子任务」栏（可设 1–999 分钟）与详情面板，最下方「新建顶层任务」按钮仅输入标题创建（无备注，备注只在任务管理页填写）；任务管理页保留每个任务卡片 + 新建任务（标题 + 备注）+ 进行中 / 已暂停 / 已完成三标签
- 批量添加 / 分解：添加子任务栏留空点「添加」默认生成 `1`、`2`、`3`；也可输入 `1,2,3` 或中文逗号批量创建；分解任务弹窗默认 `1,2,3`，直接确定即生成三个子任务。单批最多 20 个，自动去重并跳过同级同名；同级新批次排在旧子项前，输入顺序保持不变
- 分组完成：子树所有叶子完成后可整组完成并触发一次老虎机；分组/叶子均支持折叠展开，聚焦路径自动展开；已完成卡片只读
- 亮屏计时：做「进行中」任务的聚焦叶子（默认第一个未完成叶子，在详情面板点「开始运行」或聚焦来切换）在手机亮屏时累计运行时间——统一由原生前台服务用单调时钟计时（毫秒精度），前台/后台/其他 App/内置抖音都连续累计，息屏/亮屏通过系统广播精确结算，熄屏暂停；WebView 只显示原生推送的计时结果，不再自行累加；子任务需达到最少运行分钟数（默认 10，可设 1–999；添加子任务时可单独调整该项）后才能完成；完成叶子后自动聚焦下一个未完成叶子
- 今日运行：原生计时器同步累计当天所有聚焦叶子的亮屏运行总时长（`daily.runMs`，本地日期 00:00 归零），首页奖励条实时显示「今日运行」；只做统计展示，不影响子任务完成门槛；「清零今日统计」会连同今日运行一同清零
- 同一时间只有一个进行中的顶层任务；新建任务时若已有进行中任务，新任务默认进入「已暂停」，在详情面板点「开始运行」或聚焦子任务切换。加载旧数据时若没有标记中的进行中任务，会把最新未完成任务设为进行中，其余暂停
- 保存保护：WebView 普通保存时，原生存储会合并保留同叶子更高的 `activeMs` 与同日更高的 `daily.runMs`，避免界面里的略旧状态覆盖后台计时；导入/重置使用强制覆盖
- 数据管理（设置 → 数据）：可导出/查看存档 JSON、粘贴 JSON 导入（自动补全字段并修复孤儿节点/父链环），也可「清零今日统计」或「重置全部数据」；存档为应用私有目录下的 `data.json`，采用临时文件 + `fsync` + 重命名原子写入
- 老虎机三符号：**金 / 钻 / 点**（概率取自桌面版虚拟带；桌面第 4 个符号 ♪ 的结果归入空转）
  - 三同金 0.558%：基础金币 × 1.5–4.0
  - 三同钻 0.0127%：基础钻石 × 0.3–1.0
  - 三同点 7.452%：滑动额度 + Zipf(α=0.9, 5–20) 次
  - 两同金 9.454%：基础金币 × 0.2
  - 两同钻 0.805%：基础钻石 × 0.05
  - 两同点 33.929%：滑动额度 + Zipf(α=0.9, 1–10) 次
  - 空转 47.789%
- 完成任务**不固定送额度**；只有老虎机转出「点」才给滑动额度
- 结果先结算写盘，再播动画；动画中途关掉不丢奖励、不重复发

## 老虎机演出（对齐 AimLoot 原版）

- **转轮**：Canvas 60fps 连续滚动，圆鼓透视（每圈 10 格，格高按 cos 压缩、由远及近绘制），象牙白鼓面 + 单一深蓝字 + 1px 横线 + 上下暗角；满速 9 格/秒，起步 1s S 曲线加速；加速未满速时「停」按钮禁用，10s 兜底自动停
- **停轴**：三轴同帧起刹，落定 1s / 2s / 3s；前两轴同号时第三轴按符号拉长（金 ×1.15、钻/点 ×1.25）
- **近失**（前两轴同号、第三轴不同，约占两同结果的 1/3，约 14.7%）：第三轴先停在“差 0.72 格”的过冲位 → 停驻约 125ms → 520ms 关键帧回弹（-0.30 → -1.00 → 过冲 -1.14 → 收回 -1.00），缺失符号停在赔付线上方一格；停稳后 300ms 揭晓文案（金「差一点！」、钻/点「就差一点！」）并闪烁（金 5 次、钻/点 7 次，每 400ms）
- **音效**：三轴各一条循环声（`slot_spin_a/b/c`，音量 0.45，停一轴停一条）、起步/减速过格 `reel_tick`（低速 ≤6.6 格/秒时）、停轴 `reel_stop`、悬念心跳 `suspense`、中奖 `slot_win`、近失 `near_miss` / `near_miss_high`
- **中奖闪亮**：只亮命中的转轮中线（两同亮两轴、三同亮三轴，150ms OutCubic 渐亮）；空转无中奖音
- 设置里可开关音效并调音量（默认开，80%）；震动反馈可在系统允许时生效
- 设置页可调「子任务最少运行」默认分钟数（1–999，默认 10）；在首页或任务卡片的「添加子任务」栏可对单个子项临时调整，并同步为新的默认值

## 内置浏览器模式（默认）

- 首页「▶ 打开抖音（内置浏览器）」→ 打开 `DouyinActivity`，WebView 默认加载 `https://www.douyin.com/?recommend=1&from_nav=1`（`m.douyin.com` 服务器端实测 404，不可用）
- 参考 Via 的交互：底部工具栏（后退 / 地址搜索框 / 前进提交 / 主页 / 菜单）
- 工具栏用竖排布局**占据独立高度，不浮在网页上遮挡内容**；下滑收起时连同高度一起收回（网页自动扩展），上滑或回顶再展开
- 地址框既能输网址也能输关键词：网址直达；关键词走抖音站内搜索
- **默认手机版 UA**（`MOBILE_UA`）；菜单或长按 `⌂` 可切到桌面版 UA（`DESKTOP_UA`，宽视口 + 双指缩放）
- 页面全屏视频通过自定义视图播放；`target=_blank` 弹出窗口仍限制在抖音域名内；系统返回键先退出全屏，再回退网页历史
- 菜单项：切换桌面/手机版、抖音首页（`www.douyin.com`）、重新加载、复制当前链接、用系统浏览器打开（Via / Firefox）、清除抖音网页数据（登录态）、网页诊断、退出 TaskLoot
- 诊断弹窗包含：URL、页面标题、当前模式、**WebView 内核真实 UA**、媒体能力（`canPlayType` + `MediaSource.isTypeSupported` 对 H.264/H.265）和页面日志
- 只允许 `*.douyin.com` / `*.iesdouyin.com` 在 WebView 内加载；拦截 `snssdk1128://` / `bytedance://` / `intent://` 等深链，不拉起抖音 App
- 不拦截主文档请求（`shouldInterceptRequest` 会绕过 WebView 的 Cookie 处理，导致抖音反爬 Cookie 存不下、页面无限刷新）；UA 直接由 `WebSettings.setUserAgentString` 提供
- 页面加载完成后通过 `evaluateJavascript` 注入 `assets/www/douyin-lock.js`
- 额度读写通过 JsBridge `TaskLootAndroid`：
  - `getCredits()`：读取 `pendingCredits`
  - `consumeCredit()`：原子扣 1 次，返回扣后余额（原本为 0 返回 -1）；仅当前页面为抖音域名时允许
  - `exitBrowser()`：返回 TaskLoot
  - `probe()`：同步返回 `url=...|credits=...|media=...` 字符串（不阻塞 UI 线程）
  - `reportScroll(y)` / `reportMedia(json)`：滚动手势（控制工具栏收起/展开）与媒体能力上报
- 每滑动一次（视频元素/currentSrc 变化）扣 1 次额度；额度为 0 时全屏遮罩、暂停静音视频、拦截 touchmove 等；点击遮罩按钮或悬浮徽章「🔒 N」面板里的返回按钮返回首页
- 登录 Cookie 保存在 App 私有 WebView 数据里，只手动在官方网页登录
- 返回首页时 `MainActivity.onResume` 调用 `window.__tasklootRefresh()` 刷新被扣减的额度

## Via 模式（可选）

- 设置 → 网页锁模式 → 勾选「Via 模式」（`allowViaPoll`，默认 **关闭**）
- 关闭时 `GET /poll` 永远返回 `{"pending":0}`，防止 Via 脚本把内置浏览器的额度抢走
- 打开后：Via 脚本 `via/webpage-lock.user.js` 每 3 秒轮询 `127.0.0.1:8765/poll`，一次取走全部 `pendingCredits`（轮询失败会退避，最长 60 秒）；额度存在脚本自己的 `localStorage` 中并按本地日期重置
- 内置浏览器与 Via 模式不要同时用

## 设置与数据

- **子任务最少运行**：1–999 分钟，默认 10；修改后影响新建子任务的默认门槛，添加子任务栏可逐项调整
- **老虎机音效**：开关与 0–100% 音量，保存在 `settings.soundEnabled` / `settings.soundVolume`
- **Via 模式**：`settings.allowViaPoll`
- **数据**：导出/查看存档 JSON、导入 JSON（可粘贴修改后导入）、清零今日统计（每日完成数/今日发放额度/今日运行时长，金币/钻石/额度不变）、重置全部数据
- 所有状态（任务树、奖励、历史、设置、每日统计、待发放额度）都在同一份本地 `data.json` 中；折叠、选中、展开等界面显示状态仅保存在内存

## 产物

- APK：`~/TaskLootMobile/TaskLoot.apk`（已复制到 `/sdcard/Download/TaskLoot.apk`）
- Via 用户脚本：`~/TaskLootMobile/via/webpage-lock.user.js`（已复制到 `/sdcard/Download/webpage-lock.user.js`）

## 安装

1. 点开 `/sdcard/Download/TaskLoot.apk` 安装（允许未知来源）。
2. 打开 TaskLoot，允许通知权限；看到前台服务通知「TaskLoot 运行中」。
3. 建议在系统设置里把 TaskLoot 设为「不受电池优化限制」。
4. 首页点「▶ 打开抖音（内置浏览器）」，在抖音网页里手动登录/浏览。
5. 额度为 0 时会被锁；返回 TaskLoot 完成任务/子任务，触发老虎机并转出「点」→ 额度增加 → 再进内置浏览器即可滑动对应次数。
6. 想用 Via：设置里打开 Via 模式，并在 Via 里添加 `webpage-lock.user.js`（匹配 `www.douyin.com` / `m.douyin.com`）。

## 目录结构

```
TaskLootMobile/
├── AndroidManifest.xml
├── res/                         图标/主题/字符串
├── assets/www/
│   ├── index.html
│   ├── style.css
│   ├── config.js                概率/奖励 + 转轮动画参数
│   ├── app.js                   首页/任务树/详情面板逻辑 + 转轮引擎 + 音效管理 + 设置/导入导出
│   ├── sounds/                  老虎机音效（来自 AimLoot 仓库 assets/sounds）
│   └── douyin-lock.js           注入到内置浏览器抖音页面的锁定脚本
├── java/com/taskloot/mobile/
│   ├── MainActivity.java        首页 WebView + AppBridge(openBrowser/setUiForeground) + 前后台刷新
│   ├── DouyinActivity.java      内置浏览器 WebView + LockBridge + 注入脚本 + 深链拦截
│   ├── BridgeService.java       前台服务（specialUse）：本地桥接 + 唯一原生亮屏计时器（单调时钟 + 息屏广播 + 通知栏状态）
│   ├── LocalServer.java         127.0.0.1:8765 HTTP 服务（界面/音效 + /poll + /api/state）
│   └── StateStore.java          data.json 原子读写 + 计时合并保护 + getCredits/consumeCredit/pollPending
├── via/webpage-lock.user.js     Via 网页锁脚本（可选）
├── tools/zipalign.py            纯 Python 对齐 + resources.arsc 不压缩
├── build.sh                     一键打包
└── taskloot.keystore             自动生成的签名密钥（请保留，升级要同一份）
```

## 本地接口

服务仅监听 `127.0.0.1:8765`。

- `GET /poll`：仅在设置 `allowViaPoll=true` 时取走并清零 `pendingCredits`，否则返回 `{"pending":0}`；只允许 `https://www.douyin.com`、`https://m.douyin.com` Origin 或无 Origin 请求，支持 CORS 预检
- `GET /api/state`：读取状态（需要 `X-TaskLoot: 1`，Origin 如存在仅允许本地界面）
- `POST /api/state`：保存状态（需要 `X-TaskLoot: 1` 和 `Content-Type: application/json`；可选 `X-TaskLoot-ResetToday: 1` 只清零 `daily` 与今日运行时长；`X-TaskLoot-Force: 1` 强制覆盖用于导入/重置）
- `GET /` 提供 WebView 界面与 `assets/www/` 下的静态资源

## 重新打包

```bash
cd ~/TaskLootMobile
./build.sh
```

依赖：`openjdk-21 aapt2 d8 apksigner zip unzip`，以及 `~/android-sdk/android.jar`（platform-35）。

## 音效来源

`assets/www/sounds/` 下的 wav 来自 AimLoot 仓库（GPL-2.0）的 `assets/sounds/`：`slot_spin_a/b/c`、`reel_tick`、`reel_stop`、`slot_win`、`near_miss`、`near_miss_high`、`near_miss_low`、`suspense`。发布时保留来源与许可证说明。

## 已知限制

- 只能锁 App 内浏览器里的抖音网页；锁不了系统抖音 App 或外部浏览器（外部用 Via 模式）
- 抖音移动网页可能要求登录/验证码、引导去 App、页面结构随版本变化；`douyin-lock.js` 的滑动检测可能需要按真机页面微调
- WebView 视频播放/全屏/性能受系统 Android System WebView 影响
- App 被系统杀后台后本地 HTTP 与后台亮屏计时均会停止；建议允许后台运行/关闭电池优化，且熄屏期间不计时、不补算
- 所有数据仅在本机；卸载/清除应用数据会清空任务、金币、历史、抖音登录态
