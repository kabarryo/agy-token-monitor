# agy-token-monitor

**Antigravity Token & 缓存监控插件** —— 专为 Google Antigravity 桌面版（macOS / Linux）打造的本地 MCP App 插件，实时展示每个会话与跨会话的 **Token 消耗量**、**Prompt 缓存命中率**、**闲置掉缓存告警** 及 **参考费用折算**。

## 功能特性

- **双界面入口，自适应深浅主题与极窄边栏**
  - **右侧辅助面板（`aux_pane`）**：在对话右侧 `+` 菜单打开，默认**自动跟随当前所在会话**（切换查看其他会话时可一键「回到当前」），并针对极窄边栏宽度做了响应式重排（紧凑 4 列 Tab、2 行步骤卡片、会话卡片视图、可滚动高密度柱状图），可一边对话一边实时查看。
  - **左侧导航全页仪表盘（`global`）**：独立全页视图，查看今日 / 近 7 天 / 近 30 天 / 全部汇总趋势、按模型与项目分组统计、历史会话明细搜索与排序。
- **核心与扩展指标**
  - **Token 细分**：新增输入（`input_tokens`）、缓存读取（`cache_read_tokens`）、总输入、输出（`output_tokens`）。
  - **实时缓存命中率与可选步数范围**：支持单步 / 会话 / 时间范围平均命中率；每步图与步骤明细支持 **近 12 / 24 / 48 / 96 步 / 全部** 自由切换并持久化，支持点击柱条锁定详情。
  - **掉缓存 / 低命中告警**：非首步且上轮上下文 ≥ 5K 时，低于设定阈值（默认 `50%`，可调 `30%–80%`）自动标记原因（如闲置超时导致缓存过期、缓存完全失效或大块新增输入）。
  - **折算费用估算 & 缓存节省**：对齐 Antigravity 当前全系模型与 Google / Anthropic 官方真实 API 单价（支持长上下文阶梯价与 95% 缓存读取折扣），设置页提供一键 **「刷新数据」** 在线拉取最新官方定价；支持 **USD / CNY** 切换，人民币自动按**银行当天信用卡还款购汇汇率（美元现汇卖出价，每日更新一次）**换算。
  - **多维度分组**：支持按模型、按项目/工作区分组汇总。
- **低延迟启动 & 无打断自动刷新**
  - 顶部栏与设置页随时切换刷新频率（**手动 / 2s / 3s / 5s / 10s / 30s**），展开下拉框或搜索输入时自动暂缓 DOM 刷新，绝不打断操作。
  - 轮询刷新工具声明为 `visibility: ["app"]`，仅供前端面板内部调用，不占用模型上下文；内置行级预过滤、磁盘索引缓存与启动后台预热，热态刷新毫秒级响应。
- **快捷键配合**
  - 推荐保持右侧边栏打开「Token 监控」，使用 Antigravity 原生 **`Cmd + Shift + B`** 一键秒显/隐藏侧栏、**`Cmd + Shift + M`** 最大化/恢复侧栏；面板内支持 **`R`** 立即刷新、**`1 / 2 / 3 / 4`** 切换标签页。
- **纯本地、零云端上传**
  - 仅在本地只读解析 `~/.gemini/antigravity/brain/*/.system_generated/logs/transcript.jsonl`，并按文件 `mtime + size` 做增量缓存。

## 快速安装（无需构建）

仓库已包含编译好的单文件产物（`dist/server.cjs` 与 `dist/app.html`），只需本机已安装 Node.js（≥ 18），执行一条命令即可安装：

```bash
git clone https://github.com/kabarryo/agy-token-monitor.git ~/.gemini/config/plugins/token-monitor
```

Antigravity 会自动发现 `~/.gemini/config/plugins/` 下的插件，**无需重启 App**：
1. **右侧常驻面板**：点击对话右侧辅助面板顶部的 **`+`** → **Token 监控**
2. **左侧全页仪表盘**：在左侧边栏点击 **Token 监控**

### 更新插件

```bash
cd ~/.gemini/config/plugins/token-monitor && git pull
```
更新后在 Antigravity 的 **MCP Servers** 设置中重启 `token-monitor_monitor`（或重新开关插件）即可生效。

### 卸载插件

```bash
rm -rf ~/.gemini/config/plugins/token-monitor
```

## 从源码开发与构建

```bash
git clone https://github.com/kabarryo/agy-token-monitor.git
cd agy-token-monitor
npm install
npm run build
```

构建脚本 [`scripts/build.mjs`](scripts/build.mjs) 会自动生成：
- `dist/server.cjs`：打包后的独立 Node MCP Server（运行时零 `node_modules` 依赖）
- `dist/app.html`：内联 `@modelcontextprotocol/ext-apps` SDK 与样式的单文件 MCP App 前端

## 目录结构

```text
agy-token-monitor/
├── plugin.json           # Antigravity 插件清单
├── mcp_config.json       # MCP Server 启动配置
├── assets/logo.svg       # 插件图标
├── bin/start-server.sh   # 兼容 macOS GUI 最小 PATH 的启动脚本
├── dist/
│   ├── server.cjs        # 打包后的独立 MCP Server
│   └── app.html          # 自包含 MCP App HTML
├── src/
│   ├── dataEngine.mjs    # transcript.jsonl 增量解析与指标聚合引擎
│   ├── pricingEngine.mjs # 官方模型 API 单价基线、在线同步与阶梯计费引擎
│   ├── fxEngine.mjs      # 银行当天购汇汇率（现汇卖出价）每日缓存引擎
│   ├── server.mjs        # MCP Server 工具与 ui:// 资源注册
│   └── ui/               # 前端样式、模板与交互逻辑
└── scripts/build.mjs     # esbuild 构建脚本
```

## 说明

- 费用估算默认对齐 Google（`ai.google.dev`）与 Anthropic（`platform.claude.com`）官方公开 API 单价，可在设置页点击「刷新数据」在线同步最新定价；人民币折算采用中国银行（备选招商银行）当天美元现汇卖出价（每日更新一次）。以上金额仅用于衡量缓存节省效果与模型开销对比，Antigravity 订阅套餐以平台实际配额为准。

## License

[MIT](LICENSE)
