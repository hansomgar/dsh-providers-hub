# 迁移到另一台机器（本 fork 的安装与数据迁移）

> 面向「**把这台机器的插件效果复制到另一台机器**」这一个具体场景。
> 通用安装说明见 [README 的「安装」章节](../README.md)（含 pnpm 10 / 11 的
> `allowBuilds` 键差异，那是本仓已知的坑，别在本文重复）。

---

## 0. 一句话结论

**装 `main` 分支的代码 + 决定要不要拷两个数据文件。**

| 你想要的 | 做法 |
|---|---|
| 只要**功能相同** | 装 `main` 分支（账号重新登录）|
| 功能 + **账号也要一样** | 装 `main` 分支 **+ 拷 2 个文件**（⚠️ 含明文凭据）|

---

## 1. 装哪个仓库、哪个分支

| 项 | 值 |
|---|---|
| 仓库 | **你自己的 fork**：`https://github.com/hansomgar/dsh-providers-hub.git` |
| 分支 | **`main`** |
| 当前 commit | `2d57fdcd` |

⚠️ **不要装上游 `iJetLi/dsh-providers-hub`** —— 它没有 qwenwork 私有渠道、
没有六档/阈值那批改造。装上游会导致：账号池里的 `qwenworkintl` 账号读不出来。

⚠️ **`main` 与 `feat/qwenwork-intl-provider` 现在是同一个 commit**（`2d57fdcd`），
装哪个都一样。以后 `main` 是主线，私有分支只用来做隔离开发。

---

## 2. 前置条件（三条，缺一装不上）

| # | 条件 | 怎么查 |
|---|---|---|
| 1 | **Node ≥ 22.19**（或 ≥ 24） | `node -v` |
| 2 | DSH 已装好且有 profile | `dsh plugin --profile <name> list` |
| 3 | **profile 的 `pnpm-workspace.yaml` 放行构建** | 见下 |

### 第 3 条为什么必须做

本包 `lib/` 被 gitignore，靠 `prepare` 脚本在安装时现场构建：

```
prepare = tsc -p tsconfig.json && node scripts/copy-assets.mjs
        && node plugin-src/client/build.mjs && node scripts/sync-bootstrap-lib.mjs
```

而 pnpm 10 起**默认拦截依赖的构建脚本** ⇒ 不放行就构建不出来 ⇒ 装上也不工作。

**放行写法有两代差异**（见 README 的「方式一」，那里有完整矩阵）。最省事的一招：

```yaml
# ~/.dsh/profiles/<name>/pnpm-workspace.yaml
dangerouslyAllowAllBuilds: true
```

⚠️ 它的代价是放行该 profile 里**所有**依赖的构建脚本（不止本插件）。
若你不接受，就按 README 里 pnpm 10 / 11 各自的精确键写法来。

---

## 3. 安装步骤

### 3.1 装插件

```sh
dsh plugin --profile <name> add "https://github.com/hansomgar/dsh-providers-hub.git#main"
```

**第一次必然失败**（pnpm 要你先放行构建）—— 按第 2 步的说明配好
`allowBuilds` / `dangerouslyAllowAllBuilds`，然后**重跑同一条命令**。

### 3.2 确认装对了

```sh
# ① profile 里有依赖
node -e "const j=require('C:/Users/<你>/.dsh/profiles/<name>/package.json');console.log(j.dependencies['dsh-providers-hub'])"

# ② profile 的 bundles 里有它（漏了 = 插件不激活）
node -e "const j=require('C:/Users/<你>/.dsh/profiles/<name>/package.json');console.log(j.dsh?.profile?.bundles)"
```

⚠️ **两处都要有**：`dependencies` 里 `"dsh-providers-hub": "..."`，
`dsh.profile.bundles` 里 `"dsh-providers-hub"`。漏一处是**静默跳过**（启动日志会有告警）。

### 3.3 重启 DSH

```sh
# 或让 AI 调 continuum_restart
```

装完必须重启，宿主才会加载新插件。

---

## 4. 数据迁移（可选）

### 4.1 要拷什么

| 文件 | 内容 | 不拷的后果 |
|---|---|---|
| `~/.dsh/jet-hub/state.json` | **109 个**账号条目、积分阈值/窗口、永久锁、子代理分配、模型黑名单… | 全部重新配 |
| `~/.dsh/.credentials.yaml` | **所有账号的凭据（明文）** | 全部重新登录 |

### 4.2 ⚠️ 安全警告

`.credentials.yaml` 是**明文存储**（2026-11-29 实测）：

```yaml
refs:
  DEEPSEEK_API_KEY: sk-171d1e4a…                    # ← 直接可读
  WORKBUDDY_ACCOUNT_6531AA1D: '{"access_token":"eyJ…  # ← JSON 字符串，可 parse
```

⇒ 跨机器拷贝等于**把这些账号的令牌全部转移**。请自行判断：

| 方案 | 安全性 | 省事程度 |
|---|---|---|
| 只装代码，重新登录 | ✅ 安全 | ❌ 109 个账号要手工登 |
| 拷 `state.json`（仅配置/账号元数据）| ⚠️ 中（无凭据）| ✅ 账号列表在，但要逐个重登 |
| 拷两个文件 | ❌ 凭据明文传输 | ✅ 完全一致 |

### 4.3 只拷 state.json 的注意点

`state.json` 的账号条目**实测只有这些键**（无凭据）：

```
id, provider, nickname, enabled, credentialRef, refreshable, createdAt, modelRateLimits
```

⚠️ 只有 `credentialRef`（如 `RACCOON_ACCOUNT_9FEF60B7`），**不含量**。所以：

- 拷了 `state.json` ⇒ 账号**列表/顺序/配置**都在，但**每个都是「未登录」**
- 需要逐个重新登录（Jet Hub 面板上有登录入口）

---

## 5. 装完后的自检清单

| # | 检查 | 期望 |
|---|---|---|
| 1 | DSH 启动日志有 `dsh-providers-hub` 加载成功 | ✅ 无 `declares no dsh.bundle`、无 `did not activate` |
| 2 | 打开 Jet Hub 面板，能看到 provider 列表 | ✅ |
| 3 | 账号数与你预期的相符 | 拷了 state 就是 **109**，没拷是 0 |
| 4 | **qwenworkintl 渠道在列表里** | ✅（这是「装对了 fork」的判据；装上游会没有）|
| 5 | 随便一个账号点「重测」 | 有响应（失败也应给可读原因，不是「没有探测适配器」）|

---

## 6. 常见失败与判据

| 现象 | 原因 | 修法 |
|---|---|---|
| `ERR_PNPM_GIT_DEP_PREPARE_NOT_ALLOWED` | 没放行构建 | 配 `allowBuilds` / `dangerouslyAllowAllBuilds` |
| `ERR_PNPM_INVALID_VERSION_UNION` | pnpm 10 下用了 `包名@git+URL` 形式的键 | 改用纯包名键或 `dangerouslyAllowAllBuilds` |
| 装上了但**面板没有 Jet Hub** | `dsh.profile.bundles` 漏登记 | 补上后重启 |
| 启动日志 `N entry did not activate` | 包名四处不一致（`package.json.name` / `cordis.patch.yml` / build id / `PLUGIN_ID`）| 这是本仓已知坑，装 fork 时不会遇到（fork 没改包名）|| **qwenworkintl 渠道不见了** | 装成了上游版本 | 改装 fork 的 `main` |
| 账号都在但全是「未登录」 | 只拷了 `state.json`、没拷凭据 | 逐个重新登录（或拷 `.credentials.yaml`）|
| `node -v` 低于 22.19 | engines 不满足 | 升级 Node |

---

## 7. 以后怎么升级

```sh
dsh plugin --profile <name> add "https://github.com/hansomgar/dsh-providers-hub.git#main"
```

⚠️ pnpm 11 下 `allowBuilds` 的精确键**含 commit**（`…#<commit>: true`），
**升级后该键会失效**。两个选择：

| 选择 | 代价 |
|---|---|
| 每次升级后按报错改键 | 要手工操作 |
| 用 `dangerouslyAllowAllBuilds: true` | 一次配好，但放宽了该 profile 的全部构建权限 |

---

## 8. 一句话总结

```
1. Node ≥ 22.19
2. profile 的 pnpm-workspace.yaml 放行构建
3. dsh plugin add "https://github.com/hansomgar/dsh-providers-hub.git#main"
4. （可选）拷 ~/.dsh/jet-hub/state.json [+ .credentials.yaml（明文，慎用）]
5. 重启 DSH
6. 自检：Jet Hub 面板里应看到 qwenworkintl 渠道
```
