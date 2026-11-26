# 《枫泾麻将》全栈技术架构设计

## 1. 架构目标

- **纯规则引擎零漏洞**：将麻将胡牌、算番、抢杠、连庄、听牌分析与房间状态机沉淀为纯 TypeScript 确定性核心（`@fengjing/game-core`），零外部依赖，全覆盖单测与千局机器人自博弈回归。
- **零成本离线规则机器人**：使用“含百搭向听数（Shanten）+ 有效进张（Ukeire）+ 番型规划 + 残张防守”的本地规则 AI，完全替代外部 LLM API，毫秒响应、不联网、零费用。
- **三合一联机架构（离线单机 + 客户端作房主 + 可选云服）**：
  1. **离线单机**：前端 Web Worker 内嵌 `LocalHostController`，断网秒开 4 人局（1 真人 + 3 规则机器人），战绩存本地。
  2. **Android 客户端作房主**：原生 Android APK 内置零依赖 HTTP + RFC 6455 WebSocket 局域网服务（`LanHostServer.java`）与 UDP 局域网广播发现（`LanDiscoveryManager.java`）。同 Wi-Fi / 热点下的 Android APK、Windows 浏览器、iPhone/iPad Safari 扫码即可联机。
  3. **Windows / 云端房服**：`apps/server`（Node 24 + `ws` + 原生 `node:sqlite` + UDP 局域网发现广播）既可作为 Windows 一键本地房主运行，也可部署至云服务器。

---

## 2. Monorepo 目录结构

```text
mahjong_lan/
├── docs/
│   ├── rules.md              # 枫泾麻将权威规则规格书
│   └── architecture.md       # 架构设计文档
├── packages/
│   ├── protocol/             # 共享牌编码、WebSocket 协议、脱敏视图类型
│   └── game-core/            # 纯函数胡牌/听牌/算番引擎、对局状态机、规则 AI、房间管理与 LocalHost
├── apps/
│   ├── server/               # Node 24 + ws + node:sqlite + UDP LAN 广播服务端
│   ├── client/               # React 19 + Vite 新中式海派横屏麻将牌桌（含离线 Worker 与语音）
│   └── android/              # 原生 Android 沉浸式横屏 APK 壳 + 内置局域网房主服务
└── scripts/
    └── start-windows.bat     # Windows 一键启动本地房主与桌面窗口脚本
```

---

## 3. 核心设计原则

1. **单一真相源（Single Source of Truth）**：规则校验、听牌提示、AI 出牌建议、离线对局、局域网房主与云端房服共用同一份 `@fengjing/game-core`，彻底杜绝双端不一致。
2. **信息隔离防作弊**：`getPlayerView(state, seat, debugOpenHands)` 严格裁剪其他玩家手牌与暗杠牌面，仅在结算或开启调试上帝视角时全量展示。
3. **事件驱动音效与动效**：每次摸牌、出牌、碰、杠、胡、抢杠均产出递增 `seq` 的结构化 `TableEvent`，客户端精准播放男女声报牌语音与动作特效，不再靠 diff 猜测。
