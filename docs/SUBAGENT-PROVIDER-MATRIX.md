# 子代理设置的实际生效范围（2026-11-25 全仓普查）

> ⚠️ 本文是一份**缺陷清单 + 修复状态**。改任何 provider 的选号逻辑前先读它。

## 一、根因：两个集合描述同一件事，但取值不同

```
UI 显示「档次窗口 + 子代理设置」的条件  →  usesExpiryWindow(provider) === true
子代理设置真正生效的条件                →  走 createCredentialResolver
```

这两个集合**不相等**，于是出现两类静默失效（都零报错）：

| 类型 | 用户感受 |
|---|---|
| **显示了但无效** | 「我明明设了，怎么不生效？」 |
| **有效但没 UI** | 「这家为什么没有那个选项？」 |

---

## 二、普查结果（34 个 provider）

### ✅ 显示 + 生效：13 个

```
buddy  workbuddy  lobsterai  qoder  qodercn  trae
minimax  minimaxintl  astudio  autoclaw  autoclawintl
magicrew  magicrewintl
```

### ❌ **显示了但无效**：3 个 → 已修 2 个

| provider | 状态 | 说明 |
|---|---|---|
| **codearts** | ✅ 已修（PR-A 第 1 提交）| 自建 `resolveCredential(model, sessionId)` |
| **officeace** | ✅ 已修（PR-A 第 2 提交）| 自建 `credentialProvider`，且会话 id 通路是零参 |
| **qwenworkintl** | 📌 私有分支待修 | 自建 `slotsFor` |

### ⚠️ 有能力但**没 UI**：7 个

```
accio  cline  gemini  loomy  marvis  raccoon  zcode
```

它们**走 resolver**（技术上有子代理能力），但 `usesExpiryWindow === false`
⇒ 面板不渲染子代理设置。

⚠️ **这里有个产品判断**：4 种模式里 `fixed`（固定位次、绝对第一）
**不依赖档位概念** ——

```ts
// rotateFromPreferred 的判据
if (!tierStillHeld && !pinnedHeld) → 交出首位
//   ↑ 依赖档位        ↑ pinnedFirst 不依赖
```

而 `sequence` / `reverse` / `hash` 需要「同档位内错开」，确实要有档位。
⇒ 若要给这 7 家放开，**先只放开 `fixed`** 是可行的一步。

### `usesExpiryWindow === false` 的其余 11 家

```
opencode  modelscope  qiniu  codely  monkeycode  monkeycodeintl
baizhi  doubao  agnescode  agnescodeintl  aggregate
```

---

## 三、为什么「自建选号」就拿不到子代理

子代理判据**全部内联在 `credential-resolver.ts`**（约 50 处调用点）。
自建选号的 provider 想支持只有两条路：

| 路 | 评价 |
|---|---|
| 手抄一份 | ❌ 必然漂移（本套逻辑上游已改 **6 轮审计**）|
| 调共享函数 | ✅ 2026-11-25 已提取成 `src/subagent-start.ts` |

---

## 四、修复方案（已实施）

### 核心：`src/subagent-start.ts`（新增，纯函数）

```ts
decideSubagentStart(options): {
  startId?: string        // undefined ⇒ 保持调用方原行为
  pinnedFirst: boolean    // 恒排第一（无视档位）
  ownedBySubagent: boolean
  shouldPin: boolean      // fixed 模式刻意 false
  decidedBy: 'user-pick' | 'pin' | 'fixed-position' | 'strategy' | 'none'
}
```

语义：`userPicked` > 系统 `pin` > 策略现算；`fixed` **跳过 pin**（否则用户改位次无效）。

### 各家的接入点不同（**不能照抄**）

| provider | 选号形态 | 起点落地点 |
|---|---|---|
| codearts | `getAvailableAccount(…, rotationStartId)` **只选一个** | 覆盖 `rotationStartId` |
| officeace | 锁定态**逐个试** | **只调遍历顺序**（`length` 守恒）|
| qwenworkintl | 自建 `slotsFor` 返回数组 | 调数组顺序 |

⚠️ **officeace 那条尤其不能照抄 codearts**：把起点实现成「只返回那一个号」
会**破坏「逐个试」的既有语义**（其余号再也不会被尝试）。

---

## 五、接入时必须做的 5 件事（少一件就静默失效）

1. **调共享函数**，不手抄判据
2. **会话 id 通路**：确认选号层能拿到 `sessionId`（officeace 为此改了签名）
3. **主代理起点从父会话读**（`parentSessionId ?? resolveSubagentParent`）——
   用子代理自己的 sessionId 查恒 `undefined`
4. **接线层真的注入**（只声明不注入 = 生产恒 `undefined`）
5. **零回归**：未配置 / `follow` / 无 sessionId ⇒ 原行为逐字节不变

---

## 六、守卫与变异

| 文件 | 条数 | 变异 |
|---|---|---|
| `subagent-start-extraction.spec.ts` | 8 | 对照（提取前后必须同结果）|
| `codearts-subagent-wiring.spec.ts` | 11 | 7/7 有牙 |
| `officeace-subagent-wiring.spec.ts` | 7 | 8/8 有牙 |

### ⚠️ 写入守卫时踩过的两个假绿

1. **判据锚点太宽 ⇒ 恒真**
   写成「文件里存在 `resolveCredential(options.sessionId)`」时，
   `refresh` 重读那条让判据恒真 ⇒ `stream()` 那处改回零参也**照样绿**。
   ⇒ 必须锚到**唯一形态**（`const credential = await …`）。

2. **「签名收了」≠「真的传了」**
   两条必须**分开断言**。只断言签名时，传参被拿掉不会变红。

---

## 七、剩余工作

| 项 | 说明 |
|---|---|
| qwenworkintl 接入 | 私有分支，不进 PR（它的选号是 `slotsFor`，形态第三种）|
| 7 家「有能无 UI」 | 产品决策。建议先只放开 `fixed` |

---

## 八、附：提取过程中实际抓到的 6 处语义漂移

«这是「提取不是复制粘贴」的实证» —— 前 5 处**类型全对、语义全错**：

| # | 初版 | 原实现 |
|---|---|---|
| 1 | `cachedTierOf(c, { allowPermanent })` | `cachedTierOf(c, allowPermanent)`（**位置参数**）|
| 2 | `tier === none` | `tier === undefined \|\| tier >= none` |
| 3 | `same.length > 0 ? same : enabledIds` | `same.includes(mainStartId) ? same : enabledIds` |
| 4 | `startIndexOfSlot(…, sessionId, slot)` | `startIndexOfSlot(…, slot, sessionId)` |
| 5 | 直接传 `effectiveTierAnchorId` | 先算 `effectiveMainStart` 三级回落 |
| 6 | `startTier === none` 才回落 | `undefined` **也要**回落全池 |

⇒ **写「对照用例」是提取的必要成本**，不是可选项。
