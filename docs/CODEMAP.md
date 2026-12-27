# Codemap — dsh-session-sync

> 快照：2026-12-26，`package.json` 版本 `0.5.0`。本文是代码地图，回答“入口在哪、数据怎么流、改哪里会踩到什么边界”，不替代 [README](../README.md)（外部契约）与 [ARCHITECTURE](../ARCHITECTURE.md)（设计裁决）。
>
> 快照形态：源码副本，已移除 `.git`、`node_modules`、`.pnpm-store`、`.corepack`。运行测试前需要 `pnpm install`（pnpm 11.7.0，Node `^22.19 || >=24.9`）。

## 一句话

纯主机端 DSH 插件：把 `$DSH_HOME/sessions` 当作**不透明字节**镜像进一个专用 git 工作树，推送到用户自己的 remote；pull 时逐文件做 append-only 三方合并，冲突**两边都留**（远端版本存为 fork 文件），绝不 force-push。

## 入口与挂载

1. [index.mjs](../index.mjs) 是唯一的 host 面：`name`、`inject`、`Config`、`resolveConfig`、`apply`、git/age runner、`/sync` 命令、三个模型工具、自动模式、fork 处理全部在这里接线；同时 re-export 引擎、后端与纯函数供测试复用。
2. `inject = ['sessions', 'commands', 'storageDomain', 'subprocess']` 是硬依赖，缺失即加载失败；`tools` 通过 `ctx.inject(['tools'], …)` 可选注册；`userQuestions` / `approval` 通过 `ctx.get` 可选查找，缺失时**失败关闭**。
3. `resolveConfig` 在加载期补齐 24 个默认值并做边界校验：非法 backend、非法 `confirmVia`、越界数值、空路径、`sessionRoot` 与 `repoDir` 互相嵌套都会**响亮抛错**，不会带病启动。
4. `apply` 的顺序是：解析配置 → 打开 storage domain（`ctx.effect`，同步注册、异步 open）→ 构造 `GitBackend` + `SyncEngine`（或 `EncryptedBackend`）→ 异步补 `deviceId` → 注册 `/sync` → 注册工具 → 挂自动模式。`enabled: false` 在第一步直接返回，什么都不注册。
5. 所有自动行为都是 `ctx.effect`（或在 effect 内注册的 `setInterval`），卸载/热重载时自动撤销；命令与工具随 fiber 卸载撤销。
6. [cordis.patch.yml](../cordis.patch.yml) 只 insert 一行 `session-sync`，storage 栈由 `dsh-base` 提供；裸 profile 必须先自行组合 storage，否则插件行会 pending 在 `storageDomain` 服务上。
7. [types.d.ts](../types.d.ts) 承担三件事：`Config` 类型、`SessionEventMap` 的 `sync/push` / `sync/pull` / `sync/conflict` 声明合并、以及 `MessageSourceMap` 里本插件自有 source kind `dsh-session-sync` 的声明合并。最后一项是运行期读回能否接受 fork 通知的类型门禁，删掉会让门禁“失明”。

## 模块地图

| 模块 | 职责 | 关键出口 |
|---|---|---|
| [index.mjs](../index.mjs) | host 面、配置、runner、命令/工具、自动模式、fork 升级 | `apply`、`resolveConfig`、`readConfig`、`probeIgnorableAppend`、`makeRunGit`、`makeRunAge` |
| [client.js](../client.js) | Web 设置页（`plugins.bundle.config`），自绘表单、校验、草稿/保存 | `SettingsPage` 注册、`ctx.configForms` |
| [lib/constants.mjs](../lib/constants.mjs) | 词汇、协议常量、默认值、边界、fork/宿主产物正则 | `BACKENDS`、`DEFAULTS`、`LIMITS`、`FORK_NAME_RE`、`HOST_ARTIFACT_NAME_RE` |
| [lib/errors.mjs](../lib/errors.mjs) | 结构化领域错误 | `SyncError`、`badConfig`、`gitFailed`、`pushRejected`、`ageFailed`、`pathUnsafe` |
| [lib/paths.mjs](../lib/paths.mjs) | 根解析、嵌套校验、相对路径校验、fork 命名、fork→session 映射 | `resolveSessionRoot`、`resolveRepoDir`、`assertNestingSafe`、`assertRelPath`、`sessionIdOfForkPath`、`forkFileName` |
| [lib/sanitize.mjs](../lib/sanitize.mjs) | 展示/日志脱敏（纯函数，绝不抛错、不碰 I/O） | `sanitizeRemote`、`redactText`、`displayPath` |
| [lib/merge.mjs](../lib/merge.mjs) | append-only 三分支分类（纯函数） | `classifyPath`、`planMerge` |
| [lib/git.mjs](../lib/git.mjs) | git 命令层：白名单、串行链、工作树/引用/blob 原语 | `GitBackend`、`ALLOWED_VERBS`、`assertSafe` |
| [lib/engine.mjs](../lib/engine.mjs) | 明文 git 编排：status / push / pull / 冲突解决 | `SyncEngine` |
| [lib/mirror.mjs](../lib/mirror.mjs) | 会话目录 → 工作树字节镜像、恢复、远端删除剪枝 | `mirrorSessionRoot`、`restoreSessionRoot`、`pruneRestoredSessions`、`ensureDeviceFile` |
| [lib/cwdmap.mjs](../lib/cwdmap.mjs) | 跨平台 cwd 投影：最长前缀、段边界、`projectKey` | `normalizeCwdMap`、`matchCwdMap`、`projectCwd`、`projectKey`、`projectedRelOf` |
| [lib/sessionlog.mjs](../lib/sessionlog.mjs) | 会话日志首帧 zstd/JSONL 读取与替换 | `readSessionHeader`、`encodeSessionHeader`、`rewriteSessionHeader` |
| [lib/projection.mjs](../lib/projection.mjs) | 本地投影表：canonical ↔ projected、首帧缓存、反向还原 | `planRestoreFile`、`canonicalizeProjectedFile`、`readProjectionState` |
| [lib/encrypted.mjs](../lib/encrypted.mjs) | age 加密的 git 传输后端，与 `SyncEngine` 同 surface | `EncryptedBackend`、`encryptTree`、`decryptTree`、`mergeTrees` |
| [lib/backend.mjs](../lib/backend.mjs) | 传输后端 seam 与加密模式选择（纯函数） | `selectEncryptionMode`、`BACKEND_MODES` |
| [lib/age.mjs](../lib/age.mjs) | age 探测、加密、解密（文件入参） | `detectAge`、`ageEncrypt`、`ageDecrypt` |
| [lib/durability.mjs](../lib/durability.mjs) | 自动推送前等宿主 `sessions.flush` 落盘（有界、永不抛） | `waitForSessionDurability` |
| [lib/status.mjs](../lib/status.mjs) | 只读状态收集（不 fetch、不写远端） | `collectStatus` |
| [lib/render.mjs](../lib/render.mjs) | 结果文本渲染（JSON 安全输入） | `renderStatus`、`renderDiff`、`renderPull`、`renderPush` |
| [lib/gate.mjs](../lib/gate.mjs) | 确认门 + 会话事件自适应门 + 开放轮次判定 | `confirmSync`、`makeEventGate`、`maybeAppendSessionEvent`、`openTurnFromProjection` |
| [lib/domain.mjs](../lib/domain.mjs) | `session_sync` storage domain（唯一允许 import DSH/zod 的 lib 模块） | `sessionSyncDomainSpec`、`syncStateSchema` |
| [lib/autoconfig.mjs](../lib/autoconfig.mjs) | 一键 GitHub 配置工作流：检查/安装 gh（Homebrew/winget）、网页授权、仓库规划、首推（纯编排，命令/引擎注入） | `runAutoConfigure`、`parseAutoConfig` |
| [lib/manual-sync.mjs](../lib/manual-sync.mjs) | 手动同步编排：差异比对、pull、冲突选择、resolve、push；状态经 token 路由 | `runManualSync` |

`lib/` 的边界纪律：除 `domain.mjs` 外不 import 任何 `@deepseek-ai/*` 或 `zod`，DSH 服务只在 `index.mjs` 注入；这是“零 DSH 依赖”可测试性的根。

## 三条主流程

### push

1. `engine.push()` 进入 `git.schedule()`，同一 `repoDir` 的所有操作串行，镜像/推/拉不穿插。
2. `#requireRemote()` 检查 `remote` 非空（status/diff 不拦）；`fs.mkdir(repoDir)` 保证 cwd 存在，因为 cwd 缺失时子进程可能静默失败。
3. `git.bootstrap()`：`ensureRepo()`（仅当 `repoDir` 自己是工作树根时复用，否则 `init -b <branch>`；强制 `core.autocrlf=false` 与插件提交身份）→ 增/改 `origin` → 无 HEAD 时先落一个 `--allow-empty` 初始提交。
4. `#mirrorAndCommit('…push snapshot')`：先写 `device.txt`，再把 sessionRoot 的常规文件按字节镜像到 `<repoDir>/sessions/`；只有设备文件、新镜像或删除发生变化才 `add -A` + `commit`。
5. `git.push()` 显式 refspec `HEAD:refs/heads/<branch>`；非零退出统一包装成 `PUSH_REJECTED`。
6. 被拒（远端领先）时先 `#pullInternal()` 调和（keep-both），成功后再 push **一次**；绝不 force、不重试第二次。
7. 成功后写 `lastPushAt` / `lastPushHead` / 清 `lastError`，返回镜像计数、删除数、脱敏 remote 与符号链接诊断。

### pull

1. 同样串行 + `requireRemote` + `bootstrap`，然后先做一次 `#mirrorAndCommit('…local checkpoint before pull')`，确保合并基点是“本地已提交”的状态。
2. `#pullInternal()`：`fetch origin <branch>:refs/remotes/origin/<branch>`；远端无该分支、head 相同、`behind === 0` 都直接返回 no-op（仍更新 `lastPullAt`）。
3. `refreshIndex()`：`git update-index -q --refresh` 清掉宿主原子写暂存文件造成的 stat-dirty，避免 `merge` 走 autostash 后失败。
4. `beginMerge(remoteHead)`：`merge --no-commit --allow-unrelated-histories`。退出 0 且 stderr 表示 `already up to date` 视为无内容；退出 0 但确有变更则已暂存、待提交。非零但无 MERGE_HEAD 视为“合并根本没开始”，响亮失败（旧代码曾把它当成功）。
5. 有冲突时 `#resolveConflicts()`：逐路径读 stage 1/2/3 的 blob → `planMerge` 分类 → 采纳 theirs 或写 fork 文件；删除/修改冲突同样走 keep-both，缺 stage 按“该侧删除了文件”解释。
6. 无冲突则 `addAll()`；随后 `commitMerge()` 落真正的双亲合并提交。
7. `pruneRestoredSessions()`：远端删除、且本地副本仍是本插件恢复时的 sha256，才删除；用户改过的副本保留。
8. `restoreSessionRoot()`：把合并后的镜像写回 live store，只写新/变更文件，不删除本地文件；跨平台 cwd 走投影路径与首帧改写。
9. 有 fork 时回调 `onForks` → `handleForks`：尝试在会话层面 fork live 会话并注入持久通知；成功拉取清 `lastError`。

### status / diff / log

1. `engine.status()` 先 `ensureRepo` + **镜像一次（不提交）**，让未同步的会话变更以 `dirty` 形式出现；这只是本地写工作树，不触网、不确认。
2. `collectStatus()` 并发读取 `headSha`、`remoteHeadSha`、`dirtyLines`、`mergeInProgress`、`recentCommits(5)`；本地与远端头不同时再算 ahead/behind/diffStat；`lsFiles()` 过滤出 fork 文件。
3. `/sync diff` 复用同一 status 快照：未提交变更 + `HEAD..remote` 统计，只读。
4. `/sync log` 直接展示 `lastCommits`；空仓库显示 `(no commits yet)`。

## 镜像与恢复：字节边界

1. 会话文件是**不透明字节**：插件不解析 JSONL/zstd；镜像文件内容原样复制，`writeIfDifferent` 内容相同则跳过写。
2. 符号链接默认**绝不跟随**：源侧链接进 `skipped` 并报告，目标侧写/删一律拒绝链接。`followSessionSymlinks: true` 时只跟随 `realpath` 仍在 `sessionRoot` 内的链接，越界仍跳过；目录环用 realpath 去重，深度上限 64。
3. 宿主私有产物（`session.lock`、`session.migration.*.tmp`、`.l2s.*`）既不复制进镜像，也绝不在镜像里删除——它们是运行时状态，不是可同步内容。
4. 删除保护：只有本设备**上一次镜像快照**（`.git/dsh-session-sync-mirror.json`）里记录过的文件才可能被删除；从远端拉来、来源不明的文件一律保留（`remotePreserved`）。fork 文件与宿主产物永不删除。
5. 恢复只写常规文件，不删除本地文件；fork 文件与宿主产物跳过；写前做父目录 realpath containment，拒绝经符号链接写出 `sessionRoot`。
6. 恢复状态（`.git/dsh-session-sync-restored.json`）记录“本插件创建/跟踪过的副本 + sha256”，用于远端删除后的安全剪枝；用户改过的副本不删。
7. `device.txt` 是仓库根下的设备 UUID，进提交，供跨设备 fork 归属；设备 id 同时存 storage domain。

### 本地状态文件（都不进提交）

| 文件 | 作用 |
|---|---|
| `<repoDir>/.git/dsh-session-sync-mirror.json` | 上次镜像的源路径集合；删除决策的 provenance |
| `<repoDir>/.git/dsh-session-sync-restored.json` | 恢复过的本机副本 + sha256；远端删除剪枝 |
| `<repoDir>/.git/dsh-session-sync-projection.json` | cwd 投影表：canonical/projected、原 cwd、首帧缓存 |
| `<repoDir>/device.txt` | 设备 UUID（**进提交**） |
| `<repoDir>/sessions/` | 明文镜像（git 后端进提交；encrypted 后端被 `.gitignore` 忽略） |
| `<repoDir>/encrypted/` | age 密文树（仅 encrypted 后端，进提交） |

### host 布局与 `projectKey`

1. 宿主真实布局是 `$DSH_HOME/sessions/<projectKey(cwd)>/<sessionId>/<file>`；`projectKey` 必须逐字复刻宿主的公式：分隔符（含 `:`）折叠为 `-`，不安全字符转 `~XXXX`，截断到 251 字符后包成 `--…--`。
2. `sessionIdOfForkPath` 以 fork 文件名本身为主锚点：fork 文件永远与被 fork 文件同目录，所以会话 id 恒为**父目录段**；这使新布局与旧扁平布局都能解，深度不再是判据。
3. 布局不符的 fork 路径不会被丢弃，只记 warning 并保留文件。

## 冲突裁决

`classifyPath(base, ours, theirs)` 按 Buffer 比较（二进制日志与文本同一规则）：

| 判定 | 条件 | 处理 |
|---|---|---|
| `identical` | `ours == theirs`，或两侧都没内容 | 保留 ours，不 fork |
| `ours-only` | `theirs == base` | 保留 ours |
| `theirs-only` | `ours == base` | 采纳 theirs（远端纯追加，不是覆盖） |
| `append-both` | base 同时是 ours 与 theirs 的字节前缀 | 保留 ours + 远端存为 fork |
| `diverged` | 其余（重写/打包/单侧删除等） | 保留 ours + 远端存为 fork，并响亮计数 |

1. `planMerge` 把逐路径裁决汇总成 `resolutions` 与计数；git 后端按 `checkout --ours/--theirs -- <path>` 落盘，encrypted 后端按同样语义在内存树上合并。
2. fork 文件名固定为 `<basename>.remote-fork-<UTC yyyyMMddHHmmss>-<deviceShort>`（`FORK_NAME_RE`），时间戳必须 14 位数字；两侧都缺失/命名不合规会退回纪元戳或 `unknown`，不会静默覆盖。
3. `handleForks` 按会话归并 fork 路径：目标会话不在 live store 或轮次状态不可用（`openTurnFromProjection` 返回 `undefined`）时跳过会话级 fork，文件级两边保留恒成立；只有明确“无开放轮次”才调用 `forkLiveSession`（0.4 走 `readonlyView().fork` + `prepare/flush/enter/announce`，旧宿主走 `ctx.sessions.fork`）并 `injectForkNotice`；两个后端都会 `await onForks`，pull 返回前完成会话级 fork。
4. 会话级 fork 通知是持久的 `user/message`，source 为插件自有 `dsh-session-sync`（`form: 'notice'`），追加失败只吞掉警告，绝不把成功 pull 变成失败。
5. 任何路径的字节都不会被静默丢弃；这是整个项目的最高不变量。

## cwd 投影与符号链接

### cwdMap（跨 OS 会话可见性）

1. `header.cwd` 在另一平台不是本机绝对路径时，`dsh-workspace` 的 `realpath` 索引与 `session-persistence-jsonl` 的 header 解析都会拒绝它；插件必须在恢复时把**本地副本**改成合法路径，远端镜像保持源设备字节。
2. 匹配规则：`normalizeCwdMap` 按最长前缀排序；前缀必须结束在路径段边界（`C:\Users\me2` 不匹配 `C:\Users\me`）；Windows 前缀大小写不敏感；非法/重复/非绝对项加载期失败。
3. 命中 → `projectCwd` 返回本机路径，`projectedRelOf` 把目录段换成 `projectKey(投影 cwd)` 后落到 `<sessionRoot>/<projectKey>/<sessionId>/<file>`，并只改写首帧 cwd。
4. 未命中的跨平台 cwd → `<sessionRoot>/--unmapped--` 只读占位：文件权限尽力写成 `0o444`，投影表 `readOnly: true`，永不作为推送源；`sync_status` 计数 `cwdUnmapped`。
5. `canonicalizeProjectedFile` 在推送时把本地投影副本还原成镜像字节：优先用镜像现有首帧（对端可能迁移更新过），否则用缓存首帧，否则重新编码 `originalCwd`；随后拼接本地追加尾部。
6. `planRestoreFile` 只处理 `session.v<N>.jsonl[.zstd]` 且布局深度 ≥3 的文件；header id 与目录段不符时保持原样并计 `cwdProjectionSkipped`，绝不猜测。
7. `sessionlog.mjs` 只结构性扫描首个 zstd 帧（magic/descriptor/blocks/checksum），解压后必须是单行 `type: 'session'` 的 JSON；不可解析一律返回 `undefined`，文件保持原字节。

### 符号链接（Android/proot）

1. 默认严格“不跟随”：源侧所有链接进 `skippedLinks`，push/status 报告数量与前 20 条样本。
2. 显式开启后只跟随 `realpath` 在 `sessionRoot` 内的链接；越界链接仍跳过并计数；目录链接按 realpath 去环。
3. 写入侧永远拒绝目标为链接或父目录 realpath 越界；这是与读取侧独立的安全边界。

## 加密后端（`backend: encrypted`）

1. 明文镜像仍在 `<repoDir>/sessions/`，但由仓库根 `.gitignore` 忽略、绝不提交；git 只跟踪 `<repoDir>/encrypted/**/*.age`（每会话文件一个 age 密文）。
2. `EncryptedBackend` 与 `SyncEngine` 同 surface（`status` / `push` / `pull` / `deviceId`）；`probeMode()` 惰性探测并缓存：`detectAge` + `selectEncryptionMode`。
3. 降级规则：age 缺失、`ageRecipient` 为空、`ageIdentity` 为空 → 内部复用明文 `SyncEngine`，但**显式 warning** 进入 status/log/结果；绝不假装已加密。
4. 操作期（确认 encrypted 模式后）age 加解密失败 → `AGE_FAILED`，fail closed，绝不回退明文传输。
5. push：镜像 → 加密树 → commit → push；被拒时 `#pullInternal` 后重试一次。pull：本地检查点 → fetch → 解密远端树与基点树 → `mergeTrees` 在明文上合并 → 重新加密 → commit；pull **不自动 push**。
6. 自带 `refs/dsh-sync/base` 记录最近一次已调和的远端头，作为下一次三方合并基点；首次同步无基点时用空树，全部按 theirs-only 采纳。
7. `mergeTrees` 对“远端删除”显式 `merged.delete(rel)`，绝不让 `undefined` 进入写树路径；fork 路径加 `sessions/` 前缀，与 git 后端 `ls-files` 约定一致。
8. age 只能在文件入参下工作（`-r/-o/-i`），stdin 已 ignore，带口令 identity 会失败关闭；age runner 缺 cwd 时回退 `process.cwd()`（#34 修复点）。

## 配置、命令、工具、自动模式

1. 配置共 24 键：`enabled`、`backend`、`sessionRoot`、`repoDir`、`remote`、`branch`、`gitBin`、`ageBin`、`ageRecipient`、`ageIdentity`、`autoPullOnStart`、`autoPushOnTurnEnd`、`durabilityTimeoutMs`、`pullIntervalMinutes`、`confirmVia`、`cwdMap`、`followSessionSymlinks`、`graceMs`、`commandTimeoutMs`、`maxOutputBytes`、`commitName`、`commitEmail`、`registerCommand`、`registerTools`。
2. 默认路径：`sessionRoot = $DSH_HOME/sessions`、`repoDir = $DSH_HOME/dsh-session-sync/repo`；两者都空且无 `$DSH_HOME` 时加载失败。
3. `/sync` 动作：`status`（默认）、`pull`、`push`、`diff`、`log`、`help`；未知动作回落 help。`pull` / `push` 过确认门，其余只读。
4. 工具：`sync_status`（只读，工具结果必须是 lossless JSON，逐键删 `undefined`）、`sync_pull`、`sync_push`（都尊重 `exec.signal`，并追加 `sync/*` 会话事件）。
5. 确认门：`confirmVia: auto` 优先 `userQuestions`、其次 `approval`；显式值强制单通道；无回答者 → `allowed: false`（失败关闭）。`approval` 要求开放轮次，`/sync` 在轮次之间运行，因此会给出“无开放轮次/投影未组合”的可操作错误。
6. 会话事件自适应门：只有宿主 `KNOWN_SESSION_EVENT_TYPES` 已收录该类型才真正写入；`probeIgnorableAppend()` 在 0.3 上关闭（默认 `SessionStore` 导出被移除，store 拆到 `dsh-session-store`），未知类型跳过，保证会话下次仍可加载。append 失败只 warn。
7. 自动模式：`autoPullOnStart` 挂载后 pull 一次；`autoPushOnTurnEnd` 监听 `session/event` 的 `turn/end`，先等 `waitForSessionDurability`（微任务让位后调用 `sessions.flush`，超时只记录）再 push；`pullIntervalMinutes > 0` 用 `setInterval` 周期 pull。全部配置即授权，不重复确认。

## 安全不变量与错误码

1. git 动词白名单（`init/config/remote/add/commit/push/fetch/merge/merge-base/rev-parse/log/diff/cat-file/show/checkout/ls-files/ls-tree/update-ref/update-index/status`），并额外拒绝：`push` 的 `-f/--force/--force-with-lease/--mirror/+refspec`、无 `--ours/--theirs` 的 `checkout`、无 `--no-commit/--abort` 的 `merge`、非 `-q --refresh` 的 `update-index`、`commit --amend`。
2. 子进程统一 `GIT_TERMINAL_PROMPT=0`、`GIT_OPTIONAL_LOCKS=0`，有 deadline、abort signal、`graceMs` 与单流输出上限；绝不因 git 等待输入而挂死。
3. 路径拼接前做 containment；`assertRelPath` 拒绝绝对路径、空段、`.`/`..`、反斜杠与 NUL；`repoDir` 与 `sessionRoot` 禁止互相包含。
4. 脱敏先行：remote 的 URL userinfo/查询凭据、常见 token 形态、`key=value` 秘密在进入日志/模型/错误前打码；`displayPath` 对根外路径只给 `<outside>`。
5. 错误码：`BAD_CONFIG`、`BACKEND_UNSUPPORTED`、`REGISTRY_UNAVAILABLE`、`GIT_FAILED`、`PUSH_REJECTED`、`SYNC_DENIED`、`PATH_UNSAFE`、`AGE_FAILED`；失败结果统一 `{ ok: false, error, warnings? }`，不抛给命令/工具层。
6. 没有 build 步骤：`index.mjs` + `lib/` 就是发布产物；没有 bundler，`pnpm pack` 直接打包。
7. 0.4.0 的设置页是**纯 Client 源码** `client.js`（无打包），按 `dsh.client` 清单由 Client Module Loader 直接加载；它只 `require('react')`，不 import 任何 Harness Client 包。

## 设置页数据流（0.4.0）

> 字段分类、每组可变更项和交互边界见 [SETTINGS.md](SETTINGS.md)。

1. `Config` 的 23 个用户可编辑字段与内部 `autoConfig`/`manualSync` 控制字段标成 `.volatile()`；`enabled`、`registerCommand`、`registerTools` 保持普通字段，因此不出现在设置表单里。Host 在 `apply` 中用可选 `ctx.inject(['settings'])` 调用 `settings.configure({ auto: false }, ctx.fiber)`，声明由本插件自己的页面呈现。
2. 浏览器注册三处：`settings.section`（id `session-sync`，order 25，左导航页）、`settings.section.icon`（同 id，导航图标）与 `plugins.bundle.config`（key `dsh-session-sync`，Plugins 页配置区）；三处共用 `SettingsPage`，`ctx.configForms.get('session-sync')` 从共享 settings mirror 取得 `ConfigFormSnapshot`（`value`、`user`、`revision`、`writable`）。
3. 页面把编辑暂存在 draft；Save 时把 dirty 字段合成一次 `mutate(ops, revision)`，由 dsh-settings 校验完整 Config 后写入当前 profile 的 `cordis.patch.yml`。
4. Host 每次同步操作前 `readConfig(config)` 展开 live 引用；指纹变化时 `currentRuntime()` 重建 `GitBackend` + `SyncEngine`，新旧引擎通过共享 `sharedChain` 串行化，避免同一 repo 并发 git。
5. 自动同步中的 `autoPushOnTurnEnd`、`pullIntervalMinutes`、`durabilityTimeoutMs` 在事件/定时器回调中重新读取；`autoPullOnStart` 只在挂载时触发，页面中途开启需下次启动。所有写入都走 profile patch，不经过插件手写文件。
6. 一键配置：客户端写 `autoConfig={action:'start',id,token}`；Host 的 `runAutoConfigure` 通过 `gh`/`brew`/`winget` 执行安装、授权，登录后进入 `choosing-sync` 等待页面选择（立即同步/稍后；立即再选 remote/local/union 冲突策略），再建私有仓库、配置 remote，并用临时运行时执行 `pull({suppressForks:true})`→策略 `resolveForks`→`push` 或跳过同步。选择经 token 校验的 `POST /api/dsh-session-sync/auto-config` 提交；进度经只读 `/api/dsh-session-sync/auto-status` 轮询；完成后页面把 remote 写回配置。已有 `remote` 不覆盖。
7. 手动同步：客户端写 `manualSync={action:'start',id,token}`；Host 的 `runManualSync` 先 `status` 差异比对，再 `pull({suppressForks:true})`；有 fork 时把两侧大小/预览发到 `/api/dsh-session-sync/manual-sync`，页面按文件选择 `both|local|remote` 后 POST resolve，Host `resolveForks`、提交、恢复、`push`。`conflictStrategy` 是设置页持久字段，Host 在手动状态里附带它，页面据此预选冲突文件；token 校验在 GET/POST 路由上；进度不写 settings。
8. 忽略归档：客户端切换 `ignoreArchived` 时立即 `form.mutate`；Host 从 `ctx.get('workspaceRegistry').archivedSessionIds` 构造路径匹配器，`mirrorSessionRoot` 跳过归档源但保留已有镜像，`restoreSessionRoot`/`pruneRestoredSessions` 跳过归档目标；字段变化去抖 150ms 后执行一次 `pull({suppressForks:true})` + `push()`（无 remote 时只执行 `status()` 刷新镜像）。

## 测试与门禁

1. `test/` 共 22 个 `node --test` 文件、约 154 个用例；engine/git/repo-isolation 使用真实 git 与临时目录（无 git 时 skip），其余用脚本化 runner。
2. 重点覆盖：`merge`（append-only 全分支、二进制、删除）、`mirror`（符号链接、删除 provenance、宿主产物、fork 保留）、`cwdmap`（projectKey 黄金值、真实宿主 backend 的 stat/list 校验）、`encrypted`（加解密 roundtrip、真实 git 端到端、降级）、`durability`（微任务顺序、超时、reject 不泄漏）、`source-readback`（真实宿主 admission 函数读回 fork 通知的 source kind）、`repo-isolation`（外层工作树不被劫持）。
3. 脚本门：`verify-self-contained`（拒绝 file/link/workspace/git/http 依赖 spec）、`verify-artifacts`（发布文件齐全、逐文件 `node --check`、纯 Node import `index.mjs` 并核对 `name`/`apply`）、`verify-readmes`（五语 README 标题/互链/安装命令/token 一致性）、`check-lockfile-drift`（`pnpm install --frozen-lockfile --lockfile-only` 只读探针）。
4. CI：3 OS × Node 22/24，依次 `pnpm install --frozen-lockfile` → `typecheck:ci` → `test` → `lint` → `verify:self-contained` → `verify:artifacts` → `check:readmes` → `pnpm pack`；release 工作流重跑门禁后发布 npm（provenance，无 `NPM_TOKEN` 时跳过）并创建 GitHub Release。
5. 本地开发门：`pnpm run typecheck` 走 `tsconfig.check.json` 的 `paths` 跟随周围 DSH checkout 的类型；`typecheck:ci` 用空 `paths` 从自身 `node_modules`（钉住 0.2.2-rc.4）解析，模拟消费者视角。

## 快照观察与维护提示

以下不是代码缺陷，是这次复制得到的快照状态，供后续接手时先核对：

1. 版本信息不一致：本地已把 `package.json` 提到 `0.4.0`（设置页），README 仍写 `当前版本 0.3.6`，CHANGELOG 顶部是 `[Unreleased]` + 错排的 `0.3.6`，没有上游 `0.3.7` / 本地 `0.4.0` 的完整记录。发布前需要一次版本与文档整理。
2. `AGENTS.md` 仍写版本 `0.2.16` 并提到 `README-zh.md`，但仓库里没有该文件；实际五语是 `README.md`（中文）+ `README.en/es/pt/hi.md`，`verify-readmes` 也按这个集合检查。AGENTS 的 layout/version 段已落后。
3. `package.json` 的 `dshWorkshop.compatibility.dshVersions` 最后一项是 `0.2.1-alpha.1`，而 CHANGELOG 0.3.5 声称已声明 `0.2.3-alpha.1`；README 头部核验戳与兼容性表也有 0.2.3-alpha.1 / 0.2.2-rc.4 的混用。以 `engines.dsh` 与 peer 范围为准，展示元数据需要一次整理。
4. 这次复制排除了 `node_modules`、`.pnpm-store`、`.corepack` 与 `.git`，因此目录是“干净源码树”而不是可立即跑测试的安装态；`pnpm install` 后 `pnpm test` 才能执行 git 相关用例。
5. 当前目录没有 `.git`，也没有初始化新仓库；`.gitignore`、`.gitattributes`、`.github/` 这些项目文件保留。若要把这份副本作为新仓库起点，只需 `git init` 并决定是否保留上游 remote/history（本快照已无历史）。
6. 本文与 `docs/assets/` 同在 `docs/`；`package.json#files` 没有包含 `docs/CODEMAP.md`，如果希望它随 npm 包发布，需要显式加入白名单；作为仓库内文档则无需改。
