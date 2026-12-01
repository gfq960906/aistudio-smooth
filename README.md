# AI Studio Smooth · 长对话加速

> 给 Google AI Studio 的长对话做一次彻底的本地性能优化：消息一多、公式一密、回答一长，页面不再拖泥带水。

[![Manifest](https://img.shields.io/badge/Manifest-V3-blue)](#)
[![Version](https://img.shields.io/badge/version-1.1.0-green)](#)
[![License](https://img.shields.io/badge/license-MIT-yellow)](#)
[![No API](https://img.shields.io/badge/API-%E4%B8%8D%E8%B0%83%E7%94%A8-lightgrey)](#)

---

## 这是什么

Google AI Studio 的长对话会随着消息数量增长而明显变卡：每条历史消息都完整参与布局与绘制，满屏 KaTeX 公式与代码块时尤其明显。

本扩展在**不修改、不删除、不上传**任何对话内容的前提下，只调整浏览器本地的**渲染层**：让离屏内容真正被跳过、让流式吐字不再逐 token 布局、让输入框不再被页面变更检测拖慢。

所有逻辑全部运行在本地，**不调用 Gemini API，不需要 API Key，不读取对话正文**。

---

## 功能

### 1. 智能节点控量（核心）
- 默认只保留最新 **8 条**消息参与渲染，其余历史消息以 `display:none` + `content-visibility:hidden` + `contain:strict` 完全跳过布局、绘制与命中检测。
- 同时按 **DOM 节点总量**动态收紧窗口：超过 `7500` 节点时自动减少可见消息（至少保底 4 条），专门应对「消息不多但单条极长 / 满屏公式」的场景。
- 触发门槛按复杂度判定（消息 ≥ 10 条或节点 ≥ 2800），不再傻等固定条数。

### 2. 防抖流式渲染
- 生成过程中把已完成段落做 `contain: layout style` 隔离；
- 正在高频吐字的尾部块按 `~340ms` 节拍批量刷新，并用真实高度锁定占位，**页面不上下跳**；
- 四种模式可选：智能防抖刷新（推荐） / 分段显示 / 原生逐字实时 / 生成完再显示。

### 3. 预热型“零卡顿”原位输入
- 一个 iframe 预热复用，点输入框瞬时接管，不再每次重建造成延迟；
- 打字全程**不触发 Angular 变更检测**，只在「空 ↔ 非空」边界同步一次以点亮 Run 按钮；
- 按 **Enter 直接 Run**，**Shift+Enter 换行**，并处理中文输入法选词回车误发。

### 4. 克制的交互层
- 明暗主题自适应半透明悬浮胶囊（可拖动、可迷你化、可重置位置）；
- 面板内实时展示「渲染节点：活跃 / 总计（减轻 XX%）」；
- 滚到对话顶部时自动浮出**原位展开条**：`已隐藏 N 条 · [+8 条] [全部显示]`，展开时保持阅读位置不乱跳；
- 点击空白或按 `Esc` 关闭面板；扩展图标弹窗也可直接调参。

---

## 安装

### Chrome / Edge（开发者模式加载）

1. 下载本仓库（`Code → Download ZIP`）并解压，或 `git clone`；
2. 地址栏打开 `chrome://extensions/`（Edge 为 `edge://extensions/`）；
3. 打开右上角 **开发者模式**；
4. 点击 **加载已解压的扩展程序**，选择包含 `manifest.json` 的文件夹；
5. 打开 [Google AI Studio](https://aistudio.google.com/)，刷新页面即可看到右下角 `⚡` 胶囊。

> 本项目未上架 Chrome 应用商店，因此以未打包扩展方式安装；重新打开浏览器时如提示“停用开发者模式扩展”，点保持启用即可。

---

## 使用

| 操作 | 说明 |
| --- | --- |
| 点击 `⚡` 胶囊 | 打开设置面板 |
| 拖动胶囊 | 移动到合适位置（自动记忆） |
| 滚到对话顶部 | 浮出「展开更早消息」条 |
| `Esc` / 点击空白 | 关闭面板 |
| `Ctrl+F` | 提示需要展开历史才能搜索全文 |

常用设置：

- **保留最新消息**：8 条（推荐）；公式极密的长文可调到 4～6 条；
- **智能节点控量**：建议常开；
- **生成时加速**：默认「智能防抖刷新」；想完全实时可切「原生逐字实时」；
- **按 Enter 直接 Run**：默认开；关掉后回退到页面默认快捷键。

---

## 实现原理

| 优化点 | 手段 |
| --- | --- |
| 历史消息不参与渲染 | `display:none` + `content-visibility:hidden` + `contain:strict`（保留 Angular DOM，不破坏状态） |
| 离屏可见消息延迟布局 | `content-visibility:auto` + `contain-intrinsic-size` |
| 长文内部块级跳过 | 段落 / 列表 / 表格 / `ms-code-block` / `ms-thought-chunk` 统一 `content-visibility:auto` |
| 流式吐字频繁重排 | 尾部块 `content-visibility:hidden` 按帧窗口分批释放，保留占位高度 |
| 输入卡顿 | 预热 iframe 接管输入，打字期间不写回受控 textarea |
| 扩展自身开销 | MutationObserver 仅浅监听消息列表容器，不使用 `:has()` 热路径选择器 |

> 关键设计：**从不删除或重写 Angular 管理的节点**，只添加/移除 class，因此不会损坏对话、不会影响刷新与导出。

---

## 常见问题

**Q：会不会影响对话内容或丢失历史消息？**
不会。历史消息只是 `display:none`，DOM 仍在页面中，随时可一键展开；刷新或切回仍由 AI Studio 自己加载。

**Q：会不会被 Google 判定为异常使用？**
不涉及任何网络请求与接口调用，只改本地 CSS/DOM 展示属性，与广告拦截器类扩展性质相同。

**Q：展开后滚动位置会跳吗？**
不会。展开时以当前可见的第一条消息为锚点修正滚动偏移。

**Q：AI Studio 改版后失效怎么办？**
扩展依赖 `ms-chat-turn`、`ms-cmark-node` 等自定义元素。如果 Google 改结构，需要相应调整选择器；欢迎提 Issue。

---

## 更新日志

### v1.1.0
- 新增：按 Enter 直接 Run / Shift+Enter 换行（兼容中文输入法）
- 改进：原生输入框与流畅输入层双路径生效

### v1.0.0
- 全面重写：智能节点控量、防抖流式渲染、预热原位输入、主题自适应 UI、顶部原位展开条
- 移除全部 `:has()` 热路径选择器
- 修复旧版“默认 35 条 + 阈值 40 条”导致长公式对话根本不生效的问题

### v0.5.0 及更早
- 基础隐藏旧消息、分段显示、独立草稿窗口

---

## 目录结构

```
manifest.json        扩展清单（MV3）
background.js        草稿窗口服务
content.js           核心控制器：窗口计算、UI、观察器
content.css          渲染隔离样式
quiet-stream.js      流式生成加速引擎
quiet-stream.css     流式加速样式
inline-host.js       原位输入宿主（预热 iframe、Enter=Run）
inline.js            原位输入编辑层
inline.html          输入层页面
draft-bridge.js      草稿窗口与主页面桥接
draft.js / draft.html 独立草稿窗口
popup.html / popup.js 扩展图标弹窗
```

---

## 许可

[MIT](LICENSE) © 2026 Fuqiang Guo

## 免责声明

本项目为个人使用而开发的非官方工具，与 Google 无任何关联。Google AI Studio 可能随时变更前端结构，扩展可能因此失效。请自行评估使用风险。
