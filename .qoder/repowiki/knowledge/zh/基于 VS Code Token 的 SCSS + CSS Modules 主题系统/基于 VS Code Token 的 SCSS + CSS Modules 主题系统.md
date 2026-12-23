---
kind: frontend_style
name: 基于 VS Code Token 的 SCSS + CSS Modules 主题系统
category: frontend_style
scope:
    - '**'
source_files:
    - apps/desktop/src/styles/globals.scss
    - apps/desktop/src/styles/_themes.scss
    - apps/desktop/src/styles/_typography.scss
    - apps/desktop/src/shared/theme/theme.ts
    - apps/desktop/src/shared/ui/Button.tsx
    - apps/desktop/src/shared/ui/Controls.module.scss
    - apps/desktop/src/shell/AppFrame.tsx
    - apps/desktop/vite.config.ts
    - apps/desktop/package.json
---

## 1. 使用的体系与工具

- **框架**：React 19 + TypeScript，构建工具为 Vite（`apps/desktop/vite.config.ts`），通过 `@vitejs/plugin-react` 编译。
- **样式语言**：SCSS（Sass）。依赖 `sass`（devDependencies），全局样式位于 `apps/desktop/src/styles/`，组件级样式采用 **CSS Modules**（`.module.scss` 文件与同名 `.tsx` 组件一一对应）。
- **图标**：`@iconify/react` + `@iconify/json`，配合自研 `shared/ui/icons.ts` 提供统一图标入口。
- **图表**：ECharts（`echarts`）+ ZRender，用于首页指标/趋势图。
- **UI 组件库**：无第三方 UI 库。所有基础控件（Button、Card、Modal、Select、Switch、Tabs、Tooltip、DataTable、Pagination 等）均自实现于 `apps/desktop/src/shared/ui/`。
- **平台适配**：Tauri 桌面端，通过 `document.documentElement.dataset.platform`（`"macos" | "windows" | "linux"`）区分平台差异（见 `shell/AppFrame.tsx`）。

## 2. 关键文件

- `apps/desktop/src/styles/globals.scss` — 全局字体（PingFang-Medium、HFKos）、根变量（`--oa-ui-font`、`--oa-code-font`、`--oa-metrics-font`、`--oa-number-font`）、滚动遮罩、Tauri drag region 等。
- `apps/desktop/src/styles/_themes.scss` — 主题 token 定义中心，使用 `@mixin vscode-theme($tokens)` 把一组键值映射为 `--vscode-*` CSS 自定义属性；按 `data-theme="default-dark"` / `data-theme="default-light"` 切换两套配色。
- `apps/desktop/src/styles/_typography.scss` — SCSS 字号变量 `$font-size-2xs` … `$font-size-3xl`，被 `globals.scss` 以 `type.$font-size-base` 引用。
- `apps/desktop/src/shared/theme/theme.ts` — TS 侧主题枚举 `themeIds = ["default-dark", "default-light"]`、`applyTheme(themeId)` 写入 `documentElement.dataset.theme`。
- `apps/desktop/src/shared/ui/*.module.scss` — 每个 UI 组件一个模块样式文件，全部通过 `var(--vscode-*)` 或 `var(--oa-*)` 取值。
- `apps/desktop/src/shared/ui/Button.tsx` + `Controls.module.scss` — 示例：`variant`（`primary`/`secondary`）与 `size`（`medium`/`small`）组合类名。
- `apps/desktop/src/shell/AppFrame.tsx` — 启动时设置 `documentElement.dataset.platform`，并注入 `styles.windows` 等平台类。
- `apps/desktop/package.json` — 声明 `sass`、`@iconify/react`、`echarts`、`monaco-editor` 等前端依赖。
- `apps/desktop/vite.config.ts` — Vite 配置，base 为 `/__byok-api__/`，开发端口 1420，集成 `code-inspector-plugin` 与 `staticI18nPlugin`。

## 3. 架构与设计约定

### 3.1 双层 CSS 自定义属性（Design Tokens）

- **VS Code 风格 token**：`_themes.scss` 中的 `--vscode-*` 变量（如 `--vscode-button-background`、`--vscode-input-border`、`--vscode-errorForeground`、`--vscode-list-hoverBackground` 等）由 `@mixin vscode-theme` 批量生成，覆盖 foreground、editor、input、button、dropdown、badge、scrollbar、notifications、checkbox 等语义域。组件样式一律引用这些变量，从而天然支持 dark/light 主题切换。
- **应用级 token**：`globals.scss` 中定义的 `--oa-*` 变量（如 `--oa-card-radius: 9px`、`--oa-overlay-radius: 8px`、`--app-content-top`、`--scroll-shadow-bottom-size`）以及字体族变量，作为业务层设计令牌。
- **平台差异化**：`:root:not([data-platform="macos"])` 下覆盖 `--oa-card-radius` 与 `--oa-overlay-radius`，说明圆角在 macOS 与非 macOS 上不同。

### 3.2 主题切换机制

- TS 侧：`theme.ts` 导出 `themeIds`、`themeOptions`、`isThemeId()` 类型守卫与 `applyTheme(themeId)`。
- DOM 侧：`applyTheme` 将 `document.documentElement.dataset.theme` 设为 `"default-dark"` 或 `"default-light"`。
- CSS 侧：`:root[data-theme="default-dark"]` / `:root[data-theme="default-light"]` 两个选择器块分别输出对应 token 集合，并设置 `color-scheme`。

### 3.3 组件样式组织

- 每个 React 组件与其 `.module.scss` 同目录、同名，通过 `import styles from "./Xxx.module.scss"` 引入，类名以 `styles.xxx` 形式拼接（如 `Button.tsx` 中 `[controls[variant], size === "small" && controls.small, className]`）。
- 组件内部使用 BEM 风格的简单命名（`.primary`、`.secondary`、`.small`、`.iconButton`、`.danger`、`.spin` 等），不强制使用 `&__` / `&--` 前缀。
- 动画集中在样式文件中（如 `@keyframes spin`），未抽到独立动画库。

### 3.4 字体与排版

- 全局字体通过 `@font-face` 注册 `PingFang-Medium` 与 `HFKos`（来自 `shared/assets/fonts/`），`font-display: swap`。
- 字号层级由 `_typography.scss` 的 SCSS 变量集中管理，`globals.scss` 以 `type.$font-size-base` 应用到根元素。
- 代码字体使用 `ui-monospace` 回退链，数字字体使用 `HFKos`。

### 3.5 响应式策略

- 未发现媒体查询断点或 Tailwind 响应式类。页面布局主要依赖 Flex/Grid 与百分比宽度（`html/body/#root { width: 100%; height: 100%; overflow: hidden; }`），通过 `AppLayout` / `PageLayout` / `VirtualPage` 等 shell 组件组织区域，而非 CSS 媒体查询。

## 4. 观察到的约定与约束

- **样式必须走 SCSS + CSS Modules**：组件样式以 `.module.scss` 形式存在并被 TSX 导入，未见内联 style 对象或 styled-components 等方案。
- **颜色与边框等视觉值必须通过 `var(--vscode-*)` / `var(--oa-*)` 读取**：例如 `Controls.module.scss` 中按钮背景使用 `var(--vscode-button-background)`、`var(--vscode-input-background)`，hover 使用 `var(--vscode-list-hoverBackground)`，禁止硬编码色值。
- **主题 ID 必须来自 `themeIds` 常量**：`theme.ts` 用 `as const` 固化 `"default-dark" | "default-light"`，并通过 `isThemeId()` 做运行时校验，新增主题需同时修改该常量及 `_themes.scss` 中的 `:root[data-theme=...]` 块。
- **平台差异通过 `data-platform` 属性驱动**：`AppFrame.tsx` 在渲染时写入 `documentElement.dataset.platform`，`_themes.scss` 据此调整圆角。
- **全局样式入口固定为 `src/styles/globals.scss`**：它负责引入 `typography` 与 `themes`，并声明 `@font-face`、`:root` 变量、`*` box-sizing 重置、Tauri drag region 等。
- **Vite 构建产物 base 路径为 `/__byok-api__/`**：`vite.config.ts` 中 `base: "/__byok-api__/"`，静态资源与 API 请求共用此前缀。
- **Monaco Editor 集成**：`package.json` 声明 `monaco-editor`，并在 `src/monaco.d.ts` 提供类型声明，编辑器主题同样通过 `--vscode-*` token 对齐。
- **无 Tailwind / PostCSS 插件**：`package.json` 与 `vite.config.ts` 中均未出现 Tailwind、PostCSS、Autoprefixer 相关依赖或配置，样式处理完全由 Sass 完成。
