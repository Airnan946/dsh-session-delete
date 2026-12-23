# 会话删除（dsh-session-delete）

[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![DSH](https://img.shields.io/badge/DSH-0.2.3--alpha.2%20~%200.3.x-2b6cb0)](package.json)
[![Version](https://img.shields.io/badge/version-1.0.7-green)](package.json)

为 DeepSeek Harness（DSH）补齐会话删除能力：在侧边栏会话的「…」菜单底部增加「删除会话」，支持右键直接打开菜单与快捷键触发。确认后停止运行中的工作，并永久删除该会话的本地文件、工作区记录、归档与置顶状态以及投影缓存，删除后不可恢复。

A DeepSeek Harness (DSH) plugin that permanently deletes a session from the sidebar menu, the right-click menu, or a keyboard shortcut. Confirmed deletes stop any running work first, then remove the session's local files, workspace records, archive/pin state, and projection cache. Irreversible.

## 功能

- **菜单项**：位于会话「…」菜单底部，带红色危险色与垃圾桶图标，与原生菜单使用同一套度量和图标字形。
- **右键菜单**：在会话行任意位置点右键即可打开同一个菜单（原生只能点「…」触发）。
- **快捷键**：桌面端 `⇧⌘D`（Windows/Linux `Ctrl+Shift+D`），浏览器 `⌥⌘D`（`Ctrl+Alt+D`），作用于当前打开的会话。
- **二次确认**：删除前弹出确认框；会话正在回答、调用工具或有后台任务时提示先停止，不会强行删除。
- **范围完整**：未归档会话、已归档会话以及空闲状态下的当前会话都可以删除。
- **自动收尾**：删除当前会话成功后自动回到新会话界面。
- **原因明确**：无法删除时给出具体原因（运行中、不存在、并发删除、身份校验失败、文件被占用等）。
- **零配置**：安装即用，不注册设置项，不引入任何构建脚本或原生依赖。

## 安装

**环境要求**：DSH `>=0.2.3-alpha.2 <0.4.0`（见 `package.json` 的 `engines.dsh`）、Node.js `>=20`。插件是纯 ESM + Web bundle，无编译步骤、无原生依赖。

### 应用内安装（推荐，桌面端与 `dsh web` 通用）

1. 打开 **插件** 页面；
2. 点击 **添加插件**，来源填入 `github:Airnan946/dsh-session-delete`，或改为本地打包的 `.tgz` 文件；
3. 安装并启用。桌面端需要重启应用；网页端刷新窗口即可。

> 桌面端由应用管理自己的 profile（通常名为 `desktop`），请使用应用内安装，不要用命令行安装到 `web` profile 后期待它出现在桌面端。

### 命令行安装

```sh
# 从 GitHub 安装（需要本机可用 git 与 pnpm）
dsh plugin --profile web add github:Airnan946/dsh-session-delete
```

安装后重启 `dsh web`。使用自定义 profile 时把 `web` 换成实际 profile 名。

### 本地安装（开发）

```sh
dsh plugin --profile web add /path/to/dsh-session-delete
```

或 `npm run pack:tgz` 生成 `dist/airnan946-dsh-session-delete-<version>.tgz` 后在插件页选择该文件安装。

安装/更新后：只改了 `client.js` 时刷新窗口（`⌘R`，必要时 `⌘⇧R`）；改了 `index.js` 或包名时需要重启桌面端。

## 使用

1. 鼠标悬停会话行，点击行尾「…」按钮；或在会话行上直接点右键；
2. 在菜单底部选择 **删除会话**（红色，带垃圾桶图标）；
3. 在确认框中点击 **删除**。

每一行菜单都会显示快捷键提示；提示只说明绑定关系，真正按下快捷键时作用对象是**当前打开的会话**，而不是鼠标悬停的那一行。

| 环境 | 组合键 |
| --- | --- |
| 桌面端 macOS | `⇧⌘D` |
| 桌面端 Windows/Linux | `Ctrl+Shift+D` |
| 浏览器（macOS / Windows / Linux） | `⌥⌘D` / `Ctrl+Alt+D` |

没有打开会话、或当前是空白新会话时，会提示「当前没有可删除的会话」。如果组合键被其它插件占用，请在快捷键设置里调整。

## 删除范围

**会被移除：**

1. 会话的本地文件目录（`~/.dsh/sessions/<项目键>/<会话 id>/`，含日志与锁文件）；
2. 工作区中的会话成员关系（`workspaces.workspace.json`）；
3. 归档集合与置顶集合中的该会话；
4. 跨会话投影缓存中的该会话记录（`~/.dsh/storages/session_projcache/sessions/<id>.json`）。

**不会被移除：**

- 会话所属的工作区 / 项目目录本身；
- 该会话派生的子智能体会话（它们是独立会话，需要单独删除）；
- 与其它会话共享的任何文件。

**注意：**

- 删除**不可撤销**，插件不含回收站；需要保留时请使用归档。
- 删除运行中的会话时会先停止它并让它从列表消失。如果随后本地文件因权限或占用而删不掉，界面会提示失败并说明「会话已停止并从列表移除，重启应用后可重试删除」；此时文件仍在磁盘，重启应用后该会话通常会自动重新出现，可再次删除。
- 投影缓存清理是尽力而为：失败只记日志，不影响删除结果（缓存本身有生命周期校验，残留无害）。
- 1.0.1 之前删除的会话可能仍在 `~/.dsh/storages/session_projcache/sessions/` 留有缓存文件，确认会话已不存在后手动删除是安全的。

## 无法删除时

| 情况 | 表现 |
| --- | --- |
| 会话正在回答、调用工具或有后台任务 | 确认框内显示提示并禁用删除按钮；提交时服务端会再次校验，提示「该会话仍在运行，无法删除…」 |
| 会话已不存在 | 「未找到该会话，它可能已被删除。」 |
| 同一会话正在删除中（例如另一个窗口同时在删） | 「该会话正在删除中，请稍候。」 |
| 删除请求未通过身份校验（窗口凭证已失效） | 「删除请求未通过身份校验，请刷新窗口后重试。」 |
| 当前 Harness 版本不支持删除会话文件 | 「当前 Harness 版本不支持删除会话文件。」 |
| 请求超时或连不上 Harness 主机 | 分别提示删除超时、无法连接及原因 |
| 服务端返回异常响应 | 按 HTTP 状态提示，或提示「响应无法解析，请刷新窗口确认会话是否已删除。」 |
| 删除本地文件失败（权限、占用等） | 「删除失败：无法删除本地文件（原因）…」；运行中的会话此时已停止并从列表移除，重启后可重试 |
| 目标路径异常（内部安全兜底，正常不会出现） | 「删除失败：…」，不会删除任何内容 |

## 兼容性

- DSH `0.2.3-alpha.2` 及以上至 `0.4.0` 以下；已在 DSH `0.2.3-alpha.2` 与 `0.3.0-rc.4` 上验证。
- 仅依赖宿主公开服务：`webServer`、`connection`、`sessions`、`agents`、`sessionPersistence`、`workspaceRegistry`，以及尽力而为的 `storageDomain`。
- 宿主接口在预发布版本间可能变化；升级 DSH 后如遇异常，请先确认插件已更新到最新版本，再提交 issue。

## 常见问题

**菜单里没有「删除会话」？** 确认插件已安装且处于启用状态；刷新窗口（`⌘R`，必要时 `⌘⇧R`）；仍没有则重启桌面端。

**提示「删除请求未通过身份校验」？** 刷新窗口后重试；若仍出现，重启应用。该提示表示窗口的登录凭证已失效，而不是删除逻辑失败。

**快捷键没反应？** 先确认当前有打开的非空白会话；再确认没有其它插件占用同一组合键；浏览器环境请用 `⌥⌘D` / `Ctrl+Alt+D`。

**删除后侧边栏还残留？** 正常不会；若界面未刷新，切走再切回工作区即可。

**能恢复吗？** 不能。需要保留时请使用归档而不是删除。

**会删掉项目目录吗？** 不会，只删会话自己的文件目录。

## 更多文档

| 文档 | 内容 |
| --- | --- |
| [功能说明](docs/功能说明.md) | 功能清单、交互细节、数据影响、限制、FAQ、卸载 |
| [开发说明](docs/开发说明.md) | 架构、Host/Client 实现、存储清理、测试、构建发布、调试 |

## 开发与测试

```sh
npm test                  # 依次运行 Host 与 Client 两套测试（无需浏览器）
npm run test:host         # 删除流程、鉴权、路径校验、异常处理
npm run test:client       # 渲染、菜单度量、快捷键提示、确认流程
npm run pack:tgz          # 生成 dist/airnan946-dsh-session-delete-<version>.tgz
```

### 目录结构

```
dsh-session-delete/
├── package.json          bundle 清单（dsh.bundle.patch / dsh.client）与仓库元数据
├── cordis.patch.yml      插件装载行
├── index.js              Host 半：删除路由与删除实现
├── client.js             Web 半：菜单项、快捷键、右键代理、确认对话框
├── locale/{zh,en}.json   插件市场标题与描述
├── icon.svg              插件市场图标
├── docs/                 功能说明、开发说明
├── test/                 Host / Client 两套无浏览器测试
├── README.md
├── LICENSE               Apache License 2.0
├── NOTICE                版权与许可证声明
└── .gitignore / .gitattributes
```

打包产物的 `files` 白名单只包含运行期文件：`index.js`、`client.js`、`cordis.patch.yml`、`README.md`、`LICENSE`、`NOTICE`、`locale/*.json`、`icon.svg`。

## 许可证

[Apache License 2.0](LICENSE) © 2026 Airnan946。版权与许可声明另见 [NOTICE](NOTICE)。
