<div align="center">
  <img src="apps/client/public/icon.png" alt="枫泾麻将图标" width="108" />
  <h1>枫泾麻将（百搭 · 离线与局域网联机）</h1>
  <p>
    <strong>纯离线单机 · Android 手机一键作房主 · Windows 桌面房服 · 3D 实景牌桌 · 五维性格规则 AI</strong>
  </p>
</div>

**枫泾麻将** 是一套支持 **纯离线单机、Android 手机一键当房主、Windows 桌面一键当房主、以及可选云端部署** 的百搭麻将全栈应用（已完全移除旧版大模型外部 API 依赖，改用毫秒级纯本地规则引擎机器人）。

详细规则见 [docs/rules.md](docs/rules.md)，系统架构见 [docs/architecture.md](docs/architecture.md)。

---

## 界面预览

### 3D 立体实景牌桌（17 堆真实 136 张牌墙 · 掷骰开门 · 原地翻百搭）

![3D 立体实景牌桌](docs/images/table-3d.jpg)

| 枫泾古镇夜景大厅 | 外观材质与声线设置 |
| :---: | :---: |
| ![枫泾古镇大厅](docs/images/lobby.jpg) | ![外观材质与语音设置](docs/images/appearance.jpg) |
| **2.5D 清晰平面（玄墨鎏金 × 朱漆雅堂）** | **机器人五维随机性格详情卡** |
| ![2.5D 玄墨鎏金牌桌](docs/images/table-obsidian-2d.jpg) | ![机器人五维性格参数](docs/images/bot-personality.jpg) |

---

## 核心特性

1. **权威百搭规则引擎（`@fengjing/game-core`）**：
   - 136 张无花牌，翻 1 张指示牌即为百搭（共 3 张可摸），百搭禁碰/杠、允许主动打出；
   - 无吃牌、不点炮，仅自摸与抢杠胡（抢杠百搭禁代、包三家、多人抢杠顺位裁决）；
   - 番型连乘、勒子 16 封顶：字一色/天胡/地胡/抢杠 ×16、清一色/大吊车(单吊)/三百搭 ×8、碰碰胡 ×4、无百搭/杠开 ×2；
   - 连庄规则：自摸/天胡/地胡由赢家坐庄；抢杠胡与流局由上局庄家连庄。
2. **零成本纯规则离线机器人（休闲 / 进阶 / 大师 + 五维随机性格系统）**：
   - 基于含百搭精确向听数（Shanten）+ 残张有效进张（Ukeire）+ 大牌规划（清一色/字一色/碰碰胡/大吊车）+ 场况防碰杠策略；
   - **五维性格系统**：每位机器人随机分配固定 `250` 点属性池到大牌野心 / 碰杠激进 / 沉稳防守 / 清门执念 / 快攻效率，同桌自动形成 `狂赌大牌`、`暴躁碰杠`、`沉稳防守`、`闪电快胡`、`巧手做牌`、`鬼才变阵` 等迥异风格（点击牌桌机器人铭牌可随时查看五维属性）；
   - 补杠采用期望值决策：杠开收益 vs 依明牌推算的抢杠风险（相邻牌现世程度、对手听牌概率、副露花色），只在“收益高且几乎不可能被抢”时补杠；
   - 平均决策仅 `~0.5ms/步`，纯离线运行，内置牌桌“规则提示”与实时听牌浮条。
3. **四合一运行模式（无需常开云服务器）**：
   - **纯离线单机**：内置 Web Worker 权威房服，断网秒开 4 人局；
   - **Windows 独立桌面客户端（Tauri 2 + 防作弊加固）**：免装 Node.js，安装包仅约 `6~10 MB`，Release 版原生禁用 WebView2 DevTools、右键检查与 `F12` 调试热键，同时内置 Rust 版局域网 HTTP/WS 房主服务与 UDP 雷达自动发现（与安卓端双向互通），支持一键发版构建（GitHub Actions）；
   - **Android 手机一键作房主**：APK 内置零依赖 HTTP/WS 服务端与 UDP 局域网广播发现，生成二维码，同 Wi-Fi / 热点下安卓、Windows、iPhone 扫码即可同桌；
   - **可选独立 Node 房服 / 云端部署**：双击 `scripts/start-windows.bat` 或运行 `npm run start:server` 即可启服，支持 UDP 局域网广播被自动发现。
4. **3D 真实立体牌桌 + 2.5D 双模式 UI 与全套原创视听体验**：
   - 内置 **Three.js WebGL 真实 3D 立体牌桌**：136 张实体牌墙（四家各 17 堆 × 2 层严格 1:1 对应余牌）、庄家真实掷双骰子开门与 4-4-4-1 起手摸牌动画、牌墙原地 180° 翻百搭及摸至百搭位自动飞移末张右侧动效、抛牌弧线动画与点击/上滑出牌；
   - 支持 **3D / 2.5D 一键切换**、**3 套独立麻将牌材质**（象牙翠玉 / 玄墨鎏金 / 龙泉青瓷）与 **3 套桌布主题**（古镇翠玉 / 朱漆雅堂 / 青花夜月）自由混搭；
   - **8 套语音（含东北方言与沪语男女声，同桌四家自动分配不同声线）** + **22 组物理建模麻将拟真音效**（掷骰落盘 / 牌落绒面木桌 / 摸牌牌碰牌 / 洗牌 / 翻百搭 / 碰 / 杠 / 听牌 / 抢杠 / 胡牌 / 勒子 / 流局等），可通过 `python3 scripts/generate-audio.py` 生成或调音。
   - 沪语男声通过 CosyVoice3 转换既有沪语台词的音色，成品随客户端打包。在已配置 CosyVoice3 MLX 的环境中，可用 `python3 scripts/generate-audio.py --shanghai-male-model mlx-community/Fun-CosyVoice3-0.5B-2512-fp16 --force` 重新生成。

---

## 快速开始

### 1. 安装依赖与运行全量测试
```bash
npm install
npm test
```

### 2. 运行规则机器人自博弈基准（duplicate 赛制：同牌墙 4 座位轮换，消除牌运方差）
```bash
npm run bench:ai              # 默认 200 副牌墙（约 1 分钟）
npm run build:core && node packages/game-core/dist/__tests__/bench-ai.js 600   # 自定义牌墙数
```

### 3. 启动本地 / 局域网 / 云端房服（Windows / Linux / Termux）
```bash
npm run start:server
```
Windows 用户也可直接双击 `scripts/start-windows.bat` 一键启动本地房主并打开牌桌窗口（默认端口 `3002`）。

### 4. 编译签名 Android APK（支持手机与平板横屏）
```bash
npm run build:apk
```
构建产物位于：`apps/android/dist/fengjing-mahjong-debug.apk`

### 5. 构建 Windows Tauri 2 桌面安装包（支持本地与 GitHub Actions 自动发版）
- **自动发版（推荐）**：推送 `v*` 标签（如 `git tag v2.1.0 && git push origin v2.1.0`）或在 GitHub Actions 页面手动触发 `Build & Release`，即可自动构建并发布：
  - `fengjing-mahjong-windows-x64-setup.exe`（Windows NSIS 安装包，Release 原生禁 DevTools 防作弊，支持内置热更新）
  - `fengjing-mahjong-windows-x64-portable.zip`（Windows 免安装绿色单文件版）
  - `fengjing-mahjong-android.apk`（Android 签名安装包，支持应用内一键热更新）
  - `hot-update-bundle.zip` + `latest.json`（客户端开屏自动检测 / 手动检查更新与 SHA-256 校验热更新包）
- **Windows 本地构建**（需已安装 Rust 与 Node.js 22+）：
```bash
npm install
cd apps/desktop
npx @tauri-apps/cli@2 build --bundles nsis
```

### 6. 构建 iOS 客户端

需要 macOS、Xcode 16 或更新版本、iOS 模拟器和 Node.js 22+。客户端支持 iOS / iPadOS 17 及以上，安装包内置横屏牌桌、离线规则引擎和语音包。

```bash
npm ci
npm run build:ios
```

模拟器应用位于 `apps/ios/build/Build/Products/Debug-iphonesimulator/FengjingMahjong.app`。也可以在生成网页资源后打开 `apps/ios/FengjingMahjong.xcodeproj`，选择 `FengjingMahjong` scheme 和目标设备运行。真机安装需要在 Xcode 中选择自己的签名团队。修改 Web 客户端后，重新运行 `npm run build:core && npm run build:client` 即可更新 Xcode 打包的资源。

iOS 可使用现有 P2P 入口，也可以在「输房号加入 → 局域网/IP」粘贴房主分享的加入链接，应用会自动识别服务器地址和房号。手动输入地址和房号也可入座。局域网房主服务和自动发现需要后续的 iOS 原生适配。iOS 的游戏资源随应用版本发布。
