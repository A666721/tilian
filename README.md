# 题炼 · 离线刷题 App

把 HTML 题库装进手机，离线刷题：**导入 HTML、搜索题干与选项、点题看答案解析、顺序练习、题型练习、模拟考试、错题本、笔记**。全部数据保存在本机，不联网、不申请任何权限。

- **Android 安装包（APK）**：见 [Releases](https://github.com/A666721/tilian/releases/latest)（每次推送 main 分支后由 GitHub Actions 自动构建，文件名 `tilian.apk`）
- **网页版（PWA，可添加到主屏幕）**：<https://a666721.github.io/tilian/>（首次使用需在仓库 `Settings → Pages` 里把 Source 选为 `Deploy from a branch → main → / (root)`）
- 详细方案文档见仓库同级目录中的 `HTML题库刷题App跨平台方案设计.docx`（未入库）

## 功能

| 模块 | 说明 |
| --- | --- |
| HTML 导入 | 上传 `.html` 文件（可多选），先预览再入库；支持规范 v1 与常见手写 HTML 两种结构；同一文件内自动去重 |
| 搜索 | 题干与选项一起检索，命中词高亮；命中选项会直接标出「选项 B」；点结果进入详情，自动展开答案与解析 |
| 点题即答 | 题目详情和练习中，点题干任意位置展开 / 收起答案与解析；未作答直接查看不计入作答、不进错题本 |
| 顺序练习 | 按题库原始顺序作答，退出、杀进程后从断点继续 |
| 题型练习 | 按题型（单选 / 多选 / 判断 / 填空 / 简答）、章节范围与题量抽题 |
| 模拟考试 | 随机组卷、倒计时（按时间戳计算，切后台不丢）、答题卡、标记、交卷自动判分、成绩报告与逐题回顾 |
| 错题本 | 练习 / 考试答错自动收录；记录错误次数与最近错误时间；可重做、移出、标记已掌握（错题重做连续答对 2 次自动标记） |
| 笔记 | 题目笔记（在解析下方随时写）+ 独立笔记（章节总结）；自动保存，可搜索、可删除 |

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
    ui.js                  图标、Toast、弹窗、确认框、格式说明
    views/                 页面：home / banks / bank / detail / search / wrong / notes / practice / exam
android/                   原生 WebView 壳（Gradle 工程，纯 Java，无第三方依赖除 androidx.webkit）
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
npm test                    # 解析器与搜索的单元测试（14 项）
python -m http.server 5173  # 起本地服务，浏览器打开 http://127.0.0.1:5173/
npx playwright install chromium   # 首次跑端到端前安装浏览器
node tests/e2e.mjs          # 浏览器端到端冒烟测试（导入→搜索→练习→错题→笔记→考试→持久化）
```

本地打 APK 需要 JDK 17+、Android SDK（platform 35、build-tools 35.0.0）与 Gradle 8.11+：

```bash
export ANDROID_HOME=/path/to/android-sdk
gradle -p android assembleDebug
# 产物：android/app/build/outputs/apk/debug/app-debug.apk
```

只改网页资源时不需要重新学 Android：`syncWebAssets` 任务会在构建前自动把根目录资源复制到 APK 里。

## 说明与边界

- **APK 为 debug 签名**，适合自用与学习；不要用于应用商店发布。如需正式签名，在 `android/app/build.gradle.kts` 增加 `signingConfigs` 并用自己的 keystore 即可。
- **最低系统**：Android 8.0（API 26）及以上；网页版需要现代 Chrome / Edge / Safari。
- **完全离线**：无网络权限、无存储权限；题库文件通过系统文件选择器（SAF）读取。
- **数据位置**：IndexedDB（题库、题目、错题、笔记、作答记录、考试记录）+ localStorage（进行中的练习 / 考试会话）。卸载应用或清除站点数据会清空，请知悉。
- **简答题**不参与自动判分：练习中自评「答对 / 没答对」，考试中作为自评题，对照参考答案自评。
- 暂未实现：云同步、多设备、iOS 构建（业务代码全部为纯 Web，后续可直接用 Capacitor 打包）。
