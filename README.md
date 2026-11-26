# Antigravity Token Usage Plugin

本地纯只读的 **Google Antigravity** Token 消耗统计插件（基于原生 MCP Apps 协议），支持 **macOS / Windows / Linux**，无需 `npm install`，零外部网络请求，零 CDP 注入。

## 功能特性

- **三种原生入口**：
  - **右侧边栏（`aux_pane`）**：在对话右侧边栏点击 **`+`** 菜单（或 **Overview → Plugins**）选择 **Token Usage**。
  - **左侧全页视图（`global`）**：从左侧导航栏 **Plugins → Token Usage** 打开双栏总览与明细视图。
  - **对话内联卡片**：直接提问「看看这次对话消耗了多少 Token」，触发 `inspect_conversation_tokens` 在对话流中渲染交互卡片。
- **精确 Token 拆解**（直接解析本机 `transcript.jsonl`，支持 Antigravity 2.0 App / CLI / IDE）：
  - **新增输入（`input_tokens`）**、**缓存读取（`cache_read_tokens` + 缓存命中率）**、**输出与思考（`output_tokens`）**、**非缓存消耗（新增输入 + 输出）**。
  - **上下文窗口峰值与当前长度**（`input_tokens + cache_read_tokens`）及逐步骤增长 SVG 曲线（含 `CHECKPOINT` 压缩点标记）。
- **多维度筛选与钻取**：
  - 支持 `今天 / 7 天 / 30 天 / 全部` 切换、端过滤（App / CLI / IDE）、搜索、子代理开关、5 种排序、每日趋势堆叠柱状图、按模型汇总。
  - 点击任意会话可查看 **按轮次（Turns）** 和 **按步骤（Steps）** 消耗明细。

## 在另一台电脑安装（macOS / Windows / Linux）

前置条件：本机已安装 **Node.js 18+**（运行期已内置单文件产物 `dist/server.mjs` 和 `dist/app.html`，**无需运行 `npm install`**）。

### 方式一：使用 Antigravity CLI 一键安装（推荐）

```bash
agy plugin install https://github.com/xincun/antigravity-token-usage
```

### 方式二：直接 `git clone` 到全局插件目录（无需安装 `agy` CLI）

**macOS / Linux**：

```bash
mkdir -p ~/.gemini/config/plugins
git clone https://github.com/xincun/antigravity-token-usage.git ~/.gemini/config/plugins/token-usage
```

**Windows (PowerShell)**：

```powershell
New-Item -ItemType Directory -Force "$env:USERPROFILE\.gemini\config\plugins" | Out-Null
git clone https://github.com/xincun/antigravity-token-usage.git "$env:USERPROFILE\.gemini\config\plugins\token-usage"
```

克隆完成后 Antigravity 会自动发现并加载插件（若已打开 Antigravity，刷新一次或重开即可在侧边栏 `+` 与左侧 **Plugins** 看到 **Token Usage**）。

### 后续更新

如果用方式二安装，更新只需在插件目录执行 `git pull`：

```bash
# macOS / Linux
git -C ~/.gemini/config/plugins/token-usage pull

# Windows (PowerShell)
git -C "$env:USERPROFILE\.gemini\config\plugins\token-usage" pull
```

## 本地开发与重新构建

如果修改了 `server/` 或 `ui/` 源码，执行以下命令重新生成 `dist/server.mjs` 和 `dist/app.html`：

```bash
npm install
npm run build
agy plugin validate . --strict
```

## 隐私说明

插件仅以只读方式扫描本机 `~/.gemini/antigravity*/brain/<id>/.system_generated/logs/transcript.jsonl`（及可选通过本机回环 `127.0.0.1` 的 `ConversationService` 补全会话标题），不向任何外部服务器发送数据。
