# 设置页设计 — Settings 与 Plugins

> 0.4.0 新增。位置有两处，共用同一个表单组件：**Settings 左侧导航 →「会话同步」**（`settings.section`，order 25，带同步图标），以及 **Plugins → Installed → Session Sync** 的 bundle 详情页配置区。Settings → Built-in plugins 仍是只读清单，不重复提供编辑入口。

## 为什么放在这里

DSH 的 `plugins.bundle.config` slot 是 bundle 自己的配置页入口：插件管理页按 bundle 包名分发，页面拿到 Host 侧的配置表单，写回当前 profile 的 `cordis.patch.yml`。`session-sync` 的 `Config` 中 23 个用户可编辑字段和 2 个内部 `autoConfig`/`manualSync` 控制字段标记为 `.volatile()`，因此页面不需要另造一套持久化格式，也不需要重启 Host：

1. Host 在 `apply` 里调用 `ctx.settings.configure({ auto: false }, ctx.fiber)`，声明本插件由自己的页面呈现。Client 同时注册 `settings.section`（左导航页）、`settings.section.icon`（图标）和 `plugins.bundle.config`（Plugins 页配置区）。
2. Client 页面通过 `ctx.configForms.get('session-sync')` 读取 `settings.describe` 的 namespace。
3. 保存时通过 `form.mutate([{ op: 'set', path: [field], value }], revision)` 写入 profile patch；Host 的 volatile 引用立即更新。
4. 下一次同步操作前，Host 用 `readConfig()` 展开最新值；fingerprint 变化时重建 `GitBackend` + `SyncEngine`，新旧引擎共享同一把仓库串行锁。

页面本身不解析 `cordis.patch.yml`，也不 import 任何 Harness Client 包；控件和样式按宿主主题 token 自绘（`--dsw-alias-*`）。

## 必填 / 可选

页面在每个字段标签旁显示“必填”或“可选”。当前必填项是 `branch`、`gitBin`、`ageBin`、`commitName`、`commitEmail`；其余字段有默认值，留空或保持默认即可。必填项留空时客户端会在保存前阻止提交并聚焦第一个错误字段。

## 设置项分类

### 1. 连接与仓库（Connection and repository）

| 字段 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `backend` | 枚举 `git` / `encrypted` | `git` | 传输后端；同一 `repoDir` 不建议混用两种后端 |
| `remote` | 文本 | 空 | 私有 git 远端；pull/push 前必须配置 |
| `branch` | 文本 | `main` | 远端分支名 |
| `sessionRoot` | 文本 | 空 = `$DSH_HOME/sessions` | 会话存储根；不能与 `repoDir` 互相包含 |
| `repoDir` | 文本 | 空 = `$DSH_HOME/dsh-session-sync/repo` | 插件专用 git 工作树 |
| `gitBin` | 文本 | `git` | git 可执行文件路径 |

### 2. 加密传输（Encrypted transport，高级）

| 字段 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `ageBin` | 文本 | `age` | age 可执行文件；缺失会显式降级明文 |
| `ageRecipient` | 文本 | 空 | age 收件人；空 = 无法加密 |
| `ageIdentity` | 文本 | 空 | 无口令私钥文件路径；空 = 无法解密 |

只在 `backend: encrypted` 下生效。密钥不进入仓库；明文镜像仍存在于本机 `<repoDir>/sessions/`。不要把 token 写进 remote URL，优先使用 SSH agent 或凭据管理器。

### 3. 自动同步（Automation）

| 字段 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `autoPullOnStart` | 开关 | `false` | 挂载后拉取一次；中途开启需下次启动生效 |
| `autoPushOnTurnEnd` | 开关 | `false` | `turn/end` 后先等宿主落盘，再镜像并推送；立即生效 |
| `pullIntervalMinutes` | 整数 0–10080 | `0` | 周期拉取；0 = 关闭；改间隔会重建定时器 |
| `durabilityTimeoutMs` | 整数 0–60000 | `2000` | 自动推送前等宿主 `sessions.flush` 的上限；0 = 不等待 |

### 4. 确认与投影（Confirmation and projection）

| 字段 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `confirmVia` | 枚举 `auto` / `userQuestions` / `approval` | `auto` | 写操作确认通道；`approval` 需要开放轮次 |
| `cwdMap` | `{from,to}[]` | `[]` | 跨平台 cwd 投影；最长前缀、路径段边界匹配 |
| `followSessionSymlinks` | 开关 | `false` | 仅跟随 realpath 仍在 `sessionRoot` 内的链接（Android/proot） |

### 5. 子进程与提交身份（Runtime and commit identity，高级）

| 字段 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `graceMs` | 整数 1000–2147483647 | `10000` | git 子进程终止宽限 |
| `commandTimeoutMs` | 整数 1000–3600000 | `120000` | 单条 git 命令超时 |
| `maxOutputBytes` | 整数 4096–16777216 | `262144` | git 单流输出上限 |
| `commitName` | 文本 | `dsh-session-sync` | 插件提交者名 |
| `commitEmail` | 文本 | `dsh-session-sync@localhost` | 插件提交者邮箱 |

### 不放进页面的字段

| 字段 | 原因 |
|---|---|
| `enabled` | 关闭会卸载整页自身；保留在 profile patch 中作为总开关 |
| `registerCommand` | 决定 `/sync` 是否注册，属于安装期开关 |
| `registerTools` | 决定 `sync_*` 工具是否注册，属于安装期开关 |

这三个字段仍然可以通过 profile patch 修改；页面不展示它们，避免“保存后命令消失”的困惑。

## 一键自动配置

页面顶部有一张“一键自动配置”卡片。点击后先弹确认对话框，列出将执行的步骤与风险；用户确认后才写入内部 `autoConfig` 请求字段，Host 开始执行：

1. 检查本机 `gh`；缺失时在 macOS 通过 Homebrew 安装（Windows 使用 winget；其他平台给出明确的安装指令）。
2. 运行 `gh auth status`；未登录时启动 `gh auth login --web`，客户端实时显示一次性代码与 GitHub 授权链接。
3. 登录完成后 Host 进入 `choosing-sync`，页面询问 **立即同步** 或 **稍后手动同步**：
   - 立即同步提供三个冲突策略：**云端覆盖本地**（冲突取云端）、**本地覆盖云端**（冲突取本地）、**自动取并集**（两边保留 fork）。
   - 稍后手动同步只完成仓库与 remote 配置，不执行拉取/推送。
4. 读取 GitHub 登录名；若 `remote` 为空，创建私有仓库 `<login>/dsh-chathistory`，再把 remote 写成 `https://github.com/<login>/dsh-chathistory.git`。
5. 已有 `remote` 时**不覆盖**，直接使用现有 remote。
6. 立即同步时用临时运行时执行 `pull({suppressForks:true})` → 按策略处理 fork → `push`；稍后同步则跳过这一步。成功/失败、阶段、代码和日志由 Host 内存状态经只读路由 `/api/dsh-session-sync/auto-status?id=…` 轮询返回。

对话框在第一次使用（未确认过）时说明可能安装软件、打开 GitHub 授权页、创建私有仓库、修改 profile 的 `remote`，并说明冲突策略对冲突文件的影响。授权期间必须由用户在 GitHub 页面输入一次性代码；Host 不能代替这一步。

`autoConfig` 只承载请求（`{action:'start',id,token}`），不在表单渲染；进度放在 Host 内存并通过只读 HTTP 路由轮询，避免写入 settings 文档时撞上 loader/HMR 事务锁。同步选择通过 token 校验的 `POST /api/dsh-session-sync/auto-config` 提交。成功完成后客户端把 `remote` 写回配置并清除请求；已有 remote 不会被覆盖。


## 手动同步

自动同步分组底部有“手动同步”行。点击后立即执行一次：差异比对（ahead/behind、dirty、diffStat）→ 拉取并按 append-only 语义合并 → 有 fork 冲突时打开图形化对话框 → 选择每个冲突文件的处理方式 → 推送。

冲突默认方案在设置页「冲突处理」分组中持久保存：**云端覆盖本地**、**本地覆盖云端**、**自动取并集**（默认）。修改后立即写入 profile（无需再点保存），之后每次手动同步发现冲突时，对话框会按该默认方案预选所有文件；用户仍可在本次对话框中逐文件调整，逐文件调整不会改写设置页的默认值。对话框顶部显示当前默认方案（只读）。

对话框按文件展示本地/远端两侧的大小、hash 和可读预览（二进制显示占位），每个文件三选一：

1. **两边都留**（默认）：保留本地文件与 `.remote-fork-*`，推送两边。
2. **只保留本地**：删除远端 fork，保留本地字节。
3. **采用远端**：用 fork 字节覆盖本地文件并删除 fork，再恢复 live store。

只有全部选择提交后，Host 才应用选择、提交镜像、恢复会话并推送。取消会停止后续推送，但已拉取的文件保留。状态与自动配置一样通过带 token 的只读 HTTP 路由轮询，不写 settings 文档；启动请求只写内部 `manualSync` 字段。

Windows：`gh` 安装走 winget，可执行文件解析覆盖 `%ProgramFiles%\GitHub CLI`、`%LOCALAPPDATA%\Programs\GitHub CLI`、WindowsApps、Chocolatey/Scoop 等常见位置；`gh auth login --web` 与后续 `gh auth setup-git` 使用保留的 PATH/PATHEXT。

### 保存栏

保存栏参考 dsh-liangTime：底部吸附、浮层背景、圆角描边与阴影，左侧两行状态（当前状态 + 保存语义提示），右侧“放弃更改 / 保存更改”。设置页窄容器下自动满宽。

## 交互

1. 页面打开时读取一次 `ConfigFormSnapshot`；`loading` 显示骨架，`unavailable` 显示明确的设置服务不可用提示，`ready` 渲染表单。
2. 编辑只改本地 draft，Save 时一次性提交所有 dirty 字段；Cancel/Discard 丢弃 draft。
3. 客户端先做基本校验（必填、整数范围、branch 字符集、cwdMap 绝对路径、sessionRoot/repoDir 嵌套），Host 再用完整 Config schema 校验；被拒绝或失败时保留草稿并显示状态，不静默丢弃编辑。
4. 外部 revision 在存在草稿时到达会进入冲突态：保留草稿、禁用编辑，并给出“重新加载 Host 值”；不会用 Host 值覆盖用户未保存的修改。
5. 只读时（`writable: false`）所有控件禁用，并显示上层覆盖提示。
6. 有上层覆盖的字段显示“恢复默认”，调用 `form.unset(field)` 清除 profile override，恢复组合层默认值。
7. 保存前提示两类运行期降级：encrypted 但 age 收件人/身份为空，以及 remote 为空却开启了自动推送/周期拉取。
8. 保存成功显示“已保存”；下一次操作重建引擎，页面无需刷新。

## 已知边界

1. **自动同步不逐次确认**：开启 `autoPushOnTurnEnd` / `pullIntervalMinutes` 后，配置即授权，不再询问。
2. **`autoPullOnStart` 是启动时开关**：页面中途打开不会立即拉取，下一次启动才触发。
3. **`approval` 通道在轮次之间存在限制**：`/sync` 命令在轮次之间运行，approval 没有开放轮次可挂靠；命令行同步建议 `userQuestions`，或使用轮次内的 `sync_*` 工具。
4. **路径/后端/远端变化采用惰性重建**：正在进行中的同步操作继续用旧引擎，下一次操作使用新配置；新旧引擎共享同一把串行锁，避免同一仓库并发 git 操作。
5. **页面不提供 `sync_status` 诊断**：状态、fork、ahead/behind 仍用 `/sync status` 或 `sync_status` 工具查看，避免把只读诊断和配置写入混在一页。
6. **一键配置依赖外部环境**：`gh` 安装需要 Homebrew/winget；GitHub 授权需要浏览器与网络；如果 `gh auth login --web` 在当前宿主无法完成，页面会保留错误与日志，可先在终端执行 `gh auth login` 再重试。
7. **已有 remote 不被覆盖**：自动配置只会在 `remote` 为空时创建新仓库；想换仓库请先清空 remote 或手动修改。
8. **立即同步的“覆盖”是冲突策略，不是清空整个会话库**：云端优先只替换冲突文件，本地独有会话保留；本地优先只丢弃远端冲突副本；自动取并集两边都保留。三种策略都不会因为选择本身删除无关会话。
