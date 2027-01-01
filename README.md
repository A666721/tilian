# 题炼 · 离线刷题 App

把 HTML 题库装进手机，离线刷题：**导入 HTML、搜索题干与选项、点题看答案解析、顺序练习、题型练习、模拟考试、错题本、笔记**。全部数据保存在本机，不访问外网；两台设备连同一个 Wi-Fi 时可互传并合并刷题进度（仅此功能用到网络权限）。

- **Android 安装包（APK）**：见 [Releases](https://github.com/A666721/tilian/releases/latest)（每次推送 main 分支后由 GitHub Actions 自动构建，文件名 `tilian.apk`）
- **网页版（PWA，可添加到主屏幕）**：<https://a666721.github.io/tilian/>（GitHub Pages 已开启，推送 main 自动更新；手机 Chrome 菜单「添加到主屏幕」后可全屏离线使用）
- 详细方案文档见仓库同级目录中的 `HTML题库刷题App跨平台方案设计.docx`（未入库）

## 功能

| 模块 | 说明 |
| --- | --- |
| HTML 导入 | 上传 `.html` 文件（可多选），先预览再入库；支持规范 v1、期末题库「按题型合并」格式与常见手写 HTML；同文件内自动去重，无法识别的缺陷题跳过并提示原因 |
| 搜索 | 题干与选项一起检索，命中词高亮；命中选项会直接标出「选项 B」；点结果进入详情，自动展开答案与解析 |
| 点题即答 | 题目详情和练习中，点题干任意位置展开 / 收起答案与解析；未作答直接查看不计入作答、不进错题本 |
| 顺序练习 | 按题库原始顺序作答，退出、杀进程后从断点继续；答对后自动进入下一题（答错留在本页展示答案解析） |
| 题型练习 | 按题型（单选 / 多选 / 判断 / 填空 / 简答 / 名词解释）、章节范围与题量抽题；答对后自动进入下一题 |
| 模拟考试 | 随机组卷、倒计时（按时间戳计算，切后台不丢）、答题卡、标记、交卷自动判分、成绩报告与逐题回顾 |
| 错题本 | 练习 / 考试答错自动收录；记录错误次数与最近错误时间；可重做、移出、标记已掌握（错题重做连续答对 2 次自动标记） |
| 笔记 | 题目笔记（在解析下方随时写）+ 独立笔记（章节总结）；自动保存，可搜索、可删除 |
| 背景设置 | 首页底部「背景」：纯白 / 纯黑 / 跟随系统三选一，立即生效并记住；纯黑下状态栏、导航栏与全部页面配色一起变暗 |
| 云端同步 | 首页底部「同步」→「云端同步（WebDAV / 坚果云）」：配置 WebDAV 目录地址（默认 `https://dav.jianguoyun.com/dav/tilian/`）、账号和应用密码（仅保存在本机），点「立即云同步」先下载云端快照合并到本机（同家族旧题库自动更新、云端新增题库加入，保留错题/笔记/进度映射），再把合并后的最新题库和进度上传回云端，手机/平板/新设备都能拿到最新版题库和进度。首次使用自动创建云端目录；云端快照损坏时拒绝覆盖 |
| 局域网同步 | 同一 Wi-Fi 下两台设备互传：一台点「分享本机进度」，另一台「查找局域网设备」→ 点设备名拉取并合并且不删本机数据（支持两台设备各自导入的同一份题库自动对齐不重复；错题本取较大错误次数并保留已掌握，笔记以更新时间新者为准，作答/考试记录去重并入，进行中的练习/考试取进度更靠后的一方；同家族题库对端更新版本时自动替换过期题库并保留本机错题/笔记/进度映射）。同步页新增「同 Wi-Fi 自动同步过期题库」开关：两台设备都打开同步页并开启后自动共享、每 3 秒异步发现并拉取（原生后台线程发现 + 512KB 分块写入 + 复用文件流），只自动更新过期题库，不自动新增题库或合并进度。局域网数据只在两台设备间直传、不上传外网 |

## 导入的 HTML 格式

推荐使用**规范 v1**（完整说明见 App 内「格式说明」或 [`sample/template.html`](sample/template.html)，可直接体验的 [`sample/sample-bank.html`](sample/sample-bank.html) 含 32 道有机化学示例题）：

```html
<section class="quiz-pack" data-title="题库名称">
  <article class="quiz-item" data-type="single" data-chapter="章节名">
    <div class="stem">题干，可含 &lt;b&gt; &lt;sub&gt; 等简单标签</div>
    <ul class="options">
      <li data-label="A">选项 A</li>
      <li data-label="B">选项 B</li>
      <li data-label="C">选项 C</li>
      <li data-label="D">选项 D</li>
    </ul>
    <div class="answer" data-answer="A">A</div>
    <div class="analysis">答案解析</div>
  </article>
</section>
```

- `data-type`：`single` 单选、`multiple` 多选、`judge` 判断（不写选项，答案 `对` / `错`）、`fill` 填空（多个可接受答案用 `|` 分隔）、`short` 简答（`data-answer` 写参考答案）
- 答案也可标在正确选项上：`<li data-label="A" data-correct="true">`，此时可省略 `data-answer`
- **期末复习题库「按题型合并」格式（自动识别，无需转换）**：`<h2>第一部分 题目</h2>` / `<h2>第二部分 参考答案与解析</h2>` 下按 `<h3>题型（N 题）</h3>` → `<h4>第 N 题</h4>` → `<ul><li>题干：…</li><li>A. …</li></ul>` 排列，答案区按同序号给出 `答案：` 与 `解析：`。自动识别题型（单项/多项选择、判断、填空、简答、名词解释）；兼容选项与题干同行（`A.` / `A` / `(A)` / `A中文` 等写法）、一个 li 塞多个选项、选项字母重复（`A. A .…`）、判断题写成 `A. 对 / B. 错`、答案 `E；B` 双问两答（归为多选）等；原卷缺答案的题（答案写「未标注/未附标准答案」）照常导入，练习中只展示解析、不判对错、不进错题本；选项为纯图片无法还原的题会跳过并在导入预览里给出原因与题号。
- 也能识别手写 HTML：题目行 `1. 题干`，选项行 `A. 选项`，答案行 `答案：A` / `【答案】A`，解析行 `解析：…`
- 清洗规则：只保留 `b/strong/i/em/u/sup/sub/br/p/div/span/ul/ol/li/table/code/pre/img(data: URI)` 等安全标签，`script`、事件属性、外链图片一律丢弃
- 限额：单文件 ≤ 20MB，单包 ≤ 2 万题

## 项目结构

```
index.html                 应用外壳（单页，hash 路由）
manifest.webmanifest       PWA 清单
sw.js                      Service Worker（离线缓存；改前端后把 VERSION 加 1）
assets/
  css/app.css              全部样式（移动端优先，CSS 变量）
  icons/icon.svg           应用图标
  js/
    app.js                 入口：初始化、路由、底部导航
    util.js                工具函数（转义、哈希、时间、题型文案）
    db.js                  IndexedDB 封装
    store.js               应用状态与数据访问（题库 / 错题 / 笔记 / 考试 / 本地会话）
    parser.js              HTML 题库解析：规范 v1 + 启发式兜底 + 清洗
    search.js              中文 bigram 分词、倒排索引、排序与高亮
    importer.js            选择文件 → 解析 → 预览 → 入库
    card.js                题目卡渲染与判分（练习 / 详情 / 考试 / 复盘共用）
    ui.js                  图标、Toast、弹窗、确认框、格式说明、背景设置弹窗
    theme.js               背景主题（纯白 / 纯黑 / 跟随系统）：读写偏好、套用 data-theme、同步原生壳
    sync.js                刷题进度同步：快照导出 / 合并（题库内容指纹对齐、同家族过期题库升级、并发合并串行化）/ SyncTransport 通道注册表
    sync-cloud.js          云端同步（WebDAV / 坚果云）：配置本地保存、原生 HTTPS 请求桥、拉取合并并上传最新快照
    sync-auto.js           同 Wi-Fi 自动同步过期题库：自动共享快照、发现设备、只更新过期题库并重新共享
    sync-lan.js            局域网通道（SyncTransport id='lan'）：经原生桥分块共享快照，UDP 发现 + HTTP 拉取
    views/                 页面：home / banks / bank / detail / search / wrong / notes / practice / exam / sync
android/                   原生 WebView 壳（Gradle 工程，Java；依赖仅 androidx.webkit 与 OkHttp，后者用于 WebDAV 自定义方法）
  app/src/main/java/com/tilian/app/MainActivity.java
  app/build.gradle.kts     构建时自动把根目录 Web 资源复制进 assets/www
sample/                    示例题库与规范模板
tests/                     Node 单测（解析 / 搜索）与 Playwright 端到端冒烟测试
.github/workflows/android.yml   推送 main 自动构建 APK 并发布到 Release
```

## 在 GitHub 网页上直接改

1. 打开仓库 → 点开要改的文件 → 右上角铅笔图标（Edit this file）。
2. 改完点 **Commit changes**（提交到 `main`）。
3. 等 1–2 分钟：`Actions` 里的 **Build APK** 会自动跑完并把新包发布到 [Releases](https://github.com/A666721/tilian/releases/latest)；开了 Pages 的话网页版同步更新（如改了前端文件，记得把 `sw.js` 顶部的 `VERSION` 加 1，避免旧缓存）。
4. 常用的修改点：
   - 换文案 / 调样式：`assets/css/app.css`、`assets/js/views/*.js`
   - 识别规则：`assets/js/parser.js`
   - 应用名：`android/app/src/main/res/values/strings.xml`、`index.html`、`manifest.webmanifest`

## 本地开发与测试

需要 Node.js 18+（CI 用 21）与 Python 3（起静态服务器）。

```bash
npm install                 # 安装测试依赖（jsdom / playwright）
npm test                    # 解析器（含五科期末题库样本）与搜索的单元测试
python -m http.server 5173  # 起本地服务，浏览器打开 http://127.0.0.1:5173/
npx playwright install chromium   # 首次跑端到端前安装浏览器
node tests/e2e.mjs          # 浏览器端到端冒烟测试（导入→搜索→练习→错题→笔记→考试→持久化）
node tests/e2e-switch.mjs   # 切换题库回归测试（上一个题库的练习没做完时切到另一个题库，不应串成上一题库的题）
node tests/e2e-theme.mjs    # 背景设置回归测试（纯白 / 纯黑 / 跟随系统、刷新后保持、系统深浅色切换）
node tests/e2e-sync.mjs     # 局域网同步端到端测试（两台设备模拟：分享 → 发现 → 拉取合并，题库不重复、错题/作答合并）
node tests/e2e-sync-auto.mjs # 同 Wi-Fi 自动同步过期题库端到端测试（开启自动同步 → 自动拉取新版题库 → 原地更新并保留本机错题）
node tests/e2e-cloud.mjs     # 云端同步端到端测试（模拟 WebDAV：旧设备拉取云端新版题库 → 原地更新并保留错题 → 上传合并快照 → 新设备拿到新版题库与错题）
node tests/e2e-merged.mjs   # 用桌面「期末复习题库」真实文件验证：导入 分析化学/有机化学、名词解释练习、无答案题、图片渲染
node tests/merged-scan.mjs  # 打印五科题库解析统计（解析题数 / 跳过 / 题型分布）
```

> `tests/merged.test.mjs`、`tests/e2e-merged.mjs` 默认读取 `C:/Users/ding/Desktop/期末复习题库`（可用环境变量 `FENMO_DIR` 指定），目录不存在时自动跳过。五科去重版解析结果：分析化学 639/642、医药数理统计 147/147、有机化学 1297/1440（含 289 张图、55 道原卷无答案题）、药事管理学 657/657、药理学 1890/1908；被跳过的均为原卷本身选项残缺/答案越界的缺陷题。

本地打 APK 需要 JDK 17+、Android SDK（platform 35、build-tools 35.0.0）与 Gradle 8.11+。

**Windows 本机一键打包**（在本地电脑上构建，不依赖 GitHub Actions；脚本会自动拉取最新代码、临时切阿里云镜像源、调用本机 JDK 21 + Android SDK + Gradle，并把产物收集到 `dist\`）：

```powershell
.\build-local.ps1
# 产物：dist\tilian-<版本号>.apk
```

Linux / 通用命令：

```bash
export ANDROID_HOME=/path/to/android-sdk
gradle -p android assembleDebug
# 产物：android/app/build/outputs/apk/debug/app-debug.apk
```

只改网页资源时不需要重新学 Android：`syncWebAssets` 任务会在构建前自动把根目录资源复制到 APK 里。

## 说明与边界

- **APK 使用固定自用签名**（`android/tilian.keystore`，**不随仓库提交**）：签名文件与口令仅保存在本机（`android/local.properties` 配置口令）与 GitHub 仓库 Secrets 中，本机构建与 GitHub Actions 构建签名一致，任何新版本都能直接覆盖安装、保留数据。这套签名仅供自用学习，**不要用于应用商店发布**；要上架时换用自己的私有 keystore 即可。首次从旧的 debug 签名版切换过来时需要先卸载一次。
- **最低系统**：Android 8.0（API 26）及以上；网页版需要现代 Chrome / Edge / Safari。
- **默认离线**：除手动触发的云端同步（WebDAV HTTPS）和局域网同步外不访问网络；唯一权限 `INTERNET` 用于云端同步及同一 Wi-Fi 下两台设备直连（本机临时 HTTP 服务 + UDP 发现，并允许明文 HTTP 访问局域网）；无存储权限，题库文件通过系统文件选择器（SAF）读取。
- **数据位置**：IndexedDB（题库、题目、错题、笔记、作答记录、考试记录）+ localStorage（进行中的练习 / 考试会话、云同步配置）。卸载应用或清除站点数据会清空，请知悉。Release 包不开启 WebView 远程调试，且关闭系统自动备份（`allowBackup=false`），避免本机云同步应用密码随备份导出；网页版不使用该原生桥。
- **简答 / 名词解释**不参与自动判分：练习中自评「答对 / 没答对」，考试中作为自评题，对照参考答案自评。
- **原卷缺答案的题**（期末题库里个别题）：照常可看题、看解析，但提交后只展示「原卷未提供标准答案」，不判对错、不计入统计、不进入错题本，考试中也归入自评题。
- **导入耗时参考**：桌面端 Chromium 导入有机化学 12.3MB（1297 题、289 张内嵌图）约 1.4 秒；手机端会慢几倍，属正常。
- 暂未实现：iOS 构建（业务代码全部为纯 Web，后续可直接用 Capacitor 打包）。云端同步当前支持标准 WebDAV 目录（适配坚果云，首次使用会自动创建 `tilian/` 目录），账号与应用密码保存在本机 localStorage，不会写入同步快照。Android 原生桥使用 OkHttp 发送 PROPFIND/MKCOL/PUT/GET（系统 HttpURLConnection 不支持自定义方法）；真机已验证这些请求可到达坚果云并正确返回 401/成功响应，完整账号同步请在同步页填入本人坚果云「应用密码」后点「保存并测试连接」。
