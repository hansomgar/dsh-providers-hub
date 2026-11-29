# 六档分档改造方案（记录，**未实施**）

> 用户 2026-11-29 定案：**采用方案 B**。本文档仅记录，等后续实施。

---

## 一、用户需求

### 六档优先级

| 优先级 | 档位 | 判定 |
|---|---|---|
| 1 | 临期一档 | 临期 > **临期阈值** |
| 2 | 临期二档 | 0 < 临期 ≤ **临期阈值** |
| 3 | 短期一档 | 纯短期 > **短期阈值** |
| 4 | 短期二档 | 0 < 纯短期 ≤ **短期阈值** |
| 5 | 长期 / 永久 | 其余（**按现行代码不拆**）|

### 排序规则
**先按档位优先级，同档内按账号位次。**

### 用户实例（TRAE，阈值 20）

`位次2`（临期 11.2）应排**第 6**（5 个临期一档之后、短期一档之前）：

```
1. 位次3  临期 97.69  临期一档
2. 位次4  临期 92.48  临期一档
3. 位次5  临期 92     临期一档
4. 位次6  临期 80.43  临期一档
5. 位次7  临期 100    临期一档
6. 位次2  临期 11.2   临期二档   ← 用户期望位置
7. 位次1  短期 698.7  短期一档
8. 位次8  短期 500    短期一档
```

---

## 二、方案 B 的核心设计

**保留 4 档枚举不变**（`none` 仍是 3），新增**子档（subRank）**维度：

```ts
BUDDY_BALANCE_TIER = { imminent: 0, expiring: 1, permanent: 2, none: 3 }  // 不变

// 新增排序键
type TierRank = readonly [tier: number, sub: number]

临期一档 → [0, 0]
临期二档 → [0, 1]
短期一档 → [1, 0]
短期二档 → [1, 1]
长期/永久 → [2, 0]
none     → [3, 0]
```

### 为什么选 B（对比 A）

| | 方案 A（扩成 0-5）| **方案 B（4 档 + 子档）** |
|---|---|---|
| `>= BUDDY_BALANCE_TIER.none` 语义 | ⚠️ **静默错位**（none 从 3 变 5）| ✅ **不变** |
| `=== BUDDY_BALANCE_TIER.permanent` | ⚠️ 需全部重审 | ✅ 不变 |
| 破坏面 | 15 生产 + 26 测试 | 较小 |
| 排序语义 | 简单（编号即优先级）| 需元组比较 |

⚠️ **关键**：`src/subagent-start.ts:483` 的 `tier >= BUDDY_BALANCE_TIER.none` 是**数值比较**，
方案 A 会让它静默错位；方案 B 保持 `none === 3` 不变。

---

## 三、影响面

### 生产代码 15 个文件

| 层 | 文件 | 位置 |
|---|---|---|
| 核心枚举 | `src/buddy-balance-rank.ts` | `:201` 枚举、`:909` `buddyBalanceTier`、`:1027` `buddyTierUsable` |
| 选号 | `src/buddy-balance-selector.ts` | `:507` `cachedTierOf`、`:585` `classify`、`:773` 锁定门、`:818` `permanent` 判 |
| 子代理 | `src/subagent-start.ts` | **`:483` `tier >= none`** ⚠️ |
| 子代理 | `src/subagent-first-start.ts` | `buddyBalanceTier` 调用 |
| 覆盖数 | `src/credit-window.ts`、`plugin-src/client/credit-window-ui.js` | |
| 聚合 | `src/aggregate-expiry.ts` | `buddyTierUsable` |
| 存储 | `src/jet-hub-store.ts` | 3 处 |
| 兜底 | `src/credential-resolver.ts`、`src/index.ts`、`src/jet-hub-rpc.ts`、`src/credits.ts` | |
| 前端枚举 | `plugin-src/client/badge-model.js` | `:764` `CREDIT_ORDER_TIER`、**11 处 `===`** |
| 前端 | `plugin-src/client/credit-floor-pure.js`、`usage-badge.js`、`credits-capabilities.js` | |

### 测试 26 个文件

高危：`buddy-balance-rank.spec.ts`（25 处）、`subagent-start-extraction.spec.ts`（13 处）、
`credit-floor-parity.spec.ts`（前后端 432 格对拍）。

---

## 四、⚠️ 三个必须先确认的点

| # | 问题 | 建议 |
|---|---|---|
| 1 | 锁定永久积分时，临期二档 / 短期二档还能用吗？ | 能（它们是「会作废」的额度，锁定只挡长期/永久）|
| 2 | 「覆盖 N 个账号」要按六档重算吗？ | 要 |
| 3 | 前端 `scan` 类函数（`badge-model:975/1020`）的 `===` 分支要补两档吗？ | 要，否则新档落 `else` 静默 |

---

## 五、实施建议

分两阶段，先跑通用户例子再铺开：

1. **阶段一**：后端 `buddyBalanceTier` + `tierRankOf` + 前端 `backendOrderTier` + 排序
2. **阶段二**：其余 12 个消费点 + 26 个测试文件

---

# 阶段二方案：长期子档 + 锁定开关搬家（记录，**未实施**）

> 用户 2026-11-29 定案：**分两步做**，先不执行。

## 一、用户定案

| # | 定案 |
|---|---|
| 1 | **分两步做**：先搬锁定开关，后加长期子档 |
| 2 | 文案「锁定永久积分」→「**锁定长期积分**」|
| 3 | 实际锁定 = **长期中 > 阈值的部分 + 永久** |
| 4 | **无到期日期的积分算永久** |

## 二、语义推演

```
长期一档：长期余量 >  长期阈值   ← 锁定会锁住的（大额长期）
长期二档：0 < 长期余量 ≤ 长期阈值 ← 锁定不锁的（小额长期，允许烧）
永久：    无到期日期            ← 锁定必锁
```

| 锁定阈值 | 锁定效果 |
|---|---|
| **= 0** | 锁**全部**长期 + 永久（= 现行为，**零回归**）|
| **> 0** | 锁长期一档（> 阈值）+ 永久；长期二档仍可用 |

## 三、六档 → **八档**

| 优先级 | 档位 | 判定 |
|---|---|---|
| 1 | 临期一档 | 临期 > 临期阈值 |
| 2 | 临期二档 | 0 < 临期 ≤ 临期阈值 |
| 3 | 短期一档 | 纯短期 > 短期阈值 |
| 4 | 短期二档 | 0 < 纯短期 ≤ 短期阈值 |
| 5 | 长期一档 | 长期 > 长期阈值 |
| 6 | 长期二档 | 0 < 长期 ≤ 长期阈值 |
| 7 | 永久 | 无到期日期 |
| 8 | none | 无余额 / 查不到 |

⚠️ **前提**：后端 `BuddyCreditSplit` 必须新增 `longTerm` 桶
（现在 `permanent` 混合了「无日期」与「≥15 天」）。

## 四、第一步范围（风险低）

| 改动 | 文件 | 量 |
|---|---|---|
| 按钮从账户卡片 → 档次窗口弹窗 | `plugin-src/client/jet-hub.js` | 移 `:8176` |
| 弹窗读锁定状态 | 同文件 `CreditWindowModal`（`:287`）| 新增 state + RPC |
| 文案改名 | `credits-capabilities.js` `permanentLockCopy` | 1 处集中 |
| 散落文案 | `jet-hub.js:8181/8205`、`badge-model.js:980/1017/1167/1177`、`usage-badge.js:354/1612/3135` | ~10 处 |
| ⚠️ 测试锚点 | 3 个 spec 硬编码「永久积分」 | 需同步 |

⚠️ **不动**：后端存储 / RPC / 字段名（内部名保留，只改用户可见文案）。

## 五、第二步范围（风险中高）

| 改动 | 文件 |
|---|---|
| 后端新增 `longTerm` 桶 | `src/buddy-balance-rank.ts` |
| 八档判定 | 同 `buddyBalanceTier` |
| 排序键改元组 | `tierRankOf`（方案 B）|
| 锁定语义 | `buddyTierUsable` / selector `:773` |
| 第三个 floor 存储 | `jet-hub-store.ts` / `credit-window.ts` / `jet-hub-rpc.ts` |
| 前端同步 | `badge-model.js` / `credit-floor-pure.js` / 弹窗 |

## 六、全 provider 影响

| 类型 | 家数 | 能拆长期子档 |
|---|---|---|
| 包带 `deductionEndTime` | 16（`usesExpiryWindow`）| ✅ 能 |
| 合成包无日期（magicrew 永久积分）| — | ⚠️ 只算永久 |
| loomy / raccoon（无窗口）| — | ❌ 不涉及 |

## 七、四个待确认点

| # | 问题 | 建议 |
|---|---|---|
| 1 | 长期阈值单位（积分/天数）| **积分**（与前两个一致）|
| 2 | 「超额部分」`remaining - capped` 算长期还是永久 | **长期** |
| 3 | 长期二档在锁定态可用吗 | **是**（用户已明确）|
| 4 | 内部字段名要改吗 | **不改**（只改文案，避免存储/备份兼容问题）|

## 八、安全网

默认阈值 **0** ⇒ 老用户 `permanentLock: true` 的行为**与现在完全一致**（锁全部长期+永久）。
