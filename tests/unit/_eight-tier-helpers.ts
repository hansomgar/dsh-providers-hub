/**
 * 八档外围层测试的**统一转发点**。
 *
 * ## 为什么需要它
 *
 * `sumAvailableCredits` / `isWindowDirty` 等在两个不同模块里：
 * - `badge-model.js`（前端，ESM）
 * - `credit-window-ui.js`（前端，ESM）
 *
 * 而八档的核心守卫（`eight-tier-*.spec.ts`）分散在多个文件里、各自 import。
 * 把它们收敛到这里只有一个目的：**若将来某个函数搬家，只改这一处**，
 * 不会出现「一半 spec 还在旧路径上跑」的静默失效。
 *
 * ⚠️ 本文件**不含任何逻辑**，只做 re-export（纯转发 ⇒ 不会被变异验证误伤）。
 */

export {
  backendTierRank,
  backendTierRankIsUsable,
  sumAvailableCredits,
} from '../../plugin-src/client/badge-model.js'

export {
  computeCoverage,
  isWindowDirty,
} from '../../plugin-src/client/credit-window-ui.js'
