# 发布流程（@zenux/dsh-session-sync）

本仓库是 PerryLink 的 `dsh-session-sync` 上游项目的社区分支，发布名为 `@zenux/dsh-session-sync`。

## 发布前

1. `npm whoami` 必须是 `zenux`；登录过期先重新 `npm login --auth-type=web`。
2. 更新 `package.json#version` 与 `CHANGELOG.md` 的对应版本段落。
3. 运行 `pnpm run typecheck:ci && pnpm test && pnpm run lint && pnpm run verify:self-contained && pnpm run verify:artifacts && pnpm run check:readmes`。
4. `pnpm pack --dry-run` 核对文件清单与包名。

## npm

首次发布（包尚不存在）和后续版本都走公开作用域：

```sh
npm publish --access public
```

npm 账号 `zenux` 的 2FA 是 `auth-and-writes`，必须在真实终端中运行并完成浏览器/安全密钥批准；非交互管道只会得到 `EOTP`。

发布后核对：

```sh
npm view @zenux/dsh-session-sync version dist-tags --json
```

## GitHub

```sh
git push origin main
```

仓库为 `https://github.com/ZJ-Dragon/dsh-session-sync`。`.github/workflows/release.yml` 由 `v*` tag 触发，使用 npm Trusted Publishing（OIDC）并创建 GitHub Release；在 npm 包设置中配置好 trusted publisher（`ZJ-Dragon` / `dsh-session-sync` / `release.yml`）之前，不要推 tag。需要 Release 时可在配置完成后 `git tag vX.Y.Z && git push origin vX.Y.Z`。
