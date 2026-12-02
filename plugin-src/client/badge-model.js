/**
 * 用量徽标的**纯逻辑**：显示偏好 → 模式 → 折叠态那一行文案。
 *
 * ## 为什么单独成模块（而不是写在组件里）
 *
 * `usage-badge.js` 是 React 组件，而本仓库的 node_modules 里**没有 react**
 * （它是 esbuild 的 external，由宿主注入）—— 任何 import 组件的测试都跑不起来。
 * 把「该显示什么」全部搬到本模块后，三态偏好 × 三种数据形态的**每一种组合**
 * 都能被单测逐条锁死（见 `tests/unit/badge-model.spec.ts`）。
 *
 * ## 显示优先级（用户 2026-10-03 改：**余额优先**）
 *
 * | 偏好 | 行为 |
 * |---|---|
 * | `auto`（默认） | **余额优先**；没有余额读数才依次回落到窗口、套餐 |
 * | `subscription` | 窗口优先，其次套餐，最后余额（想盯百分比的人用这个档） |
 * | `credits` | 只看余额（也是套餐判定误判时的兜底开关） |
 *
 * ## ⚠️ 为什么 `auto` 从「订阅优先」改成「余额优先」（真实报障，2026-10-03）
 *
 * 用户报障：CodeBuddy 胶囊显示「个人体验版 500 / 500积分」，而设置页里明明写着
 * **可用积分 2434.96**。两者都是真的，但**回答的不是同一个问题**：
 *
 * - 套餐读数是「某一份套餐包还剩多少 / 共有多少」——它只是余额里的一份，
 *   服务端还会下发「体验版」这类样板包；拿它当读数会**少报**可用额度；
 * - 余额读数是「这个渠道**一共**还能用多少」——这才是用户看胶囊要的答案。
 *
 * 旧口径（窗口 > 套餐 > 积分）在这种「既有套餐包又有余额」的渠道上必然少报，
 * 且**看起来像数据错误**（用户原话：「图3里显示我能用的积分足足 2436.96 呢」）。
 *
 * ⚠️ 窗口与套餐读数**没有删掉**：它们仍在浮层里（逐账号明细 / 订阅额度区），
 * 且 `subscription` 档位可以随时切回去。改的只是**折叠态默认显示哪一个**。
 *
 * ⚠️ 「订阅读数存在但内容为空」（例如账号 `ok:true` 却 `windows: []`）必须
 * **回落**到下一个候选：否则徽标会显示成 `Cline · `（只有渠道名、没有数字），
 * 比显示余额更没用。
 *
 * ⚠️ 多单位**绝不跨量纲求和**：ZCode 的额度是 token，其余是积分，两者不可折算，
 * 故按单位分组并列显示。
 *
 * ⚠️ 但**分组键必须先归一**（`normalizeUnit`）：同一个单位服务端会有多种拼法
 * （实测 `credit` / `credits` / 空串），按原值分组会把同一渠道拆成两组、
 * 渲染出 `341.78积分 · 100积分` 这种「两个一样的标签并排」的文案
 * （真实报障，2026-10-03）。详见 `credits-format.js` 文件头。
 */

import { formatUnits, formatQuota, formatQuotaLine, normalizeUnit, unitLabel, QUOTA_UNIT } from './credits-format.js';
import { quotaWindowsOf, quotaPercentValue, quotaTone } from './quota-format.js';
/**
 * ⚠️ 引入它是为了在**客户端复刻后端的选号排序**（用户 2026-11-18 要求：
 *    「弹窗列表按后端排序要使用的帐号机制排」）。
 *    这是与后端 `buddy-balance-rank.ts` 的 `splitBuddyCreditsByExpiry` **同口径**
 *    的分桶函数（同一个窗口参数、同样的 imminent ⊂ expiring 嵌套）。
 */
import { splitCreditsByExpiry } from './credit-expiry.js';
/**
 * ★ 2026-12-01：限流「多久后可用」要复用**同一份**时长格式化
 * （`formatCompactLeft`，弹窗正文专用 `2时16分`）。
 * ⚠️ 不在本文件另写一份 —— 同义实现分叉是本仓 failure-class #1。
 */
import { formatCompactLeft } from './credit-expiry.js';

/**
 * 三态偏好的取值。
 *
 * ⚠️ 必须与宿主侧 `src/badge-preferences.ts` 的 `BADGE_PREFERENCES` 逐字一致
 * （`usage.badgePreference` 对非法值回 `bad-request`）。这条一致性由
 * `tests/unit/usage-badge-client.spec.ts` 直接 import 两边比对锁死。
 */
export const BADGE_PREFERENCES = Object.freeze(['auto', 'subscription', 'credits']);

/** 默认偏好（宿主侧的默认值必须与它相同）。 */
export const DEFAULT_BADGE_PREFERENCE = 'auto';

/**
 * 聚合 provider 的路由 id（必须与宿主 `src/aggregate-adapter.ts` 的
 * `AGGREGATE_PROVIDER` 逐字一致）。
 */
export const AGGREGATE_PROVIDER_ID = 'aggregate';

/**
 * 旧 auto（`jet-hub-auto`）的路由 id —— 必须与宿主 `src/auto-adapter.ts` 的
 * `AUTO_PROVIDER` 逐字一致。
 *
 * ## ⚠️ 它与 `AGGREGATE_PROVIDER_ID` 是**两个不同的 provider**，不要合并
 *
 * 两者都能「用一个模型名跨渠道选型」，但机制不同：
 * - `aggregate`：**客户端**重定向（宿主记下「上次实际转发成功的渠道」，
 *   客户端在门控前把 `aggregate` 换成那个真实渠道，见 {@link resolveBadgeProvider}）；
 * - `jet-hub-auto`：**宿主端**改写（客户端拿不到「临期胜者」，那要打全池余额接口；
 *   宿主在 `usage.badge` 里把请求改写后再查，见 `jet-hub-rpc.ts`）。
 *
 * ⇒ 前者靠**重定向**过门控，后者靠**专用分支**过门控（`usage-badge.js` 里
 * `provider === AUTO_PROVIDER_ID` 那一条）。**两条路径都不能删**：用户
 * 2026-10-08 明确要求「两个 auto 都要能用」。
 *
 * ⚠️ 上游 `ba10f4f` 重写 aggregate 时把旧 auto 的徽标支持整块删掉了
 *（宿主端 `autoActual` / 客户端那个裸字面量分支）⇒ 用户看到「也没胶囊了？」。
 */
export const AUTO_PROVIDER_ID = 'jet-hub-auto';

/**
 * 把徽标的 `provider` 解析成**实际要读哪个渠道的余额**。
 *
 * ## 为什么需要它（P3）
 *
 * `aggregate` 是**跨渠道**路由：它自己不持有账号与余额（能力表里如实登记为
 * `balance:false`）。若直接把 `aggregate` 交给徽标，门控会因它无余额能力而
 * **永不渲染**。用户要求「显示当前正在使用的 provider，和正常使用一个 provider
 * 模型一样，但是会随着聚合选中的 provider 切换」。
 *
 * ⇒ 把 `aggregate` **重定向到它上一次实际转发到的真实渠道**，再以那个渠道走
 * **原样的**读数链路（`readBadge('buddy')`）⇒ 显示的余额 / 百分比 / 倒计时 / 签到
 * 与单渠道完全一致。
 *
 * ## ⚠️ 语义是**真实历史**，不是预测
 *
 * 取宿主记录的「上次**实际**转发成功的渠道」。**不做预测**（用户明确选择）：
 * 预测的胜者可能因失败切换而实际未被使用，显示一个错的渠道比不显示更误导。
 * 故也**不用** `src/auto-adapter.ts` 的 `pickCurrentAutoProvider`
 *（它是预测语义，且要预检余额、有网络成本）。
 *
 * ## ⚠️ 无历史 ⇒ 返回 `null`（不渲染）
 *
 * 尚未发过任何请求 / 插件重启后内存清空 ⇒ 返回 `null`。调用方把它当作
 * 「没有选中模型」处理（`typeof provider !== 'string'`），**复用既有的空 provider
 * 门控形态**，不另造判据（规格 §6.6）。
 *
 * ## ⚠️ 必须在门控**之前**调用
 *
 * `usage-badge.js` 的门控逐字是 `if (!supportsCreditBalance(provider)) return null;`
 *（既有断言钉住，不得修改）。重定向必须在它**之前**完成 —— 这样门控看到的
 * `provider` 已是真实渠道，`aggregate` 就可以**诚实**登记 `balance:false`
 * 而不需要为它谎报能力。
 *
 * @param {string} provider - 徽标当前的 provider（可能来自 `state.current.provider`）
 * @param {{ provider?: string | null } | null | undefined} active
 *   宿主 `aggregate.activeProvider` 的返回值（`{ provider }` 或 null）
 * @returns {string | null} 真实渠道 id；无法解析时 `null`（= 不渲染）
 */
export function resolveBadgeProvider(provider, active) {
  if (typeof provider !== 'string' || provider.length === 0) return null;
  // 非聚合：原样返回（其余 15 家的行为**逐字不变**）。
  if (provider !== AGGREGATE_PROVIDER_ID) return provider;
  // 聚合：取上次实际转发到的渠道。
  const resolved = (typeof active === 'object' && active !== null) ? active.provider : null;
  if (typeof resolved !== 'string' || resolved.length === 0) return null;
  // ⚠️ 拒绝自指：若宿主误把 aggregate 记成真实渠道，重定向会得到它自己
  //    ⇒ 又走一遍重定向、或直接进门控被判无余额能力而消失。显式拒绝更可诊断。
  if (resolved === AGGREGATE_PROVIDER_ID) return null;
  return resolved;
}

/**
 * 折叠态里**渠道名与读数之间**的分隔符（用户 2026-10-03 定：''供应商 • 剩余积分''）。
 *
 * ⚠️ 它是一个常量而不是各处手写的字符串：完整文案（{@link badgeView} 的 `text`，
 * 供 title / aria-label 用）由 `名字 + BADGE_SEP + 读数` 拼出，而胶囊里那三段是
 * **三个独立的 span**（名字可收缩、读数不可）。两边若各写一份字形，改一处就会
 * 出现「悬浮提示写着 • 而胶囊里是 ·」这种不一致。
 */
export const BADGE_SEP = ' • ';

/**
 * 「宿主进程跑的是旧代码」的用户提示（真实故障，2026-10-02 用户报障）。
 *
 * ## 故障长什么样
 *
 * 用户在模型选择器旁看到「LobsterAI · 用量不可用」，点开弹窗里赫然写着
 * `unknown method: usage.badgePreference`。
 *
 * ## 根因不是代码，是**两侧加载时机不同**
 *
 * 宿主（Node）在**启动时**把 `lib/` 加载进内存；客户端 bundle 却是**每次请求
 * 从磁盘读**的。于是「改了代码 → 重新构建 → 刷新页面」之后，浏览器拿到了**新**
 * bundle（徽标 UI 出现了），而宿主仍在跑**旧**代码 —— `handleMethod` 落到
 * `default` 分支，回 `unknown method`。
 *
 * ⚠️ 这类失败**静默且有指向性**：用户会以为是功能坏了，实际上只需要重启一次
 * DSH。所以裸错误必须翻译成可行动的一句话（见 {@link describeBadgeError}）。
 */
export const HOST_STALE_HINT = '插件宿主未加载最新版本，请重启 DSH 后重试';

/**
 * 把 RPC 错误翻译成**用户能行动**的一句话。
 *
 * ## 两种「宿主跑旧代码」的形态（都必须翻译）
 *
 * | 形态 | 宿主的原始文案 | 触发条件 |
 * |---|---|---|
 * | 宿主**没有这个方法** | `unknown method: usage.badgePreference` | 新客户端 + 更旧的宿主 |
 * | 宿主**不认这个 provider** | `unsupported provider: jet-hub-auto` | 客户端已支持 auto 徽标、宿主还没加载该 PR |
 *
 * ⚠️ 第二种形态是 2026-10-11 复审**实测**出来的（在 master 上真跑 `usage.badge`
 * 端点取证）：新增的 `jet-hub-auto` 徽标分支让客户端会去请求一个**旧宿主不认识**
 * 的 provider，而旧宿主对它的回包正是 `unsupported provider: jet-hub-auto`。
 * 原先只认 `unknown method` ⇒ 用户看到的是这句裸技术文案，完全不知道该做什么
 * （而实际动作只有「重启 DSH」）—— 正是本常量要消灭的那类静默失败。
 *
 * ## ⚠️ 判据仍然要**窄**
 *
 * - `unknown method`：宿主 `handleMethod` 的 `default` 分支写死的文案
 *   （`src/jet-hub-rpc.ts`），改动它时本函数要同步。
 * - `unsupported provider`：`credits.balances` 查表失败时的写死文案（同上文件）。
 *   必须**带上冒号与 provider 名**才算命中吗？不需要 —— 这个短语在宿主侧只出现在
 *   「provider 未登记」这一处，不会与参数错误混淆。
 * - **不要**泛化成「含 unknown / 不支持」之类：那会把真实的参数错误也吞掉，
 *   让用户去重启一个本来就正常的宿主。
 *
 * - 其它错误**原样透出**（凭据过期、网络失败等，它们的文案本身就有指向性）；
 * - 拿不到消息时回落到调用方给的 `fallback`。
 */
export function describeBadgeError(error, fallback = '') {
  const message = typeof error?.message === 'string' ? error.message : '';
  if (message.includes('unknown method')) return HOST_STALE_HINT;
  if (message.includes('unsupported provider')) return HOST_STALE_HINT;
  return message.length > 0 ? message : fallback;
}

/**
 * 偏好的展示名（弹窗里的三态开关）。
 *
 * ⚠️ 2026-10-03 语义反转后，`auto` 与 `credits` 的含义**不再对等**：
 * - `auto` = **余额优先**（没有余额读数才回落到窗口/套餐）；
 * - `subscription` = 只看订阅（窗口 > 套餐 > 余额）；
 * - `credits` = **只看余额**（不回落到订阅 —— 它是套餐误判时的兜底开关）。
 *
 * 故 `auto` 的展示名保留「自动」（不写「优先积分」），否则三档里两档同义、
 * 用户无法从名字看出差别。真正的区别写在 title 里（见 usage-badge.js）。
 */
export const BADGE_PREFERENCE_LABELS = Object.freeze({
  auto: '自动',
  subscription: '优先订阅',
  credits: '只看积分',
});

/** 归一化偏好：未知值一律回落到默认（宿主若返回脏值，UI 不该崩）。 */
export function normalizeBadgePreference(value) {
  return BADGE_PREFERENCES.includes(value) ? value : DEFAULT_BADGE_PREFERENCE;
}

/**
 * 折叠态窗口预览：**最多两条**（优先 5 小时与本周，再多会把胶囊撑宽）。
 *
 * 排序复用设置页的「已知窗口固定顺序 + 未知窗口追加」，故两处显示顺序一致。
 * @returns `[{ type, label, percent }]`，百分比已夹取到 0–100。
 */
export function windowPreview(windows, limit = 2) {
  const list = Array.isArray(windows) ? windows : [];
  return quotaWindowsOf(list)
    .slice(0, limit)
    .map(([type, label, win]) => ({ type, label, percent: quotaPercentValue(win?.percentUsed) }));
}

/**
 * 把逐账号余额按**单位**分组求和。
 *
 * - 只有**读到数**的账号进合计（`error` 有值 → 该账号不进）；
 * - `failedCount` 单独给出，供 UI 说明「另有 N 个账号读取失败」——
 *   **不要把失败画成 0**（0 会被读成「额度用光了」）。
 *
 * ⚠️ 分组键是 {@link normalizeUnit} 的结果，**不是**包上的原始 `unit` 字符串。
 * 真实缺陷（2026-10-03）：WorkBuddy 国际版两个账号的包分别是 `unit: 'credit'` 与
 * `unit: 'credits'`（服务端同义异拼），按原值分组会把它们拆成两组，胶囊于是渲染
 * `341.78积分 · 100积分` —— 两个一模一样的「积分」标签并排，账号一多就成一长串。
 * 归一到展示口径后，**任意账号数都只产生一个数字**（`441.78积分`）。
 * 详见 `credits-format.js` 文件头。
 *
 * ⚠️ **配额单位（{@link QUOTA_UNIT}）不求和、也不显示均值**：窗口是并行的
 * 百分比，`balance.total` 只是宿主侧把两个窗口剩余比例取的平均（94.5）——
 * 上游根本没有这个数，累加更是无意义（两个账号各 50% 加起来是 100%？）。
 * 这类单位改为**逐账号列出各自的窗口行**（`quotaLines`），由
 * {@link readingOf} 原样展示。
 *
 * ⚠️ `quotaLines` / `quotaRemainings` 两个键**只在配额单位下存在**：其它单位
 * 的分组形状与改动前逐字相同（有测试直接 `toEqual` 整个分组对象）。
 *
 * @returns `{ groups: [{ unit, label, total, accountCount, quotaLines?, quotaRemainings? }], failedCount, okCount }`
 */
export function creditGroupsOf(accounts) {
  const rows = Array.isArray(accounts) ? accounts : [];
  const byUnit = new Map();
  let failedCount = 0;
  let okCount = 0;
  for (const row of rows) {
    const balance = row?.balance;
    if (!balance || typeof balance.total !== 'number' || !Number.isFinite(balance.total)) {
      failedCount += 1;
      continue;
    }
    okCount += 1;
    // 单位从**包**上取（ZCode 是 token，其余是积分）；一个包都没有时按空串走
    // `normalizeUnit` 的默认（积分）——与账号卡片的口径一致。
    // ⚠️ 取到原值后**必须**归一：同义异拼（credit / credits / ''）不能各成一组。
    // ⚠️ 但**配额单位（{@link QUOTA_UNIT}）不参与归一**：`normalizeUnit` 只认
    // `token` 一个特例，把 `'%'` 也塞进去会得到 `'credit'`，于是
    // `unit === QUOTA_UNIT` 永远为假 —— `quotaLines` / `quotaRemainings` 两个键
    // 再也挂不上，色调也退回「均值 > 0 即绿」的老缺陷（真实回归，2026-10-03 合并时踩到）。
    const rawUnit = firstUnitOf(balance.packages) ?? '';
    const unit = rawUnit === QUOTA_UNIT ? QUOTA_UNIT : normalizeUnit(rawUnit);
    const group = byUnit.get(unit) ?? { unit, label: unitLabel(unit), total: 0, accountCount: 0 };
    group.total += balance.total;
    group.accountCount += 1;
    /**
     * 同一账号的**其他量纲**也要单独成组。
     *
     * MonkeyCode 的 `每日额度` 是 `token`，主积分是 `credit`；旧实现只取第一个
     * 包的单位（credit）并把 `balance.total` 加进 credit 组，于是每日额度在
     * 徽标/折叠态**完全看不到**（用户 2026-11-05 要求「猴子云要区分好积分余额」）。
     * 这里把非主单位的有效包按**剩余量**另开一组；不同量纲不相加。
     */
    for (const pkg of Array.isArray(balance.packages) ? balance.packages : []) {
      if (!pkg || pkg.active === false) continue
      const pkgRawUnit = typeof pkg.unit === 'string' ? pkg.unit : ''
      if (pkgRawUnit === '') continue
      const pkgUnit = pkgRawUnit === QUOTA_UNIT ? QUOTA_UNIT : normalizeUnit(pkgRawUnit)
      if (pkgUnit === unit) continue
      const remaining = Number(pkg.remaining);
      if (!Number.isFinite(remaining)) continue
      const extraGroup = byUnit.get(pkgUnit) ?? {
        unit: pkgUnit,
        label: unitLabel(pkgUnit),
        total: 0,
        accountCount: 0,
      };
      extraGroup.total += remaining;
      extraGroup.accountCount += 1;
      byUnit.set(pkgUnit, extraGroup);
    }
    if (unit === QUOTA_UNIT) {
      const line = formatQuotaLine(balance.packages, unit);
      group.quotaLines = group.quotaLines ?? [];
      group.quotaRemainings = group.quotaRemainings ?? [];
      // ⚠️ `quotaWindows` 按**窗口名**聚合（键 = 包名，值 = 该窗口跨账号的**最小**
      // 剩余百分比）。多账号时 `quotaLines` 会退化成「每个账号一行、全部拼起来」，
      // 实测两个 Gemini 账号得到 4 段：
      //   `5 小时窗口 82% · 周窗口 79% · 5 小时窗口 98% · 周窗口 98%`
      // —— 胶囊里必然被省略号截断，且同一个窗口名重复出现、读者无法比对。
      //
      // 取 **min**（最紧张的那个账号）而不是均值：与 {@link toneOf} 的判据同源
      //（它也用 `Math.min(...quotaRemainings)`）。若这里取均值，会出现
      //「圆点已报警、数字看着还挺多」的自相矛盾。
      group.quotaWindows = group.quotaWindows ?? new Map();
      if (line !== null) group.quotaLines.push(line);
      for (const pkg of Array.isArray(balance.packages) ? balance.packages : []) {
        if (!pkg) continue;
        const remaining = pkg.remaining;
        if (typeof remaining !== 'number' || !Number.isFinite(remaining)) continue;
        group.quotaRemainings.push(remaining);
        const name = pkg.name || '未命名';
        const prev = group.quotaWindows.get(name);
        if (prev === undefined || remaining < prev) group.quotaWindows.set(name, remaining);
      }
    }
    byUnit.set(unit, group);
  }
  // 顺序固定：单位名排序（通常只有一个分组；多单位时顺序稳定，避免每次渲染抖动）
  const groups = [...byUnit.values()].sort((a, b) => (a.unit < b.unit ? -1 : a.unit > b.unit ? 1 : 0));
  return { groups, failedCount, okCount };
}

/**
 * 把逐账号**套餐**读数按（包名 + 单位）归组求和。
 *
 * 为什么归组而不是只取一个账号：折叠态要显示的是**这个渠道还剩多少**，
 * 多账号下「按包名汇总」才回答得了那个问题（弹窗里再逐账号列出）。
 * 排序按剩余额度降序 ⇒ 折叠态取第一条即「最大的那份套餐」。
 *
 * ⚠️ 分组键里的单位同样走 {@link normalizeUnit}：同一份套餐在不同账号上可能被
 * 服务端拼成 `credit` / `credits`，用原值当键会把**同一个包**拆成两组，
 * 于是「N 个账号合计」变成「每个账号一组」（与 `creditGroupsOf` 同款缺陷）。
 *
 * @returns `[{ name, unit, label, remaining, total, accountCount, deductionEndTime }]`
 */
export function planGroupsOf(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const byKey = new Map();
  for (const row of list) {
    const plan = row?.plan;
    if (!plan) continue;
    const unit = normalizeUnit(typeof plan.unit === 'string' ? plan.unit : '');
    const key = `${String(plan.name)}\u0000${unit}`;
    const group = byKey.get(key) ?? {
      name: String(plan.name),
      unit,
      label: unitLabel(unit),
      remaining: 0,
      total: 0,
      totalKnown: true,
      accountCount: 0,
      deductionEndTime: undefined,
    };
    group.remaining += Number(plan.remaining) || 0;
    group.total += Number(plan.total) || 0;
    if (plan.totalKnown === false) group.totalKnown = false;
    group.accountCount += 1;
    // 取**最早**的到期时刻：多个账号同一套餐时，最该被注意的是最先作废的那份。
    const end = typeof plan.deductionEndTime === 'number' && Number.isFinite(plan.deductionEndTime)
      ? plan.deductionEndTime
      : undefined;
    if (end !== undefined && (group.deductionEndTime === undefined || end < group.deductionEndTime)) {
      group.deductionEndTime = end;
    }
    byKey.set(key, group);
  }
  return [...byKey.values()].sort((a, b) => b.remaining - a.remaining);
}

/**
 * 折叠态的完整读数：模式 + 文案 + 色调。
 *
 * @param input.providerLabel - 渠道展示名（`jet-hub.js` 的 `providerLabel()`）。
 * @param input.preference - 显示偏好（脏值会被归一化）。
 * @param input.subscription - 宿主给的订阅读数（可能缺席）。
 * @param input.accounts - 宿主给的逐账号余额（**仅启用账号**）。
 * @param input.loading - **首次读数还没回来**（`true` 时显示「读取中…」）。
 *   ⚠️ 这个入参是必需的，不是装饰：缺了它，首屏会拿空数组算出 `empty` 模式，
 *   于是徽标在读数到达前显示「未配置启用账号」——把「还没读到」说成「没有账号」，
 *   用户会以为账号丢了（真实报障，2026-10-02）。
 * @param input.failed - **首次读数失败且无任何数据**（显示「用量不可用」而不是
 *   「未配置启用账号」）：两种情况用户要做的下一步完全不同。
 * @returns `{ mode, name, detail, reading, text, tone, groups, planGroups, windows, failedCount, okCount, failureReason, incompleteNote }`
 *   - `mode`：`'loading' | 'windows' | 'plan' | 'credits' | 'empty'`（**回落之后**的实际模式）；
 *   - `name` / `detail` / `reading`：三段内容，**分开**给渲染层（见 {@link readingOf} 的说明）；
 *     恒有 `text === composeText(name, detail, reading)`；
 *   - `text`：完整一行，用于 `title` / `aria-label`；
 *   - `tone`：`'ok' | 'warn' | 'error' | 'muted'`（徽标圆点用）；
 *   - `incompleteNote`：读数**不完整**时的说明（目前只有积分合计会缺账号），
 *     空串表示完整 —— 渲染层据此决定要不要在胶囊上挂一个警示标记。
 */
export function badgeView(input) {
  const providerLabel = String(input?.providerLabel ?? 'Jet Hub');
  const preference = normalizeBadgePreference(input?.preference);
  const accounts = Array.isArray(input?.accounts) ? input.accounts : [];
  const subscription = input?.subscription;
  const loading = input?.loading === true;
  const failed = input?.failed === true;

  /**
   * 空/加载状态的统一返回（保持与成功路径同一组键，调用方不必做形状判断）。
   *
   * ⚠️ 入参是**读数**而不是整句文案：渠道名在这里补上，于是 `name` / `reading` /
   * `text` 三者**不可能**自洽不了（否则会出现「文案里有名字、`name` 是空的」
   * 这种半改状态，而胶囊只渲染 `name` + `reading`）。
   */
  const placeholder = (mode, reading, tone) => ({
    mode,
    preference,
    name: providerLabel,
    detail: '',
    reading,
    text: composeText(providerLabel, '', reading),
    tone,
    groups: [],
    planGroups: [],
    windows: [],
    failedCount: 0,
    okCount: 0,
    failureReason: '',
    incompleteNote: '',
  });

  // 首屏：读数还没到 → 明确的「读取中…」，**不要**说成「未配置启用账号」。
  if (loading) return placeholder('loading', '读取中…', 'muted');
  // 首次读数就失败（且没有任何有效数据）→ 「用量不可用」，与「没有账号」区分开。
  if (failed && accounts.length === 0) return placeholder('empty', '用量不可用', 'error');

  const { groups, failedCount, okCount } = creditGroupsOf(accounts);
  /**
   * 窗口读数取**第一个读到数的账号**（`find(ok) ?? 第一个`）。
   *
   * 为什么不做多账号汇总：窗口是「百分比 + 重置时刻」，不同账号的重置时刻不同，
   * 汇总成一个百分比没有意义（45% 和 30% 加起来是 75%？）。弹窗里逐账号列出，
   * 折叠态只给「当前会发请求的那个账号」的读数。
   */
  const windowRows = subscription?.kind === 'windows' && Array.isArray(subscription.accounts)
    ? subscription.accounts
    : [];
  const windowAccount = windowRows.find((row) => row?.ok === true) ?? windowRows[0];
  const windows = windowAccount === undefined ? [] : windowPreview(windowAccount.windows);
  const planGroups = subscription?.kind === 'plan' ? planGroupsOf(subscription.accounts) : [];

  const failureReason = firstFailureReason(accounts);

  /**
   * 模式 = 按**偏好排出的候选顺序**里第一个有内容的（见文件头的优先级表）。
   *
   * ⚠️ 用「有序候选表 + find」而不是嵌套三元：旧写法把「偏好」与「形态」两个维度
   * 揉进一个条件表达式，加一档就要重排整棵嵌套，极易把某个组合写漏
   * （旧代码里 `wantsSubscription` 一个布尔同时承担「是否看订阅」与
   * 「是否允许回落」两义）。候选表让每种偏好**一眼可读**。
   *
   * ⚠️ 每个候选都必须判「**有内容**」而不是「存在」：账号 `ok:true` 但
   * `windows: []` / 包全失效时，订阅对象是在的、内容却是空的 ——
   * 直接选中它会显示成 `Cline · `（只有渠道名，没有数字）。
   */
  const candidates = preference === 'subscription'
    ? ['windows', 'plan', 'credits']
    : preference === 'credits'
      ? ['credits']
      : ['credits', 'windows', 'plan'];
  const hasContent = {
    credits: groups.length > 0,
    windows: windows.length > 0,
    plan: planGroups.length > 0,
  };
  const mode = candidates.find((candidate) => hasContent[candidate]) ?? 'empty';

  const { detail, reading } = readingOf({ mode, windows, planGroups, groups, accounts, failedCount });

  /**
   * 「这个数字不完整」的提示（2026-10-03，用户要求：多账号时合计会**静默少报**）。
   *
   * ## 为什么只在 `credits` 模式给
   *
   * 只有积分模式读数是**跨账号的合计** —— 少读一个账号，合计就少一截，而胶囊上
   * 完全看不出来（`tone` 仍是 `ok`，弹窗脚注又在弹窗里）。账号越多越容易撞上：
   * 六个号里坏一个，用户会把「少了一截的合计」当成真实余额。
   *
   * 窗口模式按设计只显示**某一个账号**的窗口，套餐模式显示的是「最大的那份套餐」，
   * 两者都不是合计，套用「未计入合计」这句话是不准确的 —— 宁可不标，也不说错。
   *
   * ⚠️ `okCount > 0` 是必要的：一个都没读到（`okCount === 0`）时模式会回落到
   * `empty`，读数本身就是「用量不可用」，再加一句「未计入合计」纯属噪音。
   *
   * ⚠️ 文案必须说清**是什么没读到**（「余额读取失败」）而不是笼统的「有账号异常」：
   * 用户据此判断的是「这个数能不能信」，指向不明就没法判断。
   */
  const incompleteNote = mode === 'credits' && okCount > 0 && failedCount > 0
    ? `另有 ${failedCount} 个账号的余额读取失败，未计入合计`
    : '';

  return {
    mode,
    preference,
    name: providerLabel,
    detail,
    reading,
    text: composeText(providerLabel, detail, reading),
    tone: toneOf({ mode, windows, planGroups, groups, accounts }),
    groups,
    planGroups,
    windows,
    failedCount,
    okCount,
    /**
     * 该渠道的**账号总数**（= 读到的 + 读取失败的）。
     *
     * ⚠️ 与 `okCount` 分开给：胶囊上要显示的是「这个渠道有几个号」，
     * 那个数**不该因为某次读取失败就变小** —— 否则用户会以为账号被删了。
     * 失败数另有 `failedCount`，由弹窗脚注单独说明，两者不混。
     *
     * ⚠️ 用户 2026-11-18 要求胶囊显示「共 7 帐号」，即这个值。
     */
    accountCount: okCount + failedCount,
    failureReason,
    incompleteNote,
  };
}

/**
 * 把折叠态拆成**三段**：渠道名 → 可选的中段说明 → 读数。
 *
 * 名字与读数由 {@link badgeView} 直接给出，本函数只负责拼出**整句文案**（`text`），
 * 供 `title` / `aria-label` 与读屏使用。三者恒满足：
 *
 * ```
 * text === name + BADGE_SEP + (detail === '' ? '' : detail + ' ') + reading
 * ```
 *
 * ⚠️ 渲染层**不**用这个字符串，而是按同一组字段渲染成多个 span（见
 * {@link readingOf} 的说明）—— 两条路径共用同一份字段，故不可能显示成两样。
 */
function composeText(name, detail, reading) {
  const middle = detail === '' ? '' : `${detail} `;
  return `${name}${BADGE_SEP}${middle}${reading}`;
}

/**
 * 折叠态的**三段内容**（渠道名与两段读数）。
 *
 * ## 为什么把「名字」与「读数」拆开返回（真实报障，2026-10-03）
 *
 * 用户报障：胶囊显示成 `LobsterAI (有道) · 合计 …`，**后面的数字被截掉了**。
 *
 * 根因不在宽度，而在结构：原先整句是**一个** `overflow: hidden` 的 span，省略号
 * 从右往左吃 —— 而被吃掉的那一段恰恰是用户唯一想看的东西（还剩多少）。渠道名
 * 反而完整保留。故这里拆成独立字段，渲染层再给**不同的收缩权重**。
 *
 * ## 口径（用户 2026-10-03 定）
 *
 * ```
 * WorkBuddy (国际版) • 200积分
 * LobsterAI (有道) • 842.06积分
 * ```
 *
 * - 分隔符是 {@link BADGE_SEP}（` • `），不是原来的 ` · `（那个仍用于**读数内部**
 *   的多段分隔，如 `5 小时 6% · 本周 2%`）；
 * - 积分模式下**去掉「合计」**：胶囊只有一行，那个词占位却不提供信息，多账号明细
 *   与合计都在弹窗里逐条列出（节标题右侧的 `合计 ${sum}` 仍在）；
 * - 数值与单位**之间不留空格**（`200积分` 而不是 `200 积分`）—— 与用户给的
 *   样例逐字一致，也省下每个单位约 3px（胶囊按 px 计费）。
 *
 * @returns `{ detail, reading }`
 *   - `detail`：中段说明（**只有套餐模式**有值 —— 包名如 `Free Plan Subscription`；
 *     它在渲染层是**最先**被省略的那个，因为数字比包名重要）。其余模式为空串；
 *   - `reading`：真正的读数，渲染层**最后**才动它。
 */
function readingOf({ mode, windows, planGroups, groups, accounts, failedCount }) {
  if (mode === 'windows') {
    // 窗口读数分不出「说明」与「数值」：`5 小时 6%` 是一个整体，拆开会出现
    // 「5 小时」被单独留下而百分号被截的荒唐结果。故整段进 reading。
    const parts = windows.map((win) => `${win.label} ${win.percent}%`);
    return { detail: '', reading: parts.join(' · ') };
  }
  if (mode === 'plan') {
    const best = planGroups[0];
    const range = best.totalKnown === false
      ? `${formatUnits(best.remaining, best.unit) ?? '?'}`
      : `${formatUnits(best.remaining, best.unit) ?? '?'} / ${formatUnits(best.total, best.unit) ?? '?'}`;
    // ⚠️ 包名进 detail、`剩余 / 总量 + 单位` 进 reading：包名（多为
    // `Free Plan Subscription` 这类样板字）比数字长得多且信息量低。
    return { detail: best.name, reading: `${range}${best.label}` };
  }
  if (mode === 'credits') {
    /**
     * ⚠️ 配额单位（Gemini）**不显示「合计 94.50 额度」**：那 94.50 是宿主把
     * 两个窗口剩余比例取的平均值，上游根本没有这个数，而「合计」这个词又暗示
     * 可累加——配额窗口是并行百分比，没有「一共」的语义。
     * 改为逐账号列出各自的窗口行（与设置页账号卡片同一个 `formatQuotaLine`）。
     */
    const quotaGroup = groups.find((group) => group.unit === QUOTA_UNIT);
    if (quotaGroup !== undefined) {
      /**
       * ⚠️ 折叠态读数用**按窗口名聚合**的结果，不是逐账号行。
       *
       * 逐账号行（`quotaLines`）在多账号下会拼成一长串 —— 实测两个 Gemini 账号：
       *   `5 小时窗口 82% · 周窗口 79% · 5 小时窗口 98% · 周窗口 98%`
       * 胶囊里必然截断，而且同一个窗口名出现两次、读者反而没法判断「到底还剩多少」。
       *
       * 聚合后每个窗口只出现一次，取**跨账号最紧张**的那个值 —— 与圆点色调
       *（{@link toneOf} 用 `Math.min(...quotaRemainings)`）同源，不会出现
       *「点报警了但数字看着还挺多」。
       *
       * ⚠️ 单账号时结果与逐账号行**逐字相同**（聚合只有一个来源），故既有行为不变。
       * 逐账号明细仍走弹窗（`quotaLines`），那里空间足够、也不该丢账号粒度。
       */
      const windows = quotaGroup.quotaWindows;
      if (windows !== undefined && windows.size > 0) {
        const parts = [...windows.entries()]
          .map(([name, remaining]) => `${name} ${formatQuota(remaining) ?? '?'}`);
        if (parts.length > 0) return { detail: '', reading: parts.join(' · ') };
      }
      const lines = quotaGroup.quotaLines ?? [];
      if (lines.length === 0) return { detail: '', reading: '额度不可用' };
      return { detail: '', reading: lines.join(' · ') };
    }
    // `group.label` 就是 unitLabel(unit)（'积分' / 'Token'），故直接贴紧数值。
    const parts = groups.map((group) => `${formatUnits(group.total, group.unit) ?? '?'}${group.label}`);
    return { detail: '', reading: parts.join(' · ') };
  }
  // empty：区分「没有启用账号」与「全部读取失败」——两者给用户的下一步完全不同。
  return { detail: '', reading: accounts.length > 0 && failedCount > 0 ? '用量不可用' : '未配置启用账号' };
}

/** 徽标色调（圆点）。 */
function toneOf({ mode, windows, planGroups, groups, accounts }) {
  if (mode === 'windows') {
    // 取最紧张的那个窗口：任一窗口快满就该提示（与额度条同一套三档）。
    return quotaTone(Math.max(...windows.map((win) => win.percent)));
  }
  if (mode === 'plan') return planGroups[0].remaining > 0 ? 'ok' : 'warn';
  if (mode === 'credits') {
    // ⚠️ 配额单位用**最紧张的那个窗口**判色调（与 windows 模式同一套三档）：
    // 用 `group.total > 0`（均值）会把「5 小时窗口已耗尽、周窗口还剩 90%」
    // 的账号画成绿点 —— 那个 45% 的均值正好绕过告警线。
    const quotaGroup = groups.find((group) => group.unit === QUOTA_UNIT);
    if (quotaGroup !== undefined) {
      const remainings = quotaGroup.quotaRemainings ?? [];
      return remainings.length === 0 ? 'warn' : quotaTone(100 - Math.min(...remainings));
    }
    return groups.some((group) => group.total > 0) ? 'ok' : 'warn';
  }
  return accounts.length > 0 ? 'error' : 'muted';
}

/** 第一个失败原因（徽标 title / 弹窗副标题用），没有失败时返回空串。 */
function firstFailureReason(accounts) {
  for (const row of accounts) {
    if (typeof row?.error === 'string' && row.error.length > 0) return row.error;
  }
  return '';
}

/** 首个声明了单位的包的单位（与 `credits-format.js` 的口径一致）。 */
function firstUnitOf(packages) {
  if (!Array.isArray(packages)) return undefined;
  const hit = packages.find((pkg) => pkg && typeof pkg.unit === 'string' && pkg.unit.length > 0);
  return hit === undefined ? undefined : hit.unit;
}

/**
 * 积分列表的排序键：**余额大的在前，读不到数的排最后**。
 *
 * ⚠️ 读不到数的行必须排最后，不能用 0 代替：`0` 会把它们插进「余额很小」的位置，
 * 而它们那一格显示的是**错误文案** —— 夹在数字中间会被误读成一个很小的余额。
 */
function balanceOrder(row) {
  const total = row?.balance?.total;
  return typeof total === 'number' && Number.isFinite(total) ? total : Number.NEGATIVE_INFINITY;
}

/**
 * 弹窗里积分列表的**排序 + 折叠**（纯函数，2026-10-03 用户要求）。
 *
 * ## 两条规则
 *
 * 1. **按余额降序**：账号是「用完一个换下一个」的资源，用户要先看到的正是
 *    「还有哪个号能用」。原来的顺序是账号池的插入顺序，与余额无关。
 *    ⚠️ 读不到数的行排最后（见 {@link balanceOrder}）。
 * 2. **超过 `limit` 个就折叠**：6 个号本来是**十二行**（每号两行：数值 + 分桶
 *    说明），足够把弹窗撑得比窗口还高。折叠后固定 limit 行 + 一行「展开其余 N 个」。
 *
 * ⚠️ 折叠**不隐藏任何结论**：合计在节标题、读取失败数在脚注，两者都在折叠之外。
 * 收起来的只是逐账号明细 —— 那本来就是「要核对时才看」的东西。
 *
 * ⚠️ 排序必须**稳定**（`Array.prototype.sort` 在现代 JS 里已保证）：两个余额相同的
 * 账号每次渲染互换位置会让 DOM 抖动，用户会以为数字在变。
 *
 * @param rows - 逐账号余额行（`RpcCreditsBalanceAccount[]`，可能含 `balance: null`）。
 * @param options.limit - 折叠前显示的条数（`CREDITS_COLLAPSED_LIMIT`）。
 * @param options.expanded - 用户是否点了「展开」。
 * @returns `{ shown, hidden }` —— `shown` 是要渲染的那些行，`hidden` 是被收起的条数
 *   （0 表示没有可折叠的，渲染层据此决定要不要那个按钮）。
 */
/**
 * ★★ **后端口径的账号档位**（用于弹窗列表排序，2026-11-18）。
 *
 * ## 为什么需要它
 *
 * 用户要求「弹窗列表按后端排序要使用的帐号机制排序」—— 即让用户一眼看出
 * **下一发请求会先用谁**。但两侧的档位口径并不相同：
 *
 * | 剩余时间 | 后端 `splitBuddyCreditsByExpiry` | 客户端 `splitCreditsByExpiry` |
 * |---|---|---|
 * | 2 天  | `expiring` + `imminent` | `expiring` + `imminent` |
 * | 10 天 | `expiring` | `expiring` + `shortTerm` |
 * | 20 天 | **`permanent`** | **`longTerm`** |
 * | 无日期 | `permanent` | `permanent` |
 *
 * ⇒ 同一个「20 天到期」的包：后端算 `permanent`（≥15 天一律永久），
 *   客户端算 `longTerm`。**若直接按客户端的 longTerm 排，会与真实选号顺序不一致**。
 *
 * ## 因此这里**刻意复刻后端**的判定（而非复用客户端展示档）
 *
 * ```
 * tier 0 (imminent)  : imminent > 0                    5 天内
 * tier 1 (expiring)  : expiring > 0                    5~15 天（含 shortTerm）
 * tier 2 (permanent) : permanent > 0 且未锁定            ≥15 天 或 无日期
 * tier 3 (none)      : 其余（锁定态下只剩 permanent / 无余额 / 查不到）
 * ```
 *
 * ⚠️ **`longTerm` 必须并入 `permanent`**：后端没有 longTerm 桶，
 *    ≥15 天一律进 permanent。这正是本次排序「按后端口径」的关键。
 * ⚠️ 前两档必须在 `allowPermanent === false` 之前判 —— 与后端
 *    `buddyBalanceTier` 逐字节同构：锁定态下临期/短期仍可烧。
 *
 * @returns 0..3（数字即优先级，越小越先被选中）
 */
export const CREDIT_ORDER_TIER = Object.freeze({ imminent: 0, expiring: 1, permanent: 2, none: 3 });

/** 档位是否「可用」（与后端 `buddyTierUsable` 同构）。 */
/**
 * 锁定永久积分时「实际还能用多少」= 各账号 **短期 + 临期** 之和（不含长期/永久/已过期）。
 *
 * 2026-11-18 从 `usage-badge.js` 搬到这里，只为一件事：**能写行为级用例**。
 * `usage-badge.js` `import * as React from 'react'`，而 react 是 esbuild 的 external
 * （本仓 `node_modules` 里没有）⇒ 任何 import 它的测试都跑不起来 ⇒ 那个文件里的
 * 每个纯计算都是「改坏了全绿」（对抗审计 B02 实测：把 `return seen ? total : null`
 * 改成 `return null` —— 「可用积分」永远不显示 —— **三个 spec 全绿**）。
 *
 * @param accounts - `value.accounts`
 * @param opts.locked - `value.locked`（true = 锁定永久积分）
 * @param opts.windowDays - 长期窗口天数（与行内分档同源）
 * @param opts.imminentDays - 临期窗口天数
 * @returns 数值；null = **不适用**（未锁定 / 无数据 / 配额单位）
 */
export function sumAvailableCredits(accounts, opts) {
  if (opts?.locked !== true) return null;
  const rows = Array.isArray(accounts) ? accounts : [];
  if (rows.length === 0) return null;
  /**
   * ★★★ **三个积分阈值**（2026-11-27 D5 / 2026-11-29 八档）。
   *
   * ## 判据在八档之后**变了方向**，必须一起改（否则数字骗人）
   *
   * D5 当时的理由是「低于阈值的档在锁定态**真的不能用了**」（那时低于阈值 ⇒ 降级到
   * `permanent` ⇒ 锁定门判 `none`）⇒ 所以累加时要排除它们。
   *
   * 八档引入**二档**之后，这条前提**不再成立**：临期二档 / 短期二档是**独立的档**，
   * 且在锁定门**之前**判定 ⇒ 锁定态下照样能烧。此时若继续按「> floor 才累加」，
   * 就会出现与 D5 相反的同一个病：
   *
   * | 号 | 八档档位（阈值 20）| 锁定态实际 | 只按 floor 累加 | 本实现 |
   * |---|---|---|---|---|
   * | 临期 5 / 长期 800 | **临期二档 `[0,1]`** = 可用 | 能烧那 5 点 | 累加 **0** 🚨 | 累加 5 ✅ |
   *
   * ⇒ 判据改为**先问档位、再按档取量**：用与选号完全同一套
   *   `backendTierRank(split, false, …)`（`false` = 锁定态）判「该号是否可用」，
   *   可用才把它**实际能烧的短临积分**加进来。
   *
   * ## 长期二档为什么也要加
   *
   * 用户定案「`longTermFloor > 0` 时锁定只锁长期一档 + 永久，**长期二档仍可用**」
   * ⇒ 那部分在锁定态是**真能烧的**。漏了它，一个「锁了长期但留有少量长期」的号
   * 会被算成可用 0，而实际它能继续工作 —— 又是同一个「数字骗人」。
   *
   * ⚠️ **零回归**：`longTermFloor` 缺省 0 时「长期二档」不存在（`0 < 长期 ≤ 0` 恒假）
   *    ⇒ 且三个阈值全 0 时档位判据与加八档之前逐字节等价（全 `> 0`）。
   */
  const imminentFloor = Number.isFinite(opts.imminentFloor) ? opts.imminentFloor : 0;
  const expiringFloor = Number.isFinite(opts.expiringFloor) ? opts.expiringFloor : 0;
  const longTermFloor = Number.isFinite(opts.longTermFloor) ? opts.longTermFloor : 0;
  let total = 0;
  let seen = false;
  for (const row of rows) {
    const packages = row?.balance?.packages;
    if (!Array.isArray(packages)) continue;
    // 配额单位没有「积分」概念（是并行百分比）⇒ 整条不适用
    const unit = packages.find((pkg) => pkg && pkg.unit)?.unit;
    if (unit === QUOTA_UNIT) return null;
    const split = splitCreditsByExpiry(packages, opts.windowDays, undefined, opts.imminentDays);
    if (split == null) continue;
    seen = true;
    /**
     * ★★★ **判「短临可用」走扁平档（与 D5 的既有判据逐字节相同）。**
     *
     * ⚠️ **刻意不用 `backendTierRank`**：它会把「临期 5 / 阈值 20」判成
     * 临期**二档**（可用），而扁平 `backendOrderTier` 判成 `none`（锁定态不可用）。
     * 这条腿上沿用扁平口径的理由是**与下游实际选号同源** ——
     * `src/buddy-balance-selector.ts` 的 `cachedTierOf` / `classify` / `tierNow`
     * 三处统一用扁平档（那里的长注释写明：改用元组会让落盘快照与 S6 现算分叉）。
     * ⇒ 若这里改用元组，徽标会显示「可用 5」，而选号层跳过该号 = **数字骗人**。
     *
     * ⚠️ 与 `buddyBalanceTier` 的 `> floor` **同判**：低于阈值的不计入。
     * ⚠️ **只是「不计入可用」，不是「消灭积分」**（用户第 6 条定案）——
     *   那些积分仍在 `expirySplitParts` 的金额展示里。
     */
    const usableShort = backendOrderTier(split, false, imminentFloor, expiringFloor) !== CREDIT_ORDER_TIER.none;
    /**
     * ★★★ **临期二档 / 短期二档也是「扁平档看不见、八档却可用」的额度**（2026-11-29 审核修）。
     *
     * ## ⚠️ 这是一个真实的判断标准自相矛盾（同一个函数里两种语义）
     *
     * `usableShort` 用的是**扁平** `backendOrderTier`（链式降级）⇒ 它把
     * 「临期 5 / 阈值 20」判成 `perm`→**锁定态 `none`** ⇒ 那 5 点**不计入**。
     * 而选号层的锁定门用的是**元组** `buddyTierRank` ⇒ 判成临期二档 `[0,1]`、
     * **会真的烧掉那 5 点**。
     *
     * | 号 | 八档档位（阈值 20）| 锁定态实际 | 修前累加 | 本实现 |
     * |---|---|---|---|---|
     * | 临期 5 / 长期 800 | 临期二档 `[0,1]` = 可用 | 能烧那 5 点 | **0** 🚨 | 5 ✅ |
     *
     * ⇒ 徽标写「可用 0」，请求却发出去了 —— 正是 D5 当初要消灭的「数字骗人」，
     *   只是方向从「多算」变成「少算」。
     *
     * ## 修法：二档的可用性一律走**元组**（与选号层同源）
     *
     * ⚠️ 但**不能整个换掉** `usableShort`：它还要判「窗口内总共有多少」，
     * 而扁平档在那里是对的（S6 落盘快照 / `tierNow` 都用扁平，见上方长注释）。
     * ⇒ 保留 `usableShort` 判「该号是否可用」，另加 `tierRank` 判「二档额度」。
     */
    const tierRank = backendTierRank(split, false, imminentFloor, expiringFloor, longTermFloor);
    const rankUsable = backendTierRankIsUsable(tierRank);
    if (!usableShort && !rankUsable) continue;
    // ⚠️ 只累加「短期 + 临期」：不含长期一档、不含永久、不含已过期
    if (usableShort || rankUsable) total += positiveAmount(split.shortTerm) + positiveAmount(split.imminent);
    /**
     * ⚠️ 长期二档（`0 < 长期 ≤ longTermFloor`）：锁定态仍可用 ⇒ 计入。
     * 走元组判（`[2,1]`），与上面 `rankUsable` 同一口径。
     */
    const longTerm = positiveAmount(split.longTerm);
    if (tierRank[0] === CREDIT_ORDER_TIER.permanent && tierRank[1] === 1) total += longTerm;
  }
  return seen ? total : null;
}

/** 把任意值归一成安全正数（`NaN` / 负数 / 非数字 ⇒ 0）。 */
function positiveAmount(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function backendOrderTierIsUsable(tier) {
  return tier !== CREDIT_ORDER_TIER.none;
}

/**
 * 后端口径的档位判定（导出**仅为单测**能直接断言「锁定门在永久判定之前」这一格 ——
 * 该不变式无法通过排序结果观察到：把锁定门挪到永久判定之后，排序结果恰好相同）。
 *
 * ★★★ **积分下限**（2026-11-27 用户需求，与后端 `buddyBalanceTier` 同源）：
 *
 * 判据从 `> 0` 变成 `> floor`。用户要的是「临期低于 20 就不再算临期，
 * 归入短期…… 让一个帐号**提前切换**，防止它的短期积分被使用」。
 *
 * ⚠️⚠️ **`>` 不是 `>=`**：`floor` 缺省 0 时 `remaining > 0` 正是改动前语义
 *（零回归）。写成 `>=` 会让「剩余恰好 0」也算该档，与现状分叉。
 * ⚠️ **两个 floor 都是可选参数**（缺省 0）：不传的调用点行为**逐字节不变** ——
 *   本文件另有 20+ 处调用 `backendOrderTier(split, true/false)`，加必填参数
 *   会一次性打穿它们。
 * ⚠️ **锁定永久时降级到 `none`**：两条 floor 判据都在锁定门之前 ⇒
 *   临期低 → 短期低 → **none**（不去烧永久），与后端同序。
 */
export function backendOrderTier(split, allowPermanent, imminentFloor = 0, expiringFloor = 0, longTermFloor = 0) {
  /**
   * ★★★ **八档改造后本函数仍是「四档扁平视图」，刻意*不*委托给 {@link backendTierRank}**
   *（2026-11-29，`credit-floor-parity.spec.ts` 逐格钉住）。
   *
   * ## 后端的两个判定函数对同一输入**故意不同**
   *
   * | 场景（临期 5 / 阈值 20）| `buddyBalanceTier`（本函数的镜像）| `buddyTierRank[0]` |
   * |---|---|---|
   * | 结果 | `expiring(1)`（链式降级到短期）| **`imminent(0)`**（临期二档）|
   *
   * 两个都在生产上承重、且**不能合并**：
   *
   * | 腿 | 用哪个 | 为什么 |
   * |---|---|---|
   * | **排序 / 分档**（`rankBuddyAccountsByBalance`）| 元组 | 要 `sub` 才能把一档排在二档之前 |
   * | **可用性 / 落盘快照 / S6**（`cachedTierOf` / `entry.tier` / `tierNow`）| **扁平** | 落盘类型 `RotationStartTier` 只有三种、没有子档 |
   *
   * ## ⚠️ 为什么扁平那条腿**不能用元组代替**
   *
   * 除「快照必须逐字节一致」外，扁平口径还承载用户 2026-11-27 的定案
   * 「**降级只改排队顺序**」的**判断**部分：一个临期只剩 2 点的号，即便排在
   * 「临期二档」，也不该被当成「能撑一次请求」⇒ 链式降级后落 `permanent`/`none`。
   * 这正是 `credit-floor-pure.js` 的 `expiringUsableOf`（下拉框灰不灰）所依赖的语义。
   *
   * ## 那第 5 个参数为什么还要有
   *
   * 后端 `BuddyTierOptions` 有 `longTermFloor`，但 `buddyBalanceTier` **不读它**
   *（八档细分不在扁平这条腿上）。这里保持同样形态：**接受但不用**，
   * 让调用点可以无差别地一次把三个阈值都传下来 —— 若这里也判长期二档，
   * 扁平档位就会与后端扁平档位分叉。
   */
  if (split == null) return CREDIT_ORDER_TIER.none;
  const positive = (v) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);
  /** ⚠️ 与后端 `positiveOrZero(options.imminentFloor)` 同款：非法值归 0 = 关闭。 */
  const floor = (v) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);
  /**
   * ⚠️⚠️ **短期档必须判「纯短期量」，不能判母量 `expiring`**
   *（2026-11-27 用户需求修正 —— 与后端 `buddyBalanceTier` **逐字同源**）。
   *
   * ## 用户原话
   *
   * > 「临期低于 20 就不再算临期了，归入短期；**短期低于 30 就不算短期了，
   * >   自动归入长期**」
   *
   * ## 缺陷（实测）
   *
   * 前端 `splitCreditsByExpiry` 的 `expiring` 也是**母量**（= `imminent + shortTerm`）。
   * 用它做判据 ⇒ 只要还有一点临期，母量就被抬高：
   *
   * | 号 | 母量 `expiring` | 纯短期 `shortTerm` | 阈值 30 时正确结果 |
   * |---|---|---|---|
   * | 临期 5 / 纯短期 28 | **33** | **28** | 28 < 30 ⇒ **归入长期** |
   * | 用母量判 | `33 > 30` ✅ | — | 仍算短期 🚨 **与用户要求相反** |
   *
   * ## ⚠️ 为什么不用 `split.shortTerm`
   *
   * 前端**有** `shortTerm`，但**后端没有**。若前端用 `shortTerm`、后端用
   * `expiring - imminent`，两者在数值上等价、但**实现不同**
   * ⇒ 将来任何一边改了 `split` 的形状就会静默漂移。
   * ⇒ **两边都写 `expiring - imminent`**（同一条式子的两种语言写法）。
   */
  const imminent = positive(split.imminent);
  const pureShortTerm = Math.max(0, positive(split.expiring) - imminent);
  if (imminent > floor(imminentFloor)) return CREDIT_ORDER_TIER.imminent;
  if (pureShortTerm > floor(expiringFloor)) return CREDIT_ORDER_TIER.expiring;
  // ⚠️ 锁定门必须在长期/永久判定之前（与后端 buddyBalanceTier 同序）
  if (allowPermanent === false) return CREDIT_ORDER_TIER.none;
  // ⚠️ longTerm 并入 permanent：后端扁平口径把「≥15 天」与「无日期」都算 permanent
  if (positive(split.permanent) > 0 || positive(split.longTerm) > 0) return CREDIT_ORDER_TIER.permanent;
  return CREDIT_ORDER_TIER.none;
}

/**
 * ★★★ **八档排序键**：`[tier, sub]`，与后端 `buddyTierRank` **逐格同源**
 *（`src/buddy-balance-rank.ts`，2026-11-29 用户定案）。
 *
 * ## 为什么是元组而不是把 `CREDIT_ORDER_TIER` 扩到 0~7
 *
 * 枚举值**一个都不改**（仍是 0/1/2/3）⇒ 本文件与 `usage-badge.js` 里
 * 每一处 `=== CREDIT_ORDER_TIER.xxx` 的语义全部不变，`none` 恒为 3。
 * 新档位只通过 `sub` 参与**排序**，不参与任何「是不是某档」的等值判断。
 *
 * ## 八档（判定顺序**不许改**，改一格就与选号分叉）
 *
 * | 优先级 | 档位 | 判定 | `[tier, sub]` |
 * |---|---|---|---|
 * | 1 | 临期一档 | 临期 > `imminentFloor` | `[0, 0]` |
 * | 2 | 临期二档 | `0 < 临期 ≤ imminentFloor` | `[0, 1]` |
 * | 3 | 短期一档 | 纯短期 > `expiringFloor` | `[1, 0]` |
 * | 4 | 短期二档 | `0 < 纯短期 ≤ expiringFloor` | `[1, 1]` |
 * | 5 | 长期一档 | 长期 > `longTermFloor` | `[2, 0]` |
 * | 6 | 长期二档 | `0 < 长期 ≤ longTermFloor` | `[2, 1]` |
 * | 7 | 永久 | 无到期日期 | `[2, 2]` |
 * | 8 | none | 无余额 / 查不到 | `[3, 0]` |
 *
 * ## ⚠️⚠️ 三处**极易写错**、且每一处都会让弹窗与选号分叉的格
 *
 * 1. **长期二档在锁定门之前判**。用户定案「`longTermFloor > 0` 时锁定只锁
 *    长期一档（> 阈值）+ 永久，**长期二档仍可用**」⇒ 把它写在 `locked` 之后
 *    就会让锁定态下那批额度凭空消失（面板显示不可用、后端判可用）。
 * 2. **先判「一档」（超过阈值）再判「二档」**。顺序反了的话「充足」的号会先命中
 *    二档 —— 排序结果整体倒过来。
 * 3. **纯短期 = `expiring - imminent`**，不是 `split.shortTerm`（后端没有该字段，
 *    两边都写减法才能保证「同一条式子的两种语言写法」而不是两份判据）。
 *
 * ## 为什么判「纯短期」而不是母量 `expiring`（2026-11-27 真缺陷，别再改回去）
 *
 * `expiring = imminent + shortTerm`（母量）。用它判短期档 ⇒ 只要还有一点临期，
 * 母量就被抬高，阈值失效：
 *
 * | 号 | 母量 | 纯短期 | 阈值 30 时用户要的结果 |
 * |---|---|---|---|
 * | 临期 5 / 纯短期 28 | **33** | **28** | 28 < 30 ⇒ 归入长期 |
 * | 用母量判 | `33 > 30` ✅ | — | 仍算短期 🚨 **与用户要求相反** |
 *
 * ⚠️ 当时的动机是「改成 `split.shortTerm`」，但**后端没有该字段** ⇒ 两边会分叉。
 *    正确做法是**两边都写减法**（那次 `#181` 就是这样同时改两侧的）。
 *    ⇒ 留给后人：想让两侧一致，**必须同时改**，只改前端一定分叉。
 *
 * ## 零回归
 *
 * 三个阈值全缺省 0 时：`0 < x ≤ 0` 恒假 ⇒ 二档全不存在，
 * 于是「临期 > 0 ⇒ `[0,0]`、短期 > 0 ⇒ `[1,0]`、长期 > 0 ⇒ `[2,0]`、永久 `[2,2]`」
 * —— 与加八档之前的四档优先级**逐格相同**。
 *
 * @param split - 已分桶的 `splitCreditsByExpiry` 结果（`null` ⇒ `[3, 0]`）
 * @param allowPermanent - `false` = 锁定长期积分（`buddyBalanceTier` 的锁定门同义）
 * @param imminentFloor - 临期阈值；`0` = 不区分一/二档
 * @param expiringFloor - 短期阈值；同上
 * @param longTermFloor - 长期阈值；**同时决定锁定粒度**（见上）
 * @returns 可直接做字典序比较的 `[tier, sub]`
 */
export function backendTierRank(
  split,
  allowPermanent,
  imminentFloor = 0,
  expiringFloor = 0,
  longTermFloor = 0,
) {
  /** 与后端 `positiveOrZero` 同款：`NaN` / 负数 / 非数字一律归 0（= 关闭该档）。 */
  const positive = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
  const floorOf = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
  if (split == null) return [CREDIT_ORDER_TIER.none, 0];
  const imminent = positive(split.imminent);
  const pureShortTerm = Math.max(0, positive(split.expiring) - imminent);
  const longTerm = positive(split.longTerm);
  const permanent = positive(split.permanent);
  const iFloor = floorOf(imminentFloor);
  const eFloor = floorOf(expiringFloor);
  const lFloor = floorOf(longTermFloor);
  /**
   * ⚠️ 前四档**必须在锁定门之前**：临期与短期都会作废，锁长期积分时仍应先用掉它们。
   * 这与 `buddyBalanceTier` 的既有顺序一致（本仓最不能回归的一格）。
   */
  if (imminent > iFloor) return [CREDIT_ORDER_TIER.imminent, 0];
  if (imminent > 0) return [CREDIT_ORDER_TIER.imminent, 1];
  if (pureShortTerm > eFloor) return [CREDIT_ORDER_TIER.expiring, 0];
  if (pureShortTerm > 0) return [CREDIT_ORDER_TIER.expiring, 1];
  /**
   * ★ **长期二档 —— 刻意放在锁定门之前**（用户定案，见头注释第 1 条）。
   * 阈值 0 时 `0 < 长期 ≤ 0` 恒假 ⇒ 该档不存在 ⇒ 锁定态照旧锁全部长期。
   */
  if (longTerm > 0 && longTerm <= lFloor) return [CREDIT_ORDER_TIER.permanent, 1];
  if (allowPermanent === false) return [CREDIT_ORDER_TIER.none, 0];
  if (longTerm > lFloor) return [CREDIT_ORDER_TIER.permanent, 0];
  if (longTerm > 0) return [CREDIT_ORDER_TIER.permanent, 1];
  if (permanent > 0) return [CREDIT_ORDER_TIER.permanent, 2];
  return [CREDIT_ORDER_TIER.none, 0];
}

/**
 * 比较两个八档排序键（字典序），与后端 `compareBuddyTierRank` 同源。
 *
 * ⚠️ **不要用 `a - b` 直接比较元组**（`[0,1] - [0,1]` 是 `NaN`）——
 * 那会让 `sort` 的比较器恒返回 `NaN`，排序结果退化成引擎实现细节。
 */
export function compareTierRank(a, b) {
  return (a[0] - b[0]) || (a[1] - b[1]);
}

/** 八档键是否「可用」（`tier === none` 即不可用；`sub` 不参与）。 */
export function backendTierRankIsUsable(rank) {
  return Array.isArray(rank) && rank[0] !== CREDIT_ORDER_TIER.none;
}

/**
 * ★ **当前排序的短标签**（显示在「帐号总数：N 个」后面，2026-11-18）。
 *
 * 用户要求「在帐号总数后面加一个当前排序的说明」—— 用 4 字短标签，
 * 因为节标题一行还要放「可用/总」两组数字，长句放不下。
 *
 * | 状态 | 标签 |
 * |---|---|
 * | 严格手动顺序 | `手动顺序` |
 * | 设了轮换起点 | `起点优先` |
 * | 默认 | `临期优先` |
 *
 * ⚠️ 严格手动顺序**优先于**起点：后端 `rankBuddyAccountsByManualOrder` 里
 *    档位只当可用性判据，起点旋转仍在其后 ⇒ 两者同时开启时，
 *    「手动顺序」才是决定先后主因，起点只是把某一段绕到前面。
 */
/**
 * ★★ **轮换起点的档位提示**（用户 2026-11-18 要求）。
 *
 * ## 为什么需要它
 *
 * S2 语义下，起点会被**提升到最前**、先烧它自己那一档的积分。
 * 若起点不是临期档，就意味着**临期积分要排在它后面** —— 这个后果必须让用户知道，
 * 否则他会以为「设了起点 = 什么都没变」。
 *
 * ## 三种情况
 *
 * | 起点档位 | 是否提示 | 原因 |
 * |---|---|---|
 * | 临期 | **不提示** | 它本来就是默认首选，不改变任何策略 |
 * | 短期 | 提示 | 会先烧短期，临期稍后才轮到 |
 * | 永久（含长期）| 提示 | 会先烧长期/永久（未锁定时才可选它）|
 *
 * ## ★ 八档之后可以传元组（2026-11-29）
 *
 * 接受 `[tier, sub]`（`backendTierRank` 的返回）或**扁平档位**（老调用形态）。
 *
 * ⚠️ 为什么两者都要收：扁平档位是**落盘快照**用的编码（`RotationStartTier` 只有三种、
 *   没有子档），而提示属于**展示**，应当说清「它已是二档（额度不足阈值）——
 *   再烧完就降档」，否则用户看到「起点是短期档」却不知道它已经快被降级。
 *   只收扁平会丢掉这条信息，只收元组会打穿既有调用点。
 *
 * ⚠️⚠️ **扁平入参必须原样走旧文案**（逐字节不变）：它是「不知道子档」的调用方，
 *   此时凭空说「长期」或「已是二档」都是**编造** —— 而这条提示的整个存在理由
 *   就是「不得说谎」。子档信息只能来自元组。
 *
 * @param tierOrRank - 档位数字，或 `[tier, sub]` 元组；`null` = 无法判定
 * @returns 提示文案；`null` = 不该渲染提示
 */
export function rotationStartHint(tierOrRank) {
  const isRank = Array.isArray(tierOrRank);
  const tier = isRank ? tierOrRank[0] : tierOrRank;
  if (!Number.isFinite(tier)) return null;
  // 临期档 = 默认首选 ⇒ 无提示
  if (tier === CREDIT_ORDER_TIER.imminent) return null;
  if (tier === CREDIT_ORDER_TIER.expiring) {
    if (!isRank) return '⚠️ 起点是「短期」档：先烧它的短期积分，其他账号的临期仍优先';
    return `⚠️ 起点是「短期」档：先烧它的短期积分，其他账号的临期仍优先${tierOrRank[1] === 1 ? LOW_TIER_SUFFIX : ''}`;
  }
  if (tier === CREDIT_ORDER_TIER.permanent) {
    if (!isRank) return '⚠️ 起点是「永久」档：先烧它的永久积分，其他账号的临期仍优先';
    /**
     * ⚠️ 元组入参下文案必须区分「长期 / 永久」：八档把长期并进 `tier = 2`，
     * 若一律说「永久」，一个「长期 500」的起点会被描述成永久积分 ——
     * 与本仓「文案不得说谎」的红线冲突（用户会据此判断该不该选这个起点）。
     */
    const kind = tierOrRank[1] === 2 ? '永久' : '长期';
    return `⚠️ 起点是「${kind}」档：先烧它的${kind}积分，其他账号的临期仍优先${tierOrRank[1] === 1 ? LOW_TIER_SUFFIX : ''}`;
  }
  // none 档（不可用）—— 下拉框已禁用，理论上选不到；万一选到也不提示
  return null;
}

/**
 * ★★★ **落盘档位名 → 八档排序键 `[tier, sub]`**（2026-11-30）。
 *
 * 与后端 `jet-hub-store.ts` 的 `rotationStartTierRank` **逐格同构**
 *（`rotation-parity.spec.ts` 会跨侧对拍）。
 *
 * ## 为什么需要它
 *
 * 判据从「等值」改成了「**优先级变差**」（用户三次确认的规则）：
 *
 * ```
 * rank(现在) <= rank(选定时)  ⇒ 起点占首位
 * rank(现在)  > rank(选定时)  ⇒ 交出首位
 * ```
 *
 * ⇒ 必须把**字符串**快照折算成可比大小的元组。
 *
 * ## ⚠️ 老值按「一档」解释（向后兼容）
 *
 * | 旧值（≤2026-11-29）| 读作 |
 * |---|---|
 * | `'imminent'` | `[0,0]`（临期一档，宽松）|
 * | `'expiring'` | `[1,0]` |
 * | `'permanent'` | `[2,2]`（真永久）|
 *
 * 宽松方向的后果：老用户若起点现在是二档 ⇒ 判成「变差」⇒ 交出首位。
 * **那正是新规则期望的行为**，且只影响一次（之后写入的就是精确值）。
 *
 * @param {string|undefined} tier
 * @returns {[number, number]|undefined} 元组；非法值 `undefined`
 */
export function rotationStartTierRank(tier) {
  if (typeof tier !== 'string' || tier.length === 0) return undefined;
  switch (tier) {
    case 'imminent1': case 'imminent': return [CREDIT_ORDER_TIER.imminent, 0];
    case 'imminent2': return [CREDIT_ORDER_TIER.imminent, 1];
    case 'expiring1': case 'expiring': return [CREDIT_ORDER_TIER.expiring, 0];
    case 'expiring2': return [CREDIT_ORDER_TIER.expiring, 1];
    case 'permanent1': return [CREDIT_ORDER_TIER.permanent, 0];
    case 'permanent2': return [CREDIT_ORDER_TIER.permanent, 1];
    case 'permanent': return [CREDIT_ORDER_TIER.permanent, 2];
    default: return undefined;
  }
}

/**
 * 「已是二档」的补充说明（起点提示用）。
 *
 * ⚠️ 单独抽成常量而不是内联两遍：这句话出现在短期/长期两条分支里，
 * 两处各写一遍必然漂移（本仓「同一语义不得两套」）。
 */
const LOW_TIER_SUFFIX = '（当前已是二档：剩余不足阈值，再烧完就会降档）';

/**
 * ★★★ **轮换起点当前的「降档」状态提示**（S6，2026-11-20）。
 *
 * ## 为什么需要它（用户要求「有必要说明的地方加 tooltip」）
 *
 * S6 之后起点的行为是**两段式**的，用户不看说明很难理解：
 *
 * | 阶段 | 行为 |
 * |---|---|
 * | 起点**还有**选定那一档的积分 | 起点绝对第一（先烧它的） |
 * | 那一档**已烧完** | 起点交出首位，回到「从起点往后数」的档位循环 |
 *
 * 用户看到的现象是「我的起点突然不排第一了」—— 若不解释，会被当成 bug
 *（本仓已有过「用户把正确行为当缺陷报障」的先例）。
 *
 * @param selectionTier - 选定起点时的档位（`account.getRotation` 的 `tierAtSelection`）
 * @param currentTierOrRank - 起点**此刻**的档位：`CREDIT_ORDER_TIER.*` 或 `[tier, sub]` 元组
 * @returns 提示文案；`null` = 不需要提示（还在原档 / 无快照 / 无起点）
 *
 * ## 三种返回
 *
 * 1. **`null`**：无快照（老数据）、或在原档 ⇒ 不打扰用户；
 * 2. **降档提示**：明确说「已交回队列」+ 下一个是谁，避免被当成 bug；
 * 3. **升档提示**：用户又充了积分（罕见）⇒ 说明会重新优先消耗。
 *
 * ⚠️⚠️ **必须收元组**（2026-11-29 八档）：本函数的调用方传的是
 *   `creditRowTierOf(...)` 的返回值，而那个已经改成 `[tier, sub]`。
 *   若仍写 `Number.isFinite(currentTier)`，数组恒为 `false` ⇒ **恒返回 `null`**
 *   ⇒ 降档提示整条消失（不报错，用户只会觉得「起点突然不排第一却没人解释」）。
 */
export function rotationTierShiftHint(selectionTier, currentTierOrRank) {
  if (typeof selectionTier !== 'string' || selectionTier.length === 0) return null;
  /** 归一化只此一处：元组取 `tier[0]`，扁平值原样 —— 两者走同一条文案。 */
  const currentTier = Array.isArray(currentTierOrRank) ? currentTierOrRank[0] : currentTierOrRank;
  if (!Number.isFinite(currentTier)) return null;
  const labelOf = (t) => {
    if (t === 'imminent') return '临期';
    if (t === 'expiring') return '短期';
    if (t === 'permanent') return '永久';
    return '不可用';
  };
  const nowTier = currentTier === CREDIT_ORDER_TIER.imminent
    ? 'imminent'
    : currentTier === CREDIT_ORDER_TIER.expiring
      ? 'expiring'
      : currentTier === CREDIT_ORDER_TIER.permanent
        ? 'permanent'
        : 'none';
  /**
   * ★★★ **判据 = 优先级是否变差**（2026-11-30，用户三次确认的规则）
   *
   * ```
   * rank(现在) <= rank(选定时)  ⇒ 仍占首位
   * rank(现在)  > rank(选定时)  ⇒ 已交出首位
   * ```
   *
   * ⚠️ 旧实现判「**精确不等**」⇒ 升档（用户充值了）也提示「已交回队列」，
   *   而 2026-11-30 起升档起点**仍占首位** ⇒ 文案必须跟着改，否则又说谎。
   *
   * 用户原话：「**如果优先级变好，则还占首位**」。
   */
  const selRank = rotationStartTierRank(selectionTier);
  if (selRank === undefined) return null;
  /**
   * ⚠️ **老值 `'permanent'` 归一成 `[2,0]`**（不是 `[2,2]`）。
   *
   * ## 为什么（真 bug，实测抓到）
   *
   * 扁平档时代「长期/永久」只有 `permanent` 一个值，调用方传的 `currentTier`
   * 也是扁平 `2` ⇒ `nowSub` 恒 0。若把老快照映射成 `[2,2]`，
   * 则「扁平 2（sub=0） vs 老快照 [2,2]」会被判成「**变好**」⇒
   * **凭空冒出一条「优先级更高」提示**（档位其实没变）。
   *
   * ⇒ `'permanent'` 按**大类**对齐到 `[2,0]`；精确的永久用 `'permanent2'` 表达。
   */
  const selNorm = selRank[0] === CREDIT_ORDER_TIER.permanent && selectionTier === 'permanent'
    ? [CREDIT_ORDER_TIER.permanent, 0]
    : selRank;
  const nowSub = Array.isArray(currentTierOrRank) ? currentTierOrRank[1] : 0;
  const nowRank = [currentTier, nowSub];
  const worse = nowRank[0] > selNorm[0] || (nowRank[0] === selNorm[0] && nowRank[1] > selNorm[1]);
  const better = nowRank[0] < selNorm[0] || (nowRank[0] === selNorm[0] && nowRank[1] < selNorm[1]);
  if (!worse && !better) return null;
  /**
   * ★ **子档名**（一档/二档/永久）。
   *
   * ⚠️ `'permanent'` 这个**老值**要特别处理：它既是「长期/永久」的**大类名**
   *（扁平档时代只有这一个值），也可能是八档里的 `[2,2]`「真永久」。
   *
   * ⇒ 判等时按**大类**比（见下面的 `nowSub` 归一），文案也统一说「永久」——
   *   否则一个扁平入参 `2` + 老快照 `'permanent'` 会被判成「永久一档 ⇒ 永久」，
   *   凭空冒出一条提示（真 bug，实测抓到）。
   */
  const subLabelOf = (tier, sub) => {
    if (tier === 'none') return '不可用';
    if (tier === 'permanent' && (sub === 2 || sub === 0)) return '永久';
    return `${labelOf(tier)}${sub === 1 ? '二档' : '一档'}`;
  };
  const from = subLabelOf(selectionTier.replace(/\d$/, ''), /2$/.test(selectionTier) ? 1 : 0);
  const to = subLabelOf(nowTier, nowSub);
  if (worse) {
    /**
     * 降档：起点那一档烧完了。
     *
     * ⚠️⚠️ **必须压成一行**（2026-11-21 用户要求）。
     *
     * 用户原话：「降档的提示信息也只需要一行就行，不要两行，太占用空间，
     * 你可以使用 tooltip 增加更详细说明」。
     *
     * 旧文案折成两行（面板里占 2 行 + 另一条「起点是 X 档」提示 = 3 行）：
     *
     * ```
     * ℹ️ 起点的「临期」积分已用完（现剩「短期」）⇒ 已交回轮换队列：
     *    先按档位轮流消耗其他账号，绕一圈后才轮到它
     * ```
     *
     * ⇒ 新文案只保留**三个关键事实**（哪档用完 / 现剩哪档 / 已交回队列），
     * 完整规则移进 `title`（见 `usage-badge.js` 的渲染处）。
     *
     * ⚠️ 不要为了「一行」删掉「已交回队列」—— 那是用户最需要知道的事实
     *（不解释会被当成 bug，本仓有用户把正确行为当缺陷报障的先例）。
     */
    return `ℹ️ 起点「${from}」已用完，现剩「${to}」⇒ 已位于该档循环起点`;
  }
  /**
   * 升档（用户又充了积分）。
   *
   * ⚠️⚠️ **文案曾经说谎**（PR #136 合并前审计 P2，2026-11-21）。
   *
   * 旧文案写「⇒ **重新优先消耗它**」，而真正的判据是 `tierStillHeld`
   * （`buddy-balance-rank.ts` / 本文件 `:1390` 两处**逐字同形**）：
   *
   * ```js
   * const tierStillHeld = tierAtSelection !== undefined && tierNow === tierAtSelection
   * if (!tierStillHeld) { …交出首位… }
   * ```
   *
   * 它是**精确等值**判据 —— 档位只要**变了**（升档也算）就交出首位。
   * ⇒ 升档后起点**也在队列里**，说「重新优先消耗它」是错的。
   *
   * 这条错得隐蔽：它是「升档」这条罕见路径上**唯一可见的文案**，
   * 而且与降档那条（「已交回队列」）**互相矛盾** —— 恰是本 PR 要消灭的那类矛盾，
   * 只是换了个方向。
   */
  return `ℹ️ 起点现升为「${to}」（原为「${from}」）⇒ 优先级更高，仍优先使用`;
}

/**
 * ★★ **临期括号里要不要显示金额**（2026-11-20 用户要求）。
 *
 * 用户原话：「如果临期积分只有一笔，则括号里面只显示时间即可」。
 *
 * ## 三种形态
 *
 * ```
 * 只有一笔 ⇒ 临471.27（52分钟）      ← 金额已在正文，括号里只留时间
 * 有多笔   ⇒ 临471.27（300 52分钟）  ← 300 = 最早那批的金额
 * 无日期   ⇒ 临3000                 ← 不产括号（不编造时间）
 * ```
 *
 * ## ⚠️ 判据用「差值 > 0.005」而不是 `===`
 *
 * 两个理由：
 * 1. `earliestAmount` 是**浮点累加**值（多个同刻到期的包相加），
 *    `===` 会因浮点误差把「其实只有一笔」误判成「有多笔」；
 * 2. 显示层统一格式到 **2 位小数**，两个数在该精度下相同就不该被用户看出差别
 *    ⇒ 0.005 正好是显示精度的一半。
 *
 * ⚠️ 与 `formatAmountShort` 的取舍无关：即使它把 471.27 显示成 `471.27`、
 *    把 471.2700001 也显示成 `471.27`，本判据仍认为「只有一笔」——
 *    两者一致，不会出现「正文与括号数字看起来相同却被判成多笔」。
 *
 * @param amount - 临期**总额**（`part.amount`）
 * @param earliestAmount - 最早那批的金额（`part.earliestAmount`）
 * @returns `true` = 最早那批只是**部分** ⇒ 括号里要带金额
 */
export function isEarliestPartial(amount, earliestAmount) {
  const total = Number(amount);
  const earliest = Number(earliestAmount);
  if (!Number.isFinite(total) || !Number.isFinite(earliest)) return false;
  // 只有一批时两者相等（允许浮点误差）⇒ 不是部分
  return total - earliest > 0.005;
}

export function creditOrderLabel(options = {}) {
  if (options.strictManualOrder === true) return '手动顺序';
  if (options.hasRotationStart === true) return '起点优先';
  /**
   * ⚠️⚠️ **无积分分档的渠道不能说「临期优先」**（2026-11-18 正向审计 P2-2）：
   * 配额单位（Gemini 的 `QUOTA_UNIT`）的行没有「积分到期」概念，分档恒为
   * `none`（见 `orderCreditRows` 里的 `tierOf`）⇒ 排序实际只按位次，
   * 而标签写「临期优先」是**假话**，tooltip 还会讲一套并不存在的三档。
   */
  if (options.hasTiered === false) return '按位次';
  return '临期优先';
}

/**
 * ★★ **当前排序的详细解释**（tooltip 用，2026-11-18）。
 *
 * 用户要求「同时使用 tooltip 展示更加详细的解释」。
 *
 * ⚠️ 文案必须**与后端 `rankBuddyAccountsByBalance` / `rankBuddyAccountsByManualOrder`
 *    的实际行为逐条对应** —— 这个 tooltip 是用户理解「下一发会用谁」的唯一入口，
 *    写错比不写更糟。
 * ⚠️ 多行用 `\n`（原生 title 支持换行），每行一个要点。
 */
export function describeCreditOrder(options = {}) {
  const lines = [];
  const windowDays = Number.isFinite(options.windowDays) ? options.windowDays : 15;
  const imminentDays = Number.isFinite(options.imminentDays) ? options.imminentDays : 5;
  if (options.strictManualOrder === true) {
    lines.push('当前：严格手动顺序');
    lines.push('按「位次」（你在面板里的拖拽顺序）排列，档位不决定先后。');
    lines.push('档位只决定「谁还可用」：不可用的账号仍排在最后。');
    lines.push('⚠️ 此模式下「临期优先」失效 —— 离到期最近的号不保证排在前面。');
  } else if (options.hasTiered === false) {
    /**
     * ⚠️ **无积分分档的渠道**（配额单位，例如 Gemini 的百分比窗口）：三档讨论
     * 对它根本不存在（`tierOf` 恒返回 `none`）⇒ 只讲实际发生的事。
     */
    lines.push('当前：按「位次」排列（本渠道没有积分到期分档）');
    lines.push('配额类渠道的每个窗口是并行百分比，没有「哪档先用完」的概念。');
    lines.push('不可用的账号（查询失败）仍排在最后。');
  } else {
    lines.push('当前：按积分档位排序（= 后端选号顺序）');
    /**
     * ⚠️ `imminentDays = 0` ⇒ 临期档被**关闭**（后端口径），此时不该出现
     * 「① 0 天内到期（临期）」这一行，也不能让 ② 的区间变成 `0~15`。
     */
    if (imminentDays > 0) {
      lines.push(`① ${imminentDays} 天内到期（临期）—— 最优先消耗`);
      lines.push(`② ${imminentDays}~${windowDays} 天内到期（短期）`);
    } else {
      lines.push(`① ${windowDays} 天内到期（临期档已关闭，全部并入短期）`);
    }
    lines.push(`③ ${windowDays} 天以上或无到期日（永久）`);
    lines.push('④ 不可用（无余额 / 查询失败）—— 排最后');
    lines.push('同一档内按「位次」排列，不按金额。');
    /**
     * ★★★ **阈值把每一档再切成「一档 / 二档」**（2026-11-29 八档）。
     *
     * ⚠️ 这段只在**真配了阈值**时才输出：没配阈值时不存在二档，
     *   凭空讲一套「一档/二档」会让用户去找一个并不存在的分界。
     *
     * ⚠️ 三行都是**结论**而不是规则复述：用户要的是「我配了 20 之后会发生什么」，
     *   所以每行都以「剩余 ≤ 阈值」开头、紧跟后果（降到哪一档、锁定还锁不锁）。
     */
    const floors = [
      Number.isFinite(options.imminentFloor) ? options.imminentFloor : 0,
      Number.isFinite(options.expiringFloor) ? options.expiringFloor : 0,
      Number.isFinite(options.longTermFloor) ? options.longTermFloor : 0,
    ];
    if (floors.some((v) => v > 0)) {
      lines.push('');
      lines.push('阈值把每一档再细分为「一档 / 二档」（一档在前，二档在后）：');
      if (floors[0] > 0) {
        lines.push(`· 临期剩 > ${floors[0]} ⇒ 临期一档；剩 ≤ ${floors[0]} ⇒ 临期二档`);
      }
      if (floors[1] > 0) {
        lines.push(`· 纯短期剩 > ${floors[1]} ⇒ 短期一档；剩 ≤ ${floors[1]} ⇒ 短期二档`);
      }
      if (floors[2] > 0) {
        lines.push(`· 长期剩 > ${floors[2]} ⇒ 长期一档；剩 ≤ ${floors[2]} ⇒ 长期二档（锁定后仍可用）`);
      }
    }
  }
  if (options.hasRotationStart === true) {
    lines.push('');
    lines.push('已设轮换起点：起点及其之后的账号绕到最前面。');
  }
  if (options.locked === true) {
    lines.push('');
    lines.push('「锁定长期积分」已开启：只剩永久积分的账号视为不可用，排在最后。');
  }
  return lines.join('\n');
}

/**
 * 从 `account.getRotation` 的返回里取出「**全量启用账号的池序 id 列表**」。
 *
 * 这是 `orderCreditRows({ enabledAccountIds })` 的唯一生产来源 —— 抽成纯函数
 * 的理由见本文件头部（单测环境没有 `react`，`usage-badge.js` 不能被 import ⇒
 * 留在那边的逻辑只能做源码文本断言，而本仓已四次证明那类断言挡不住
 * 「留着但失效」）。
 *
 * ## 口径（必须与后端逐字节一致）
 *
 * 后端 `src/credential-resolver.ts`：
 * `pool.listAccountsByProvider(id).filter(a => a.enabled).map(a => a.id)`；
 * 本端点 `mine = all.filter(a => a.provider === ... && a.enabled !== false)`
 * —— 同一次池读、同序、同过滤（差异只有 `a.enabled` 与 `!== false` 对
 * `undefined` 的处理，而池 Schema 里 `enabled` 是带默认值的布尔 ⇒ 实际同集）。
 *
 * ⚠️ **不做去重**：池里 id 唯一，去重只会掩盖上游异常。
 * ⚠️ 形状防御：`rotationState` 可能是 `null`（还没读到）、`accounts` 可能非数组
 *    （老宿主 / RPC 超时后 `setRotationState(null)`）⇒ 一律返回 `[]`，
 *    调用方据此走「不传 `enabledAccountIds`」的原路径。
 *
 * @param rotationState - `{ accounts?: unknown } | null | undefined`
 * @returns 池序 id 列表；不可用时 `[]`
 */
export function rotationIdsOf(rotationState) {
  if (rotationState === null || typeof rotationState !== 'object') return [];
  const accounts = rotationState.accounts;
  if (!Array.isArray(accounts)) return [];
  const out = [];
  for (const entry of accounts) {
    if (entry === null || typeof entry !== 'object') continue;
    if (typeof entry.id === 'string' && entry.id.length > 0) out.push(entry.id);
  }
  return out;
}

/**
 * 由 `account.getRotation` 的返回构造 `orderCreditRows` 的**轮换相关选项**。
 *
 * ## 为什么必须抽出来（而不是在 `usage-badge.js` 里 spread 两个字段）
 *
 * 这两个字段决定「弹窗顺序 = 真实选号顺序」这条用户可见承诺是否成立：
 * | 字段 | 缺了会怎样 |
 * |---|---|
 * | `rotationStartId` | 起点完全失效，弹窗与选号都不旋转（功能消失）|
 * | `enabledAccountIds` | 起点设在「被封禁 / 被模型限流 / 余额读取失败」的号上时，弹窗按默认序显示而真实选号已从下一个可用号开始 |
 *
 * `usage-badge.js` 依赖宿主注入的 `react`（esbuild external，本仓 node_modules
 * 里没有）⇒ **无法在 vitest 里 import**，留在那里的逻辑只能做源码文本断言，
 * 而本仓已四次证明那类断言挡不住「留着但失效」（`if (false && …)`、调了但
 * 丢弃返回值、判据写进注释）。
 *
 * ## 不变量
 *
 * 1. **无起点 ⇒ 两个字段都不出现**（不是 `undefined`，是**不存在**）：
 *    `rotateRows` 只在 `rotationStartId` 非空时被调用，多传一个空串会让
 *    「没设起点」与「设了起点但值空」在日志里不可区分。
 * 2. **有起点但拿不到池序 ⇒ 只给 `rotationStartId`**：退回 PR #127 之前的行为
 *    （起点在候选里仍能旋转；不在候选里则原样），**不静默用默认序冒充**。
 *
 * @param rotationState - `account.getRotation` 的 `value`（或 `null`）
 * @returns 可直接 spread 进 `orderCreditRows` options 的对象
 */
export function rotationOrderOptionsOf(rotationState) {
  if (rotationState === null || typeof rotationState !== 'object') return {};
  /**
   * ★★★ **池序必须始终传入，不能只在设了起点时传**（2026-12-02 修）。
   *
   * ## 缺陷
   *
   * 原实现：`selected` 为空就直接 `return {}` ⇒ **不设起点时没有池序**。
   * 而 `orderCreditRows` 的最终 tiebreak 要用池位次对齐宿主的 `index`
   * （宿主输入数组就是池序）⇒ 缺池序就只能退回「输入数组下标」
   * ⇒ 29 个账号全同档时面板第一行 ≠ 实际会用谁（用户报障）。
   *
   * ⇒ 拆成两条**互不依赖**的输出：
   *
   * | 输出 | 何时给 | 用途 |
   * |---|---|---|
   * | `enabledAccountIds` | **只要拿得到池序就给** | tiebreak 基准（对齐宿主）|
   * | `rotationStartId` + `tierAtSelection` | 只在设了起点时给 | 驱动 `rotateRows` |
   *
   * ⚠️ 保持既有不变量：**没设起点时不得出现 `rotationStartId` 键**
   * （`rotateRows` 只在它非空时被调用；多传空串会让「没设」与「设了但空」
   * 在日志里不可区分）。
   */
  const ids = rotationIdsOf(rotationState);
  const selected = rotationState.selected;
  const hasStart = typeof selected === 'string' && selected.length > 0;
  /** 池序：无条件带上（它是 tiebreak 基准，与有没有起点无关）。 */
  const pool = ids.length === 0 ? {} : { enabledAccountIds: ids };
  if (!hasStart) return pool;
  /**
   * ★ **起点选定时的档位快照**（S6，2026-11-20）。
   *
   * ⚠️ 缺了它 ⇒ `rotateRows` 走 S5（起点绝对第一）⇒ **弹窗显示的选号顺序
   * 与真实选号分叉**：起点临期烧完后，服务端已交首位、弹窗仍把它排第一。
   * 这正是本仓「显示与行为分叉」的经典形态。
   *
   * `null` / 非字符串 = 老数据没有快照 ⇒ 不传（两端同时回落 S5，保持一致）。
   */
  const tier = typeof rotationState.tierAtSelection === 'string'
    ? { tierAtSelection: rotationState.tierAtSelection }
    : {};
  return { rotationStartId: selected, ...pool, ...tier };
}

/**
 * 构造 `orderCreditRows` 的**完整选项**（轮换 + 五个排序输入）。
 *
 * ## 为什么整段抽出来（2026-11-18 正向审计 P1-2 实测）
 *
 * 审计在 `usage-badge.js` 上做六个变异，**全部全绿**：
 * | 变异 | 后果 | 原有用例 |
 * |---|---|---|
 * | 删 `imminentDays` | 临期档退化成短期档 | 全绿 |
 * | `allowPermanent: true` 写死 | 「锁定永久」在弹窗里失效（但仍显示已锁定）| 全绿 |
 * | 删 `rotationStartId` | 轮换起点功能整体消失 | 全绿 |
 * | 删 `windowDays` | 短期/长期边界错位 | 全绿 |
 * | `strictManualOrder: false` 写死 | 「严格手动顺序」开关失效 | 全绿 |
 *
 * 根因：`usage-badge.js` 依赖宿主注入的 `react`（esbuild external，本仓
 * node_modules 里没有）⇒ **无法 import 进 vitest** ⇒ 这六个输入只能靠源码文本
 * 断言看守，而那类断言挡不住「留着但失效」（本仓已四次复发）。
 *
 * ⇒ 把**整个选项对象**搬进来，六个输入在行为级一次钉死；`usage-badge.js`
 *   只剩「传组件状态 + 调本函数 + spread」。
 *
 * ## 各输入的语义（每一条都对应一个真实报障或红线）
 *
 * - `strictManualOrder`：+`true` ⇒ 只按位次排（档位仅判可用性），与后端
 *   `rankBuddyAccountsByManualOrder` 同构；
 * - `allowPermanent`：`false`（= 用户开了「锁定永久积分」）⇒ 「只剩永久」的号
 *   落 `none` 沉底，与后端 `buddyBalanceTier(..., {allowPermanent:false})` 同义；
 * - `windowDays`/`imminentDays`：**必须与行内三档分色同一份**，否则同一行
 *   「排序用的档位」与「显示的分档」互相矛盾（同一行说两套话）；
 * - `now`：**现取**，分档是时间的函数，缓存会让已越线的包仍算旧档；
 * - `limit`/`expanded`：折叠逻辑（与本函数无关，只为一次构造完整 options）。
 *
 * ⚠️ `windowDays`/`imminentDays` 只在**有限数**时才进选项 —— 传 `undefined`
 *    给 `splitCreditsByExpiry` 与「不传」在它内部是同一个默认，但显式传会让
 *    「组件没算出来」与「算了但是 0」不可区分（`0` 是合法值：后端
 *    `src/buddy-balance-rank.ts` 明写「`imminentDays: 0` 可关掉临期档」）。
 *
 * @param input - 组件状态快照（见下方字段注释）
 * @returns 可直接传给 `orderCreditRows` 的 options
 */
export function creditOrderOptionsOf(input) {
  const source = input === null || typeof input !== 'object' ? {} : input;
  const limit = Number.isFinite(source.limit) ? source.limit : 0;
  const options = {
    limit,
    expanded: source.expanded === true,
    strictManualOrder: source.strictManualOrder === true,
    allowPermanent: source.locked !== true,
    now: Number.isFinite(source.now) ? source.now : Date.now(),
  };
  if (Number.isFinite(source.windowDays)) options.windowDays = source.windowDays;
  if (Number.isFinite(source.imminentDays)) options.imminentDays = source.imminentDays;
  /**
   * ★★★ **两个积分阈值也要透传**（2026-11-27 上游审计 D5）。
   *
   * 漏了它们的后果：`orderCreditRows` 的排序 / 分组仍按 `> 0` 判档
   * ⇒ **弹窗列表顺序与后端真实选号分叉**（用户看到「列表第 1 个」而请求发给第 3 个）。
   *
   * ⚠️ 用 `Number.isFinite` 而不是 `!== undefined`：与上面两行**同款**，
   *   并且挡掉 `NaN`（手改坏的数据不该把整列算成要降档）。
   */
  if (Number.isFinite(source.imminentFloor)) options.imminentFloor = source.imminentFloor;
  if (Number.isFinite(source.expiringFloor)) options.expiringFloor = source.expiringFloor;
  /**
   * ★★★ **长期阈值也要透传**（2026-11-29 八档）。
   *
   * ⚠️ 漏了它的后果与前两个不同、更隐蔽：它**同时**决定「长期一/二档的分界」
   * 与「锁定态下长期二档能不能用」。不透传 ⇒ 弹窗仍按「锁全部长期」排序，
   * 而后端已经放行长期二档 ⇒ 用户看到「列表说不可用」而请求真实发出去了。
   */
  if (Number.isFinite(source.longTermFloor)) options.longTermFloor = source.longTermFloor;
  /**
   * ★★★ **不可用账号集合**（2026-12-01）：账号受限 / 本模型限流的账号必须排末尾。
   *
   * ⚠️ 这里**只搬运、不判断**：真正的判据在 `usage-badge.js` 的 `reasonOf()`
   *   （它同时决定「（账号受限）」这行文案要不要渲染）——
   *   两处共用同一个函数，才不会出现「显示不可用但排在前面」的分叉。
   */
  if (source.unavailableIds instanceof Set) options.unavailableIds = source.unavailableIds;
  else if (Array.isArray(source.unavailableIds)) options.unavailableIds = new Set(source.unavailableIds);
  /**
   * ★★★ **不可用原因映射**（2026-12-01 用户新需求：「帐号不可用也要区分原因」）。
   *
   * `Map<accountId, reason>`，reason ∈ `'rate-limited' | 'no-expiring' | 'policy-blocked'`。
   *
   * 排序据此把不可用段拆成**三组**（用户定案顺序）：
   *
   * | 组 | 原因 | 依据 |
   * |---|---|---|
   * | 1 | `rate-limited` | 有明确解禁时刻，**等就行** |
   * | 2 | `no-expiring` | 解除锁定 / 充值即恢复 |
   * | 3 | `policy-blocked` | 封禁标记，只能人工处理 |
   *
   * ⚠️ 同样**只搬运、不判断**：原因来自 `usage-badge.js` 的 `reasonOf()`，
   *   与渲染后缀用的是同一个函数（防分叉）。
   * ⚠️ 只给 `unavailableIds` 而不给 `unavailableReasons` ⇒ 全部归入第 3 组
   *   （`policy-blocked`），行为等价于「一个不可用段」= 旧行为。
   */
  if (source.unavailableReasons instanceof Map) options.unavailableReasons = source.unavailableReasons;
  /**
   * ★ **限流解禁时刻的读取器**（可选）：`(accountId) => number | undefined`。
   *
   * 供「限流组内按解禁时刻升序」使用。缺省时该组保持旋转后的相对顺序
   *（`rateLimitUntilOf` 恒 `Infinity` ⇒ 组内稳定）。
   */
  if (typeof source.rateLimitUntilOf === 'function') options.rateLimitUntilOf = source.rateLimitUntilOf;
  return { ...options, ...rotationOrderOptionsOf(source.rotationState) };
}

export function orderCreditRows(rows, options = {}) {
  const limit = Number.isFinite(options.limit) ? options.limit : 0;
  const copy = Array.isArray(rows) ? rows : [];
  /**
   * ## ★★ 排序口径（2026-11-18 重写：按**后端选号机制**排）
   *
   * 用户原话：「可以把模式 A 统一成按照积分行号机制排序吗？然后模式 B 在 A 的
   * 基础上更换轮换起点，这样的排序机制是不是会更好表达了后端排序要使用的帐号机制」
   *
   * ⇒ 现在列表顺序 = **后端真实的选号顺序**，用户一眼看出「下一发先用谁」。
   *
   * | 模式 | 条件 | 顺序 |
   * |---|---|---|
   * | 默认 | `strictManualOrder` 关闭 | **档位序**：临期 → 短期 → 永久 → 不可用；同档按位次 |
   * | 严格 | `strictManualOrder` 开启 | **只按位次**（= 用户拖拽序），档位仅判可用性（不可用沉底）|
   * | 起点 | 设了 `rotationStartId` | 在上面两种任一的基础上，**起点所在档位内循环**（S4）|
   *
   * ## ⚠️ 与旧实现（积分降序）的差别
   *
   * 旧实现按 `balance.total` 降序 —— 那**不代表先烧谁**：一个「总 9000 但全是永久」
   * 的号会排第一，而真正先烧的是下面某个「临期 44.87」的号 ⇒ 误导。
   *
   * ## 严格模式下为什么不再按档位排
   *
   * 后端的 `rankBuddyAccountsByManualOrder` 就是这么做的（档位只当可用性判据）。
   * 弹窗必须**逐字节反映后端**，否则用户看到「列表第 1 个」而实际请求发给第 3 个。
   *
   * ⚠️ **`none` 档永远沉底**（两种模式都如此）：它包含「查不到余额」与
   *    「锁定态下只剩永久」两类 —— 后者正是锁定要保护的对象，绝不能排前面。
   */
  const startId = options.rotationStartId;
  const allowPermanent = options.allowPermanent !== false;
  const strict = options.strictManualOrder === true;
  const windowDays = Number.isFinite(options.windowDays) ? options.windowDays : undefined;
  const imminentDays = Number.isFinite(options.imminentDays) ? options.imminentDays : undefined;
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  /**
   * ★★★ **两个积分阈值**（2026-11-27 上游审计 D5）。
   *
   * ⚠️ 缺了它们 ⇒ 弹窗的排序 / 分组都按 `> 0` 判档 ⇒
   *   **列表顺序与后端真实选号分叉**（用户看到「第 1 个」而请求发给第 3 个）。
   *   本函数头的注释早已写明「弹窗必须**逐字节反映后端**」—— 这就是它。

   * ⚠️ 缺省 `0`（= 关闭）⇒ 不配阈值时行为**逐字节不变**。
   */
  const imminentFloor = Number.isFinite(options.imminentFloor) ? options.imminentFloor : 0;
  const expiringFloor = Number.isFinite(options.expiringFloor) ? options.expiringFloor : 0;
  /**
   * ★★★ **长期阈值**（2026-11-29 八档）。缺省 `0` = 不区分长期一/二档，
   * 且锁定态照旧锁**全部**长期 + 永久 ⇒ 零回归。
   */
  const longTermFloor = Number.isFinite(options.longTermFloor) ? options.longTermFloor : 0;

  /**
   * 每行的八档排序键（复刻后端口径）。查不到余额 / 配额单位一律 `[none, 0]`。
   *
   * ⚠️⚠️ **必须用元组、不能用 `backendOrderTier`**（2026-11-29）：后者只回 `tier`，
   * 会把「临期一档 / 临期二档」压成同一个键 ⇒ 用户要的细分在同档内完全不生效，
   * 而排序结果看起来「只是没变化」，极难被当成缺陷发现。
   *
   * ⚠️ 只在**非严格模式的排序**里用。其余三处（严格模式、旋转锚点、分组）
   *    后端**刻意用扁平档** —— 见 `flatOf` / `flatGroupOf` 的注释，别「统一」。
   */
  const rankOf = (row) => {
    const packages = row?.balance?.packages;
    // ⚠️ 配额单位（Gemini）没有「积分档位」概念 ⇒ 一律按 none 处理（沉底）
    if (!Array.isArray(packages)) return [CREDIT_ORDER_TIER.none, 0];
    const unit = packages.find((pkg) => pkg && pkg.unit)?.unit;
    if (unit === QUOTA_UNIT) return [CREDIT_ORDER_TIER.none, 0];
    const split = splitCreditsByExpiry(packages, windowDays, now, imminentDays);
    return backendTierRank(split, allowPermanent, imminentFloor, expiringFloor, longTermFloor);
  };

  /**
   * ★★★ **扁平档（用户锁定口径）** —— 严格模式的「可用性」与旋转的「锚点」用它。
   *
   * ## ⚠️⚠️ 为什么这两处**不能**用八档元组（对拍实测，2026-11-29）
   *
   * 后端 `rankBuddyAccountsByManualOrder` 与 `rotateFromPreferred` 的锚点循环
   * 都写的是 `buddyTierUsable(buddyBalanceTier(...))` —— **扁平**。
   * 而扁平函数有**链式降级**：临期 5 / 阈值 20 ⇒ 降到 `expiring`；纯短期也不足
   * ⇒ 降到 `permanent` ⇒ 锁定态 `none`。元组函数则把它判成「临期二档（可用）」。
   *
   * 用元组替换任一处，弹窗就会与真实选号分叉：
   *
   * | 场景（临期 11.2 / 阈值 20）| 扁平 | 元组 |
   * |---|---|---|
   * | 严格模式是否可用 | 降级到短期 ⇒ 仍可用 | 临期二档 ⇒ 仍可用 |
   * | **锁定态**是否可用 | 降级链末端 ⇒ **不可用** | 二档 ⇒ **可用** 🚨 |
   *
   * ⇒ 分叉会表现为「弹窗把某个号排在最前，而服务端跳过它、发给下一个」。
   *   这正是本函数 2026-11-18 三处分叉的同型缺陷，`rotation-parity.spec.ts` 会当场打红。
   */
  const flatOf = (row) => {
    const packages = row?.balance?.packages;
    if (!Array.isArray(packages)) return CREDIT_ORDER_TIER.none;
    const unit = packages.find((pkg) => pkg && pkg.unit)?.unit;
    if (unit === QUOTA_UNIT) return CREDIT_ORDER_TIER.none;
    const split = splitCreditsByExpiry(packages, windowDays, now, imminentDays);
    return backendOrderTier(split, allowPermanent, imminentFloor, expiringFloor);
  };

  /**
   * 排序：稳定排序（装饰 - 排序 - 解装饰），档内按传入下标（= 位次）。
   *
   * ⚠️ 严格模式把档位压成「可用/不可用」二值（与后端
   *    `rankBuddyAccountsByManualOrder` 的 `unusable` 同构）—— 而它的可用性判据是
   *    **扁平**档（`flatOf`），见那里的注释。
   *
   * ⚠️ 非严格模式用**元组字典序**（`compareTierRank`）。**不能写 `a - b`** ——
   *    两个数组相减是 `NaN`，比较器恒 `NaN` 会让排序退化成引擎实现细节
   *   （表现：列表顺序在每次渲染间抖动）。
   */
  /**
   * ★★★ **不可用账号的判据**（2026-12-01 用户报障）。
   *
   * ## 报障
   *
   * > 「积分窗口列表排序还是有问题呀，像图中帐号受限就是帐号不可用状态，
   * >   肯定是排在末尾呀，怎么还会先根据积分档次排在前面」
   *
   * 截图里 `位次 23 · cupergar（账号受限）` 等 5 个账号夹在**位次 22 与 27 之间**，
   * 因为它们积分档位高（`总 1000 · 长 910 · 短 30 · 临 60`）。
   *
   * ## 根因：弹窗排序与后端选号**口径分叉**
   *
   * | 侧 | 对「账号受限 / 本模型限流」的处置 |
   * |---|---|
   * | **后端** `AccountPool.candidateAccounts` | **直接过滤掉**（`isPolicyBlockedAccount` + `modelRateLimits` 两道闸）⇒ 它们**根本不参与档位排序** |
   * | **弹窗** `orderCreditRows` | 只按 `backendOrderTier` 排 ⇒ 受限账号按积分档位**正常插队** |
   *
   * ⇒ 用户看到的第 N 个 ≠ 后端实际会选的第 N 个，且「不可用」被渲染成「低档」。
   *
   * ## 判据（与后端**同一份语义**，但这里不 import 后端代码）
   *
   * 由调用方传入 `unavailableIds`（`usage-badge.js` 用 `reasonOf()` 算出，
   * 与它渲染「（账号受限）」用的是**同一个函数**）——
   * 保证「显示不可用」与「排在末尾」永远同源，不会各自漂移。
   */
  const unavailableIds = options.unavailableIds instanceof Set
    ? options.unavailableIds
    : new Set(Array.isArray(options.unavailableIds) ? options.unavailableIds : []);
  const isUnavailable = (row) => unavailableIds.has(row?.accountId);

  /**
   * ★★★ **不可用原因 → 分组序号**（2026-12-01 用户定案）。
   *
   * ## 用户要求
   *
   * > 「我觉得帐号不可用也要区分原因的」
   *
   * 并确认顺序为：**限流 → 无短临积分 → 账号受限**，
   * 且限流组内按**解禁时刻升序**。
   *
   * ## 为什么是这个顺序
   *
   * | 组 | 原因码 | 能否自愈 | 用户要做什么 |
   * |---|---|---|---|
   * | **1** | `rate-limited` | ✅ 有明确 `resetAt`，到点自动恢复 | 什么都不用做，等 |
   * | **2** | `no-expiring` | ⚠️ 解除锁定 / 充值即恢复 | 动手改设置 |
   * | **3** | `policy-blocked` | ❌ 封禁标记，只能人工解封/重新登录 | 成本最高 |
   *
   * ⇒ **按「用户需要付出多少」升序**：最省事的排前面。
   *
   * ## ⚠️ 三组都不可用，所以它们仍然全部排在**可用账号之后**
   *
   * `unusable` 仍是「是否不可用」的 0/1（供第一排序键用），
   * 新增的 `unavailableRank` 只用于**不可用段内部**的二级排序。
   * ⇒ 可用账号的档位序 / 手动序**完全不受影响**（零回归）。
   */
  const REASON_GROUP = { 'rate-limited': 1, 'no-expiring': 2, 'policy-blocked': 3 };
  const unavailableReasons = options.unavailableReasons instanceof Map
    ? options.unavailableReasons
    : new Map();
  /** 某个 row 的不可用分组序号（1~3）；可用 ⇒ 0。 */
  const reasonGroupOf = (row) => {
    const id = row?.accountId;
    if (!unavailableIds.has(id)) return 0;
    const reason = unavailableReasons.get(id);
    return REASON_GROUP[reason] ?? 3;
  };
  /**
   * 限流的解禁时刻（毫秒）；非限流或读不到 ⇒ `Infinity`（组内垫底）。
   * ⚠️ 只在 `rate-limited` 组内当二级键用。
   */
  const rateLimitUntilOf = (row) => {
    const until = Number(options.rateLimitUntilOf?.(row?.accountId));
    return Number.isFinite(until) && until > 0 ? until : Number.POSITIVE_INFINITY;
  };

  /**
   * ★★★ **池位次**（2026-12-02，用户报障「实际在用的账号没排最前」后修）。
   *
   * ## 缺陷（真实数据实测）
   *
   * 用户报障：
   *
   * > 「这个积分弹窗的排序还是有问题，像图中，实际上在用的是位次15，
   * >   但是为什么位次15没有排到最前面」
   *
   * 真实数据（workbuddy 29 个账号）：
   *
   * | | 宿主 `rankBuddyAccountsByBalance` | 面板 `orderCreditRows` |
   * |---|---|---|
   * | 输入数组 | `state.accounts` 过滤后的**池序** | `value.accounts`（**另一处构造**）|
   * | 第 1 位 | `cdefcf1f` | `98233544` |
   *
   * **29 个账号全部同档**（元组 `[3,0]` = none）⇒ 档位排序完全不起作用
   * ⇒ 最终顺序 **100% 由 tiebreak 的 `index`（输入数组下标）决定**
   * ⇒ 两侧输入顺序不同 ⇒ **面板第一行 ≠ 实际会用谁**。
   *
   * 实测同一批账号换个输入顺序，第 1 名就从 `ffa67af2` 变成 `98233544`
   * —— 这直接证明「结果由输入顺序决定」。
   *
   * ## 修法
   *
   * tiebreak 从「输入数组下标」改成「**池位次**」：从 `enabledAccountIds`
   * （池序）查位置，**两侧共用同一个基准**。
   *
   * ⚠️ 这与 `rotateRows` 里已有的 `poolPosOf`（本文件 L2350 一带）
   * **同一份语义** —— 它已经证明是对的（S7 第四次修正就靠它）。
   * ⇒ 不要再写第二套，直接复用同一个判据。
   *
   * ⚠️ 查不到（账号刚被删 / 池为空）⇒ 回落到输入下标，保持稳定
   * （`Number.MAX_SAFE_INTEGER` 会让它们全挤到最后且顺序随引擎漂移）。
   */
  const poolIds = Array.isArray(options.enabledAccountIds) ? options.enabledAccountIds : [];
  const poolPosCache = new Map();
  const poolPosOfRow = (row) => {
    const id = row?.accountId;
    if (typeof id !== 'string' || poolIds.length === 0) return undefined;
    if (poolPosCache.has(id)) return poolPosCache.get(id);
    const at = poolIds.indexOf(id);
    const value = at < 0 ? undefined : at;
    poolPosCache.set(id, value);
    return value;
  };

  const decorated = copy.map((row, index) => ({
    row,
    index,
    /**
     * ★ 排序用的位次：**优先池位次，缺失才回落输入下标**。
     * ⚠️ 两者不能混用同一个字段（会失去「是否查到」的区分）。
     */
    position: poolPosOfRow(row) ?? index,
    /** ★ 是否真的查到了池位次（用于同值时让「查到的」优先于「回落的」）。 */
    hasPoolPos: poolPosOfRow(row) !== undefined,
    rank: rankOf(row),
    /**
     * ⚠️ 这里**不再**只在 `strict` 模式下沉底：
     *   不可用账号在**两种模式**下都必须排末尾（用户要求「肯定是排在末尾」）。
     *   两种模式的区别只在于「可用账号之间」怎么排：
     *   - 档位序：按积分档位；
     *   - 手动序：按位次。
     */
    unusable: isUnavailable(row) ? 1 : 0,
    /** ★ 不可用段内部的三级分组（0 = 可用）。 */
    unavailableRank: reasonGroupOf(row),
    /** ★ 限流组内部的二级键（解禁时刻升序）。 */
    rateUntil: rateLimitUntilOf(row),
    usable: strict ? (backendOrderTierIsUsable(flatOf(row)) ? 0 : 1) : 0,
  }));
  decorated.sort((a, b) => (a.unusable - b.unusable)
    /**
     * ★ 限流组内按解禁时刻升序 —— **本键是这条规则的唯一实现**。
     *
     * ⚠️⚠️ 变异实测（2026-12-01）发现过**两份实现**：
     *   我最初在 `decorated.sort` 写了 `rateUntil` 键，又在分区里对限流组
     *   单独 `.sort(...)` —— 单独删掉**任一处**用例都全绿（互为掩码）。
     *   这正是本仓 failure-class「同义实现分叉」⇒ 已删掉分区里那份。
     *
     * ⚠️ 同理，**不可用分组**（限流/无短临/受限）**只由下方分区实现**，
     *   这里**刻意不再**加 `unavailableRank` 键 —— 那也会变成第二份实现
     *   （变异实测：删掉分区里的分组后，用例仍全绿，说明 sort 那份在兜底）。
     *
     * ⚠️ 对可用账号无影响：`rateUntil` 恒 `Infinity` ⇒ 本键对它们恒等。
     */
    || (a.rateUntil - b.rateUntil)
    || (strict
      ? (a.usable - b.usable)
      : compareTierRank(a.rank, b.rank))
    /**
     * ★★★ **最终 tiebreak：池位次，不是输入数组下标**（2026-12-02 修）。
     *
     * ## 为什么必须换
     *
     * 原先是 `a.index - b.index`，而 `index` 是**传入数组的下标**。
     * 宿主与面板传入的数组**顺序不同**（宿主 = 池序，面板 = `value.accounts`）
     * ⇒ 29 个账号全同档时，档位排序不起作用 ⇒ **结果完全由输入顺序决定**
     * ⇒ 面板第一行 ≠ 实际会用谁（用户报障）。
     *
     * 实测同一批账号换个输入顺序，第 1 名就从 `ffa67af2` 变成 `98233544`。
     *
     * ⇒ 改用 `position`（= 池位次），两侧共用同一个基准。
     *
     * ⚠️ `hasPoolPos` 那一格：查不到池位次的（账号刚删）排在同值之后，
     *   而不是靠 `index` 与真实位次混比（混比会让「删掉的号」插到中间）。
     */
    || (a.hasPoolPos === b.hasPoolPos ? 0 : (a.hasPoolPos ? -1 : 1))
    || (a.position - b.position)
    /** ⚠️ 最后仍以输入下标兜底：保证全序确定，不依赖引擎的稳定排序。 */
    || (a.index - b.index));
  const orderedByStrategy = decorated.map((entry) => entry.row);
  // 「轮换起点」：在上面的策略序之上，按 S4 语义旋转（与后端 rotateFromPreferred 同构）
  /**
   * ⚠️⚠️ **分组口径与可用性口径必须分开**（2026-11-18 对拍实测的分叉 4）：
   * 后端 `rotateFromPreferred` 判可用性用**用户口径**
   * （`buddyTierUsable(buddyBalanceTier(a, options))`，`options.allowPermanent`
   * 就是用户的锁定开关），而**分档分组**恒用未锁定口径
   * （`buddyBalanceTier(a, { allowPermanent: true })`，后端注释理由：
   * 「`none` 档在锁定态可能是『只剩永久』，会混淆分组」）。
   *
   * ★ 2026-11-29：后端的分组函数 `tierRankOf` **至今仍是 `buddyBalanceTier`
   *（扁平、不传 `longTermFloor`）** —— 八档只改了 `rankBuddyAccountsByBalance`
   * 那一处。⇒ 这里必须**逐格照抄**：用扁平、恒解锁、只传前两个阈值。
   * 「顺手统一成元组」会让旋转顺序与后端分叉（已由探针实测 67 格不一致）。
   */
  const flatGroupOf = (row) => {
    const packages = row?.balance?.packages;
    if (!Array.isArray(packages)) return CREDIT_ORDER_TIER.none;
    const unit = packages.find((pkg) => pkg && pkg.unit)?.unit;
    if (unit === QUOTA_UNIT) return CREDIT_ORDER_TIER.none;
    const split = splitCreditsByExpiry(packages, windowDays, now, imminentDays);
    /**
     * 恒解锁口径：与后端 `tierRankOf` 逐字节同构（**链式扁平**，不是元组）。
     * ★ **两个阈值也要传**（2026-11-27 D5）：否则分组按 `> 0` 判，
     *   而排序已按阈值判 ⇒ 同一个号在「排序」里是永久、在「分组」里是短期。
     * ⚠️ **`longTermFloor` 刻意不传** —— 后端 `tierRankOf` 用的是
     *   `buddyBalanceTier`、它不读长期阈值。传了会多切一刀，与后端分叉。
     */
    return backendOrderTier(split, true, imminentFloor, expiringFloor);
  };
  /**
   * ★★★ **分组专用的八档元组**（恒解锁口径）—— 2026-11-30 新增。
   *
   * ## 为什么需要它
   *
   * `rotateRows` 的「起点档内循环」用**分组键**，而分组键必须是八档：
   *
   * | 位次 | 临期 | 八档（正确）| 扁平档 |
   * |---|---|---|---|
   * | 6 | 27.63 | 临期一档 `[0,0]` | 0 |
   * | 3 | 3.82 | 临期二档 `[0,1]` | **1（短期）** ← 降级 |
   * | 7（起点）| 4.18 | 临期二档 `[0,1]` | **1（短期）** ← 降级 |
   *
   * ⇒ 用扁平档分组会把「临期二档」混进「短期组」
   * ⇒ 起点之后的下一个是真短期号，而不是同档的位次3。
   *
   * ## ⚠️ 为什么是 `true`（恒解锁）而不是用户的 `allowPermanent`
   *
   * 必须与后端 `tierTupleOf` **逐格同构**（它也传 `allowPermanent: true`）：
   *
   * | 号（锁定态）| 用户口径 | 恒解锁口径 |
   * |---|---|---|
   * | 只有长期 `[2,0]` | `[3,0]` none | `[2,0]` 长期 |
   *
   * ⇒ 用用户口径会让「只剩长期」与「查不到余额」归进同一组（前后端分叉，
   *   `rotation-parity.spec.ts` 当场打红）。
   */
  const groupRankOf = (row) => {
    const packages = row?.balance?.packages;
    if (!Array.isArray(packages)) return [CREDIT_ORDER_TIER.none, 0];
    const unit = packages.find((pkg) => pkg && pkg.unit)?.unit;
    if (unit === QUOTA_UNIT) return [CREDIT_ORDER_TIER.none, 0];
    const split = splitCreditsByExpiry(packages, windowDays, now, imminentDays);
    return backendTierRank(split, true, imminentFloor, expiringFloor, longTermFloor);
  };
  const enabledAccountIds = Array.isArray(options.enabledAccountIds)
    ? options.enabledAccountIds
    : [];
  const ordered = typeof startId === 'string' && startId.length > 0
    ? rotateRows(
      orderedByStrategy,
      startId,
      flatOf,
      flatGroupOf,
      enabledAccountIds,
      /**
       * ★ **起点选定时的档位快照**（S6，2026-11-20）。
       *
       * ⚠️ 必须与后端**读同一份数据**（`account.getRotation` 回的
       * `tierAtSelection`），否则「弹窗显示的选号顺序」与「实际选号」
       * 会在降档后分叉 —— 那正是本函数 2026-11-18 三处分叉的同型缺陷。
       *
       * `undefined` / `null` ⇒ 老数据 ⇒ 保持 S5。
       */
      typeof options.tierAtSelection === 'string' ? options.tierAtSelection : undefined,
      /**
       * ★★★ **八档元组**（2026-11-30 新增第 7 参）：只给「起点是否掉档」的判据用。
       *
       * ⚠️ 不能把上面的 `flatOf` 换成它：`flatOf` 同时被「可用性」与「锚点循环」用，
       *   那两处必须与后端扁平口径同源（见 `flatOf` 的长注释）。
       *   ⇒ 判据单独走一条腿，与后端 `tierTupleOf` 同构。
       */
      rankOf,
      /**
       * ★ **分组用的八档元组（恒解锁口径）** —— 第 8 参。
       *
       * ⚠️ 与 `rankOf` 的区别只在 `allowPermanent`：本参恒 `true`，
       *   与后端 `tierTupleOf` 逐格同构（见上面 `groupRankOf` 的定义处）。
       */
      groupRankOf,
    )
    : orderedByStrategy;
  /**
   * ★★★ **旋转之后必须再沉底一次**（2026-12-01 用户第二次报障）。
   *
   * ## 报障
   *
   * > 「为什么还没生效？」
   *
   * 截图：`位次 22 · cupergar（账号受限）` 等仍夹在中间，且此时是
   * **「起点优先」模式**（起点 = 位次 2 · somgarcon）。
   *
   * ## 为什么第一次修没生效
   *
   * 我在 `decorated.sort` 里加了 `unusable` 维度 —— 那只影响
   * `orderedByStrategy`。但 `startId` 存在时，`rotateRows` 会**按循环起点
   * 重排整个列表**（用户语义：「以起点为循环起点」），
   * 于是不可用账号又被旋转回中间。
   *
   * ## 修法：旋转后做一次**稳定分区**
   *
   * ```
   * [可用…（保持旋转后的相对顺序）] + [不可用…（同样保持相对顺序）]
   * ```
   *
   * ⚠️ **必须用稳定分区**（`filter` 两趟），**不能**用 sort：
   *   sort 会重新按档位排，破坏 `rotateRows` 精心算出的循环起点语义
   *   （「循环起点不可用则切换循环」那条用户规则会失效）。
   * ⚠️ 只在**存在不可用账号**时才分区，否则原样返回（零回归、零额外分配）。
   */
  /**
   * ★★★ **旋转后再分区**（2026-12-01 用户三次报障 + 一次新需求）。
   *
   * ## 修法：**四段**稳定分区
   *
   * ```
   * [可用…] + [限流…] + [无短临…] + [账号受限…]
   * ```
   *
   * 每段内部**保持 `rotateRows` 算出的相对顺序**（不重排）。
   *
   * ## ⚠️ 为什么必须分区两次（sort 一次不够）
   *
   * `decorated.sort` 里的 `unavailableRank` 只影响 `orderedByStrategy`；
   * 但 `startId` 存在时 `rotateRows` 会**按循环起点重排整个列表**
   * ⇒ 不可用账号又被转回中间。故必须在旋转**之后**再分区。
   *
   * ## ⚠️⚠️ 为什么这里**不再**对限流组单独 sort（2026-12-01 变异验证发现）
   *
   * 我最初在限流组上又写了一次 `.sort((a,b) => rateLimitUntilOf(a) - ...)`，
   * 与 `decorated.sort` 里的 `rateUntil` 键**互为冗余** ——
   * 变异实测：单独删掉**任一处**，用例仍然全绿（两处都能得到正确结果）。
   *
   * 这正是本仓 failure-class「同义实现分叉」：两份逻辑各自演化后必然不一致。
   * ⇒ **只保留 `decorated.sort` 里的 `rateUntil` 键**（一处实现），
   *   本分区**只做稳定分组、不排序**。
   *
   * ⚠️ 为什么 `decorated.sort` 的 `rateUntil` 对可用段无影响：
   *   可用账号的 `rateUntil` 恒 `Infinity` ⇒ 该键对它们恒等，不改变顺序。
   *
   * ⚠️ 只在**存在不可用账号**时才分区，否则原样返回（零回归、零额外分配）。
   */
  const partitioned = unavailableIds.size === 0
    ? ordered
    : [
      /** ① 可用账号（顺序完全不变）。 */
      ...ordered.filter((row) => !unavailableIds.has(row?.accountId)),
      /** ② 限流组（组内顺序已由 `decorated.sort` 的 `rateUntil` 键排好）。 */
      ...ordered.filter((row) => reasonGroupOf(row) === 1),
      /** ③ 无短临积分组（保持旋转后的相对顺序）。 */
      ...ordered.filter((row) => reasonGroupOf(row) === 2),
      /** ④ 账号受限组（保持旋转后的相对顺序）。 */
      ...ordered.filter((row) => reasonGroupOf(row) === 3),
    ];
  const hidden = Math.max(0, partitioned.length - limit);
  return { shown: options.expanded === true ? partitioned : partitioned.slice(0, limit), hidden };
}

/**
 * 「轮换起点」：**S5 语义 —— 起点绝对第一 + 其余按档位优先 + 同档内循环**
 * （用户 2026-11-18 三次定稿，最终版）。
 *
 * 与后端 `buddy-balance-rank.ts` 的 `rotateFromPreferred` **逐字节同构**：
 * 弹窗列表顺序是用户判断「下一发会用谁」的唯一依据，两者分叉会直接误导。
 *
 * ## 迭代脉络（每次都是真实报障驱动的）
 *
 * | 版本 | 规则 | 报障 |
 * |---|---|---|
 * | S3 | 整条数组循环 | ⚠️ 起点在永久档时永久排第一、**临期沉底** |
 * | S2 | 只把起点摘出来放最前（不循环）| ⚠️ 位次 7 被甩到最后 |
 * | S4 | 起点档内循环，**更优先的档整档前置** | ⚠️ **起点被挤到第 2 位** |
 * | **S5** | **起点绝对第一** + 其余档位优先 + 同档循环 | ✅ |
 *
 * ## 规则（三条，按优先级）
 *
 * 1. **起点绝对第一**（无论它是什么档）；
 * 2. 其余账号按**档位优先序**：临期 → 短期 → 永久 → 不可用；
 * 3. **起点所在档内**从起点之后继续循环，其余档保持原序。
 *
 * ⚠️⚠️ **已知代价（用户明确接受）**：起点在「永久」档且池里存在临期账号时，
 *    永久积分会先被烧掉 —— 弹窗的起点档位提示已告知该后果。
 *
 * ⚠️ 起点不在列表（账号刚被删）⇒ **原样返回**（不报错、不乱序）。
 *
 * @param rows - **已按策略排好序**的行（必须排在旋转之前）
 * @param startId - 起点 accountId
 * @param flatOf - 每行的**扁平档位**（用户锁定口径，用于判可用性）
 * @param flatGroupOf - 每行的**扁平档位**（**恒解锁口径**，用于分组）
 *
 * ⚠️⚠️ **两个回调都是扁平档位，不是八档元组**（2026-11-29 决定，别改回去）。
 *   后端 `rotateFromPreferred` 的锚点循环与分组函数 `tierRankOf` 至今都用
 *   `buddyBalanceTier`（扁平）；八档只改了 `rankBuddyAccountsByBalance` 那一条腿。
 *   用元组替换任一处，弹窗的旋转顺序就与真实选号分叉
 *   （探针实测：混合场景下 67/216 格不一致）。
 */
function rotateRows(rows, startId, flatOf, flatGroupOf, enabledAccountIds, tierAtSelection, rankOf, groupRank) {
  /**
   * ## ⚠️⚠️ 2026-11-18 对拍实测：本函数曾与后端 `rotateFromPreferred` **三处分叉**
   *
   * `tests/unit/rotation-parity.spec.ts` 用同一份输入同时喂 `rotateFromPreferred`
   * 与本函数，实测 4 条红（其中 3 条根因在下述两处，另 1 条根因是分组口径）。
   * 「与后端逐字节同构」这句注释原先**没有任何跨侧用例**支撑 —— 变异范式打的是
   * 「某一侧被改坏」，而分叉是「两侧从一开始就不一样」，所以 30+ 个变异全绿
   * 也发现不了它。
   *
   * ## ★ 2026-11-20 S6：起点降档后交出首位
   *
   * 与后端 `rotateFromPreferred` 的 S6 分支**逐字节同构**（见那里的长注释）。
   * 判据：`起点当前档位 === tierAtSelection` 才占首位；否则回到档位排序。
   *
   * ⚠️ `tierAtSelection` 为 `undefined` ⇒ 保持 S5（老数据 / 老客户端）。
   */
  // ① 定位起点：不在候选里时，用**全量启用账号**的池位次定位（后端成因 2 的修法）。
  let index = rows.findIndex((row) => row?.accountId === startId);
  if (index < 0) {
    const ids = Array.isArray(enabledAccountIds) ? enabledAccountIds : [];
    const startPosition = ids.indexOf(startId);
    // 不变量 3：账号已被删除（不在全量启用账号里）⇒ 原样（= 默认起点）。
    // ⚠️ 与「起点被账号级封禁 / 目标模型限流」**刻意区分**：后者账号还在、
    //    只是被 `candidatesOf` 滤掉，用户的选择仍有意义，故要循环到下一个。
    if (startPosition < 0) return [...rows];
    index = rows.findIndex((row) => ids.indexOf(row?.accountId) >= startPosition);
    // 起点是最后一位、其后没有候选 ⇒ 绕回开头（循环语义）。
    if (index < 0) index = 0;
  }
  // ② 锚点：从 index 起**向后**找第一个**可用**项（step = 0 先检查自己）。
  //    原先直接 `rows[index]` ⇒ 起点是 `none` 档时弹窗把它排第一，
  //    而真实选号早已跳到下一个可用号。
  let anchor = -1;
  for (let step = 0; step < rows.length; step += 1) {
    const at = (index + step) % rows.length;
    if (backendOrderTierIsUsable(flatOf(rows[at]))) { anchor = at; break; }
  }
  // 全不可用 ⇒ 原样（与后端一致：不在这里抛，交给上层报真实原因）。
  if (anchor < 0) return [...rows];
  const startRow = rows[anchor];
  // ③ 分组用**恒解锁口径**（`flatGroupOf`），不是可用性用的用户口径。
  const startTier = flatGroupOf(startRow);

  /**
   * ★★ **分组键（八档元组 + 恒解锁口径）** —— 2026-11-30 前移到此处。
   *
   * ⚠️ 原来定义在函数**后半段**，而「掉档分支」在**前半段**就要用它
   * ⇒ ReferenceError: Cannot access groupKeyOf before initialization
   *  （`const` 的 TDZ，实测抓到）。
   *
   * ⚠️ 为什么不能用上面的 `rankOf`：它用**用户锁定口径**，而后端 `tierTupleOf`
   *   用 `allowPermanent: true`（恒解锁）。两者在「只剩长期」的号上不同：
   *   | 号（锁定态）| 用户口径 | 恒解锁口径 |
   *   |---|---|---|
   *   | 只有长期 `[2,0]` | `[3,0]` none | `[2,0]` 长期 |
   *   ⇒ 用用户口径会让「只剩长期」与「查不到余额」归进同一组，前后端顺序分叉。
   */
  const groupRankOf = typeof groupRank !== 'function'
    ? (row) => [CREDIT_ORDER_TIER.none, 0]
    : groupRank
  const groupKeyOf = (row) => groupRankOf(row).join(',');
  const keyRankOf = (key) => key.split(',').map(Number);

  /**
   * ★★★ **S7：起点「优先级变差」才交出首位**（2026-11-30，与后端逐字节同构）。
   *
   * ## 用户规则（连续三次确认，最终版）
   *
   * > 「起点绝对第一这个还是有效的，但是前提是**选择它时它是什么档位的，
   * >   就使用它的档位**」
   * >
   * > 「选择时无论这个起点帐号是临期一档还是临期二档，都优先用它，
   * >   但是**如果它是从临期一档掉入临期二档，那就算掉档**」
   * >
   * > 「**掉档是指档位变差，也就是优先级变差，如果优先级变好，则还占首位**」
   *
   * ```
   * rank(现在) <= rank(选定时)  ⇒ 起点绝对第一（S5 行为）
   * rank(现在)  > rank(选定时)  ⇒ 交出首位，按八档 + 位次重排
   * ```
   *
   * ## ⚠️ 为什么必须用元组（旧实现用扁平档）
   *
   * | 号（临期 4.18 / 阈值 5）| 八档（真实）| 扁平档（旧口径）|
   * |---|---|---|
   * | 起点 | 临期**二档** `[0,1]` | **`expiring`（短期）** ← 链式降级 |
   *
   * ⇒ 「临期一档 → 临期二档」这个**明确的变差**被压成「临期 → 短期」，
   *   而「选定时二档 → 现在二档」也可能被判成「变了」。细分粒度完全丢失。
   *
   * ⚠️ 分组（`byTier`）仍用 `flatGroupOf`（扁平）—— 那个 Map 的键是数字，
   *   与后端 `byRank` 同构；**只有判据这一格**改用元组。
   */
  const startRank = (typeof rankOf === 'function' ? rankOf : () => [CREDIT_ORDER_TIER.none, 0])(startRow);
  /**
   * ★★★ **掉档判据必须用「用户选的那个号」，不是 `startRow`**
   *   （2026-11-30 第五次修正 —— 与后端 `rotateFromPreferred` 逐字节同构）。
   *
   * ## 缺陷（实测抓到的）
   *
   * `startRow` 在上方 ② 已被**「向后找第一个可用项」替换**：
   * 用户选 `p5`（当前不可用）⇒ `anchor` 绕回 0 ⇒ `startRow = p1`。
   * 于是这里算的是 `p1` 的档位，与 `selRank` 相等
   * ⇒ `tierStillHeld = true` ⇒ 走「起点占首位」分支 ⇒ **p1 排第一**。
   *
   * 用户看到的正是这个：`p1 p2 p3 p4 p6 p7 p8 p5`
   *（而他要 `p6 p7 p8 p1 p2 p3 p4 p5`）。
   *
   * ## 修法
   *
   * 判据改用**真正被选中的那个账号**（`startId` 对应的行）：
   * - 它在候选里 ⇒ 用它自己的档位；
   * - 它不在候选里（被滤掉）⇒ 视为「档位已丢失」⇒ 交出首位。
   *
   * ⚠️ 用户原则「循环起点不可用，则切换循环」—— 即使「选中时它就是
   *   `none` 档、现在还是 `none`」（没变差），也必须走环切分支，
   *   否则起点会以一个「不可用」的身份占首位。
   */
  const chosenRow = rows.find((row) => row?.accountId === startId);
  const chosenRank = chosenRow === undefined
    ? undefined
    : (typeof rankOf === 'function' ? rankOf : () => [CREDIT_ORDER_TIER.none, 0])(chosenRow);
  const selRank = rotationStartTierRank(tierAtSelection);
  const chosenUnusable = chosenRank === undefined || chosenRank[0] >= CREDIT_ORDER_TIER.none;
  const tierStillHeld = !chosenUnusable && selRank !== undefined && chosenRank !== undefined
    && (chosenRank[0] < selRank[0] || (chosenRank[0] === selRank[0] && chosenRank[1] <= selRank[1]));
  void startRank;

  if (!tierStillHeld) {
    /**
     * ★★★ **掉档后：起点仍是「它所在档」的循环起点**（2026-11-30 第三次修正）。
     *
     * ## 用户第三次澄清（原话）
     *
     * > 「起点所在档，起点是一个档次内的起点，**以它为循环起点**」
     * >
     * > 「以图片为例，我希望的顺序是 **3 6 7 8 1 2 5 4**，其中 **7 8 1 2 5**
     * >   这样排序是因为短期档次还是要**以 7 为起点循环**，7 后面就是 8，
     * >   然后才循环回到 1 2」
     *
     * ## 我前一版错在哪
     *
     * 把掉档后的起点当**普通号**（完全按位次）：
     *
     * ```
     * 短期档 [1,2,5,7,8] 按位次 ⇒ 1 → 2 → 5 → 7 → 8    🔴 起点淹没在中间
     * ```
     *
     * 用户要的是**以起点为循环起点**：
     *
     * ```
     * 短期档 [1,2,5,7,8] 从 7 开始绕 ⇒ 7 → 8 → 1 → 2 → 5    ✅
     * ```
     *
     * ⇒ **起点永远是「它所在档的循环起点」**，掉档只影响「是否整表第一」：
     *
     * | 情形 | 起点位置 | 起点所在档的组内顺序 |
     * |---|---|---|
     * | 没掉档（不变/变好）| **整表第一** | 起点之后循环，绕回档首至起点之前 |
     * | **掉档**（变差）| 按档序（更高档整档在前）| **以起点为循环起点** |
     */
    /**
     * ★★★ **以起点的「池位次」为循环起点，做全序环切**
     *   （2026-11-30 第四次修正 —— 与后端 `rotateFromPreferred` 逐字节同构）。
     *
     * ## 用户报障（原话）
     *
     * > 「这里选择了位次5 作为轮换起点，当它没有短临积分后，它就禁用了，
     * >   这个没问题，交出首位，但是为什么首位是位次1，
     * >   应该是位次5 的后面也就是位次6 呀，选择了位次5 作为循环起点，
     * >   所以排序要从 5 开始，**5678-1234** 这样，当 5 不可用了，
     * >   则变成 **678-1234-5** 这样呀」
     *
     * > 「选择轮换起点要记得这是起点，循环起点，所以作为一个原则，
     * >   **循环起点不可用，则切换循环**」
     *
     * ## 缺陷
     *
     * 上一版把「起点所在档」当锚点做**档内循环**。起点掉到 `none` 档时，
     * `none` 档在档序里排最后 ⇒ 其它档整档原样追加在前面 ⇒
     * 输出变成 `1 2 3 4 6 7 8 | 5`（从位次1 开始，正是用户看到的错误）。
     *
     * ## 修法：**两条独立坐标轴**
     *
     * | 轴 | 作用 | 依据 |
     * |---|---|---|
     * | **循环轴** | 从谁的位次开始绕 | **池位次**（`enabledAccountIds`），与档位无关 |
     * | **可用性轴** | 不可用的沉底 | 档位元组（`none` 最后）|
     *
     * ```
     * ① 池位次环切：池 [1,2,3,4,5,6,7,8]、起点 5 ⇒ [6,7,8,1,2,3,4,5]
     * ② 稳定排序：按档位元组排序（不可用沉底），同档**保持 ① 的相对序**
     * ```
     *
     * ⚠️ 两步不能颠倒：先按档位排会丢失「从哪开始绕」的信息。
     *
     * ⚠️⚠️ **锚点用 `startId`（用户选的那个号），不能用 `startRow`** ——
     *   后者已被「向后找第一个可用项」替换掉了。
     *
     * ⚠️⚠️ **环切必须两段都取**：`[起点之后…末尾] + [开头…起点]`。
     *   只取前半段会让前面的号**静默消失**（实测：8 个号只剩 4 个，
     *   界面上那些账号整个不见了 ⇒ 用户会以为账号被删）。
     *
     * ⚠️ 池缺席 / 起点不在池里 ⇒ 用候选原序当基准（等同旧行为，不引入新行为）。
     */
    const poolIds = Array.isArray(enabledAccountIds) ? enabledAccountIds : [];
    const poolPosOf = (row) => {
      const at = poolIds.indexOf(row?.accountId);
      return at < 0 ? Number.MAX_SAFE_INTEGER : at;
    };
    const byPool = poolIds.length === 0
      ? [...rows]
      : [...rows].sort((a, b) => poolPosOf(a) - poolPosOf(b));
    /**
     * ★ **环切锚点 = 池里「起点之后」的第一个账号**。
     *
     * ⚠️ 起点**不一定在 `rows` 里**（被封禁 / 限流被候选过滤掉），而用户规则是
     *   「循环起点不可用，则切换循环」—— 切换后从「起点位次的下一位」开始绕，
     *   与起点本身在不在候选集无关。
     *
     * 三种定位（按优先级）：
     * 1. 起点在 `byPool` 里 ⇒ 从它的**下一位**开始；
     * 2. 起点不在 `byPool` 但**在池里**（被滤掉的形态）⇒ 从「池位次 > 起点」的
     *    第一个候选开始；
     * 3. 起点连池里都没有（账号已删）⇒ 不环切（原样，等同旧行为）。
     */
    /**
     * ★ 环切起点：
     * - **起点不可用** ⇒ 从它位次的**下一位**开始绕（用户原则「切换循环」）；
     * - **起点可用**（只是档位变了 / 无快照）⇒ 从**起点本身**开始绕。
     *
     * ⚠️ 这个区分是关键：`tierStillHeld === false` 有两条成因，
     *   一条是「起点不可用」（要切换循环），另一条是「档位变了但还可用」
     *   （只是不再占整表第一，循环起点仍是它自己）。
     */
    const startAt = byPool.findIndex((row) => row?.accountId === startId);
    let cutAt = startAt < 0 ? -1 : startAt + (chosenUnusable ? 1 : 0);
    if (cutAt < 0) {
      const startPos = poolIds.indexOf(startId);
      if (startPos >= 0) {
        cutAt = byPool.findIndex((row) => poolPosOf(row) > startPos);
        if (cutAt < 0) cutAt = 0;
      }
    }
    if (cutAt < 0) return [...rows];
    const rotatedBase = [...byPool.slice(cutAt), ...byPool.slice(0, cutAt)];
    /** ② 稳定排序：按档位元组（不可用沉底），同档保持 ① 的相对序。 */
    return rotatedBase
      .map((row, index) => ({ row, index, rank: rankOf(row) }))
      .sort((a, b) => compareTierRank(a.rank, b.rank) || (a.index - b.index))
      .map((entry) => entry.row);
  }

  // 按档分组（保持组内原序）
  /**
   * ★★★ **分组键改用八档元组**（2026-11-30 修）。
   *
   * ## 缺陷（用户真实数据实测）
   *
   * 阈值「临期 < 5」下：
   *
   * | 位次 | 临期 | 八档（正确）| 扁平档（旧分组键）|
   * |---|---|---|---|
   * | 6 | 27.63 | 临期**一档** `[0,0]` | 0（临期）|
   * | 3 | 3.82 | 临期**二档** `[0,1]` | **1（短期）** ← 被降级 |
   * | 7（起点）| 4.18 | 临期**二档** `[0,1]` | **1（短期）** ← 被降级 |
   *
   * ⇒ 起点（位次7）被归进「短期组」，同组的还有位次1、2、5、8（真短期）
   * ⇒ 起点之后的「循环」按传入序走 ⇒ 下一个是位次1，而不是位次3（同档）。
   *
   * 用户原话：「要**严格按照先档次再位次的顺序**来排列」。
   *
   * ## 修法
   *
   * 分组键改成**元组字符串**（Map 的键不能用数组 —— 数组的 `===` 恒假，
   * 会让每个号自成一档）。用 `"0,1"` 这样的字符串键，再按元组数值排序。
   */
  /**
   * ★★★ **分组专用：恒解锁的八档元组**（2026-11-30 修）。
   *
   * ## ⚠️ 为什么不能直接用 `rankOf`
   *
   * `rankOf` 用的是**用户锁定口径**（`allowPermanent`），而后端的
   * `tierTupleOf` 用的是 **`allowPermanent: true`（恒解锁）**：
   *
   * | 号（锁定态）| `rankOf`（用户口径）| `tierTupleOf`（恒解锁）|
   * |---|---|---|
   * | 只有长期 `[2,0]` | **`[3,0]` none** | **`[2,0]` 长期** |
   * | 查不到余额 | `[3,0]` | `[3,0]` |
   *
   * ⇒ 用 `rankOf` 分组会让「只剩长期」的号与「查不到余额」的号**归进同一组**，
   *   而恒解锁口径下它们分属「长期组」与「none 组」⇒ **前后端顺序分叉**
   *（`rotation-parity.spec.ts` 的对拍当场打红）。
   *
   * ⚠️ 与后端注释同一条理由：「`none` 档在锁定态可能是『只剩永久』，会混淆分组」。
   */
  const byTier = new Map();
  for (const row of rows) {
    const t = groupKeyOf(row);
    const group = byTier.get(t);
    if (group === undefined) byTier.set(t, [row]);
    else group.push(row);
  }
  const out = [startRow];
  const startKey = groupKeyOf(startRow);
  const tiers = [...byTier.keys()].sort((a, b) => {
    const x = keyRankOf(a);
    const y = keyRankOf(b);
    return (x[0] - y[0]) || (x[1] - y[1]);
  });
  for (const tier of tiers) {
    const group = byTier.get(tier);
    if (tier !== startKey) {
      out.push(...group);
      continue;
    }
    // 起点所在档：从起点**之后**继续循环，再绕回该档首至起点之前
    const posInTier = group.findIndex((row) => row?.accountId === startRow?.accountId);
    out.push(...(posInTier >= 0
      ? [...group.slice(posInTier + 1), ...group.slice(0, posInTier)]
      : group));
  }
  return out;
}

/**
 * auto 的**折叠胶囊名**：`自动 → CodeBuddy GLM-5.3-Flash x0.06 · 今日 24:00过期`。
 *
 * ## 为什么抽成纯函数
 *
 * 原先这段逻辑内联在 `usage-badge.js` 的渲染函数里，而那个文件**不能被单测 import**
 *（它 import `react`，单测环境没有）。于是既有测试只能对它做**字符串断言**
 *（`expect(BADGE).toContain('value?.autoActual')`）—— 我实测发现那类断言是
 ***恒真的假用例**：把它改成 `if (false && …)` 或 `undefined && …` 之后，
 * 正则/子串**照样命中**，用例依然全绿，而功能已经完全失效。
 *
 * ⇒ 把判定逻辑搬到这里，测试可以直接 `import` 并**行为断言**（见
 *   `auto-badge-restore.spec.ts`）。这符合本仓库既有做法：`badge-model.js`
 *   里全是纯函数，正是为了「单测环境没有 react」。
 *
 * ## 三要素（用户 2026-10-06 定，上游 ba10f4f 删掉后按原实现补回）
 *
 * 1. **在用谁**：实际渠道（短名）+ 模型名 —— 徽标是止损工具，用户原话
 *    「以为在用 A，实际在烧 B，等发现时积分已经没了」；
 * 2. **倍率**：auto 自己**没有**倍率（它是跨渠道的单一模型名，倍率取决于这次
 *    选中谁）⇒ 只能显示在这里，**不能**写进模型选择器的静态名（那个名字对所有
 *    请求都一样，写死就是编造）；
 * 3. **临期倒计时**：胜者额度何时作废。
 *
 * ## 各字段缺失时的降级（都必须能发生）
 *
 * | 情形 | 结果 |
 * |---|---|
 * | `autoActual` 缺席（非 auto 渠道 / 读数未到） | 返回 `fallback`（普通渠道名） |
 * | 倍率缺席或非有限（`Infinity` = 无标注哨兵） | 不显示倍率（**不编造**） |
 * | 倍率 `0` | 显示「免费」（本仓库既有口径） |
 * | 倒计时缺席或非有限（`Infinity` 被 JSON 序列化成 `null`） | 不显示倒计时 |
 * | 带图改道 | 追加「（图）」 |
 *
 * @param options.fallback - `autoActual` 缺席时的名字（即普通渠道展示名）。
 * @param options.autoActual - 宿主回传的 `{ provider, model, viaImageFallback }`。
 * @param options.price - 宿主回传的 `autoPrice`。
 * @param options.expiryAt - 宿主回传的 `autoExpiryAt`。
 * @param options.providerLabel - 渠道 id → 展示名（`jet-hub.js` 的 `providerLabel`）。
 * @param options.now - 当前时刻（注入以便单测；省略用 `Date.now()`）。
 * @returns 折叠胶囊的渠道名部分。
 */
export function autoBadgeName(options = {}) {
  const fallback = typeof options.fallback === 'string' ? options.fallback : '';
  const target = options.autoActual;
  // ⚠️ 必须判 `typeof === 'object'` 而不只是 truthy：宿主是**另一个进程**，
  //    字段形状不受 TS 保护（畸形值不该让整条渲染路径抛错）。
  if (typeof target !== 'object' || target === null || typeof target.provider !== 'string' || target.provider.length === 0) {
    return fallback;
  }
  const labelOf = typeof options.providerLabel === 'function' ? options.providerLabel : (id) => id;
  const shortName = shortProviderName(labelOf(target.provider)) || target.provider;
  let name = `自动 → ${shortName}${typeof target.model === 'string' && target.model.length > 0 ? ` ${target.model}` : ''}`;
  // 倍率：只有**有限**值才显示 —— `Infinity` 是「无标注」哨兵，拼出来是 `xInfinity`。
  const price = options.price;
  if (typeof price === 'number' && Number.isFinite(price)) {
    name += ` ${price === 0 ? '免费' : `x${price}`}`;
  }
  // 带图改道是**另一条路径**的决策，必须标出来，否则用户无法解释「为什么这次是这家」。
  if (target.viaImageFallback === true) name += '（图）';
  // 临期倒计时：非有限值不显示（`Infinity` 被 JSON 序列化成 `null`，
  // `new Date(null)` 是 1970 —— 一个看起来像 bug 的日期）。
  const expiryAt = options.expiryAt;
  if (typeof expiryAt === 'number' && Number.isFinite(expiryAt)) {
    const text = expiryCountdownText(expiryAt, options.now);
    if (text.length > 0) name += ` · ${text}`;
  }
  return name;
}

/**
 * 临期失效时刻 → 倒计时文案（`今日 24:00过期` / `10/9 08:30过期`）。
 *
 * ⚠️ 「今日」按**本地日历**判定，不是「24 小时内」：用户看到的是「今天几点作废」，
 * 那才是他要的决策信息（「今日」和「明天」是完全不同的紧迫度）。
 *
 * @param at - 毫秒时间戳。
 * @param now - 当前时刻（注入以便单测；省略用 `Date.now()`）。
 * @returns 文案；非有限值返回空串（调用方据此不显示）。
 */
export function expiryCountdownText(at, now = Date.now()) {
  // ⚠️⚠️ **必须显式判 `typeof at === 'number'`**，不能只靠 `Number.isFinite(d.getTime())`。
  //    真实缺陷（本用例实测抓到）：`new Date(null)` 是**合法的** 1970-01-01，
  //    `getTime()` 有限 ⇒ 只判它会让 `null` 渲染成 `1/1 08:00过期`（一个看起来
  //    像 bug 的日期）。而 `null` 正是宿主端 `Infinity` 经 JSON 序列化后的形态
  //    （`usage.badge` 只回传有限时刻，见那里的注释）⇒ 这条路径**真实可达**。
  if (typeof at !== 'number') return '';
  const d = new Date(at);
  if (!Number.isFinite(d.getTime())) return '';
  const n = new Date(now);
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const sameDay = d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
  return `${sameDay ? '今日' : `${d.getMonth() + 1}/${d.getDate()} `}${hm}过期`;
}

/**
 * 短渠道名：去掉「Loomy (讯飞)」这类括号后缀 —— 折叠胶囊宽度有限。
 *
 * @param name - 渠道展示名。
 * @returns 去掉括号部分并 `trim` 后的名字。
 */
export function shortProviderName(name) {
  return String(name ?? '').replace(/\s*[（(][^)）]*[)）]\s*/g, '').trim();
}

/**
 * 「积分区」**节标题**的单位标签（纯函数，便于单测锁死）。
 *
 * ## ⚠️ 为什么必须有它（真实缺陷，2026-10-05 复审 PR !56 时发现）
 *
 * 弹窗的「积分区」节标题原写作 `quotaGroup === undefined ? '积分' : unitLabel(...)`
 * —— 硬编码 `'积分'` 的兜底分支**假定所有非配额渠道都是积分**，但 **ZCode 的
 * 额度单位是 token**（`src/jet-hub-rpc.ts` 的 zcode 分支如实标 `unit: 'token'`）。
 * 于是 ZCode 的浮层渲染成：
 *
 * ```
 * 积分                  ← 节标题（写死）
 *   ZCode 旅行者6665   94.54MToken   ← 同一屏里的数值（按单位走）
 * ```
 *
 * **同一屏里标题说「积分」、数值说「Token」** —— 这正是本次要修的那类
 * 「展示路径写死「积分」」缺陷的**第三个实例**（前两个：逐账号明细行、
 * 领取汇总行），也是它至今没被发现的原因：**它只在「该渠道只发 token」时显形**，
 * 而 12 个渠道里只有 ZCode 是这种形状。
 *
 * ⚠️ 判据与 `creditGroupsOf` 的**分组口径同源**（都用 `normalizeUnit` 归一后的
 * `group.unit` / `group.label`），**不要**另立一套判断：
 *  - 有配额组 → 用配额组的标签（`'额度'`，不是积分，见 §3.3）；
 *  - 否则取**第一个**单位的标签（ZCode 全是 token ⇒ `'Token'`；其余 ⇒ `'积分'`）。
 *
 * ⚠️ **取第一个而不是「所有单位都必须相同」**：混合单位的渠道在现实里不存在
 * （同一渠道的包单位语义一致，见 `badge-subscription.ts` 的注释），
 * 而 `groups` 已按 `unit` 排序（`creditGroupsOf` 末尾的 sort），
 * 故「第一个」是**确定**的，不依赖对象键序。
 *
 * @param groups - `creditGroupsOf()` 的 `groups`（已按单位归一 + 排序）。
 * @returns 节标题文字：`'额度'` / `'Token'` / `'积分'`。
 */
export function creditSectionLabel(groups) {
  const list = Array.isArray(groups) ? groups.filter((g) => g && typeof g.unit === 'string') : [];
  const quotaGroup = list.find((g) => g.unit === QUOTA_UNIT);
  if (quotaGroup !== undefined) return unitLabel(quotaGroup.unit);
  // ⚠️ 没有配额组时也**不能**硬编码「积分」—— 见上面的 ZCode 反例。
  if (list.length === 0) return unitLabel(undefined);
  return unitLabel(list[0].unit);
}

/**
 * 「更新于 2026/10/1 16:39:32」的时间戳。
 *
 * 时间戳**含日期**：宿主是长生命周期进程，只给时钟会让「昨天读的」
 * 看起来像刚刚读的。⚠️ 与设置页请求记录列用的 `formatStamp` **不同**（那个是
 * 「今天只给时钟」的表格列口径），两者用途不同故不合并。
 */
export function formatUpdatedAt(ms) {
  // ⚠️ 判据是「正数」而不是 `Number.isFinite(date.getTime())`：后者对 `undefined`
  // 会得到 `new Date(0)`（1970/1/1）并照样判为有效 —— 徽标就会显示
  // 「更新于 1970/1/1 08:00:00」。缺失时刻必须回空串，由调用方决定显示什么。
  const value = Number(ms);
  if (!Number.isFinite(value) || value <= 0) return '';
  const at = new Date(value);
  const pad = (part) => String(part).padStart(2, '0');
  return `${at.getFullYear()}/${at.getMonth() + 1}/${at.getDate()} `
    + `${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`;
}

/**
 * ★★★ **逐模型限流的解禁时刻**（2026-12-01，**通用**：所有 provider 共用）。
 *
 * ## 为什么抽成纯函数
 *
 * 这段逻辑原先只能写在 `usage-badge.js` 的 `reasonSuffix` 里，而那个文件
 * `import * as React` ⇒ **无法被 vitest import** ⇒ 只能做源码文本断言
 * （挡不住 `if (false)`，本仓已四次复发）。
 * 抽到这里后可以**行为级**钉死（见 `usage-badge-unavailable-suffix.spec.ts`）。
 *
 * ## 语义
 *
 * | 输入 | 返回 |
 * |---|---|
 * | `rateLimitedUntil` 是未来时刻 | 该毫秒数 |
 * | 缺失 / 非数字 / 已过期 | `undefined` |
 *
 * ⚠️ 已过期返 `undefined` 而非负数：调用方据此**不渲染时长**，
 * 避免「0 分钟后可用」这种无意义文案（与 `formatCompactLeft` 的
 * `<= 0 ⇒ ''` 同一种保守取向）。
 *
 * @param account 账号条目（服务端 `account.getRotation` 的一项）。
 * @param now 当前时刻（可注入，便于单测固定时钟）。
 * @returns 解禁时刻毫秒数；无有效值时 `undefined`。
 */
export function rateLimitUntilOf(account, now = Date.now()) {
  const until = Number(account?.rateLimitedUntil);
  if (!Number.isFinite(until) || until <= now) return undefined;
  return until;
}

/**
 * ★★★ **不可用原因 → 选项后缀**（2026-12-01 从 `usage-badge.js` 抽出的纯函数）。
 *
 * ## 用户需求（原话）
 *
 * > 「有帐号在该模型下限流了，现在的 tooltip 只是显示限流，
 * >   但是不显示多久后可用，需要加上。这点不单是对商汤修改，
 * >   而是对全部的供应商都修改，凡是在积分弹窗列表支持的都修改，
 * >   做成通用功能」
 *
 * ## 三处共用（同一份文案，不许分叉）
 *
 * | 调用点 | 形态 |
 * |---|---|
 * | 积分列表的账号行 | `昵称（本模型限流，2时16分后可用）` |
 * | 轮换起点下拉框选项 | `位次 2 · 昵称（本模型限流，2时16分后可用）` |
 * | 「起点不可用，已自动从下一个开始」提示 | `账号当前不可用（…），已自动从下一个开始` |
 *
 * ## 兼容性（零回归）
 *
 * | 服务端 | 输出 |
 * |---|---|
 * | 新（下发 `rateLimitedUntil` 且在未来）| `（本模型限流，2时16分后可用）` |
 * | 老 / 无该字段 / 已过期 | `（本模型限流）` ← **逐字节等同旧行为** |
 *
 * ⚠️ 用 `formatCompactLeft`（`2时16分`）而非 `formatLeftCn`（`2 小时 16 分钟`）：
 *   本函数同时喂**下拉框选项**，那里宽度紧张（既有注释已声明「必须短」）。
 *
 * @param reason 原因码：`'policy-blocked'` / `'rate-limited'` / `'no-expiring'`。
 * @param account 账号条目（只有 `rate-limited` 用它取解禁时刻）。
 * @param now 当前时刻（可注入，便于单测固定时钟）。
 * @returns 后缀串；未知原因返回空串（调用方据此不渲染）。
 */
export function unavailableReasonSuffix(reason, account, now = Date.now(), variant = 'full') {
  switch (reason) {
    case 'policy-blocked': return '（账号受限）';
    case 'rate-limited': {
      const until = rateLimitUntilOf(account, now);
      const left = until === undefined ? '' : formatCompactLeft(until - now);
      /**
       * ★★★ **两种文案例（2026-12-01 用户定稿）**
       *
       * > 「把『位次 2 · 枫帅6294（本模型限流，1时12分后可用）』改成
       * >   『位次 2 · 枫帅6294（限流，1时12分后可用）』，
       * >   但是 tooltip 的内容还是按照现在的来就行」
       *
       * | variant | 无时长 | 有时长 |
       * |---|---|---|
       * | `'short'`（**可见文本**）| `（限流）` | `（限流，1时12分后可用）` |
       * | `'full'`（**tooltip**）| `（本模型限流）` | `（本模型限流，1时12分后可用）` |
       *
       * ⚠️ 为什么可见文本要去掉「本模型」：积分弹窗那一行本来就窄，
       *   而「限流」在当前上下文里已经足够（弹窗按 provider 分组，模型是当前选中的那个）。
       *   tooltip 空间充足，保留完整措辞把「哪个模型」说清。
       */
      /**
       * ★ 用户 2026-12-01 **第二次**收紧格式：
       * > 「把『位次 2 · 枫帅6294（本模型限流，1时12分后可用）』改成
       * >   『位次 2 · 枫帅6294（**限流1时12分**）』，
       * >   但是 tooltip 的内容还是按照现在的来就行」
       *
       * | variant | 无时长 | 有时长 |
       * |---|---|---|
       * | `'short'`（可见文本）| `（限流）` | `（限流1时12分）` ← **无逗号、无「后可用」** |
       * | `'full'`（tooltip）| `（本模型限流）` | `（本模型限流，1时12分后可用）` |
       */
      if (variant === 'short') {
        return left === '' ? '（限流）' : `（限流${left}）`;
      }
      return left === '' ? '（本模型限流）' : `（本模型限流，${left}后可用）`;
    }
    /**
     * ⚠️ 2026-11-18 语义澄清：「无临时积分」→ **「无短临积分」**。
     *
     * 判据是 `expiring === 0`，而 `expiring` 是 **`imminent + shortTerm` 的派生和**
     * （已逐场景验证：有短无临 ⇒ expiring>0；有临无短 ⇒ expiring>0）。
     * ⇒ 该码真正表达的是「**短期和临期都没有**」，旧文案「无临时积分」会让用户
     *    误以为「只要没有临期就算不可用」—— 而实际上「无短期」或「无临期」
     *    单独出现时账号完全可用（用户 2026-11-18 亲自指出这一点）。
     *
     * ⚠️ 因此**不需要**再拆出「无短期积分」「无临期积分」两个码：
     *    那两种情况下账号是可用的，不该标灰。
     */
    case 'no-expiring': return '（无短临积分）';
    default: return '';
  }
}
