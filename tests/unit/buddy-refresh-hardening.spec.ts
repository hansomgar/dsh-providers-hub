import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  GATEWAY_REJECT_COOLDOWN_MS,
  KEEPALIVE_MAX_IDLE_MS,
  REFRESH_LEAD_MS,
  clearGatewayReject,
  computeFirstRefreshDelayMs,
  gatewayRejectEntryCountForTest,
  isGatewayRejectCooling,
  markGatewayReject,
  resetGatewayRejectStateForTest,
} from '../../src/refresh.js'
import {
  REFRESH_AUDIT_FILE,
  appendRefreshAudit,
  auditJtiOf,
  logRefreshAttempt,
  refreshAuditPath,
  sanitizeAuditReason,
} from '../../src/refresh-audit.js'
import { isGatewayEdgeRejection } from '../../src/buddy-adapter.js'

/**
 * ★★★ **buddy 账号集体掉线后的四项加固**（2026-12-05）。
 *
 * ## 背景（真机取证 + 社区佐证）
 *
 * 2026-12-05 用户的 8 个 buddy 账号里 4 个掉线。实测：
 *
 * ```
 * POST /v2/plugin/auth/token/refresh
 * → {"code":12153,"msg":"…invalid_grant: refresh token revoked (http 401)"}
 * ```
 *
 * ⇒ **refresh_token 已被上游 idsvc 吊销**（终态，只能重登）。
 *
 * 社区同期印证：
 * - `magicapple123/workbuddy-shift` #70：「需要重新登录的问题又开始集中出现了」，
 *   作者原话「我这边查到的是**某些账号保活失败了**」；v0.8.2 发布说明：
 *   「令牌 28 天有效期、**上游约两天不活动就回收 refresh 会话**」
 * - `dingminhua/dsh-connect-workbuddy` #366：同一 token 三条路由全是 APISIX
 *   HTML 401，且**与匿名请求逐字节相同** ⇒ HTML 无归因力
 *
 * ## 四项加固
 *
 * 1. **12 小时闲置续期**（原来只判「到期临近」⇒ 27 天空档）
 * 2. **APISIX HTML 401 判据**（原来不看 body 一律 `AUTH`）
 * 3. **网关拒绝 6 小时冷却**（原来每次 401 都刷）
 * 4. **续期审计日志**（原来零记录 ⇒ 排查失明）
 */

describe('★★★ ① 12 小时闲置续期（KEEPALIVE_MAX_IDLE_MS）', () => {
  const NOW = 1_796_448_000_000 // 固定时刻，避免真实时钟
  /** 距到期 27 天（令牌寿命 28 天的第 1 天）。 */
  const FAR_EXPIRY = NOW + 27 * 86_400_000

  it('★★★ 常量必须是 12 小时', () => {
    expect(KEEPALIVE_MAX_IDLE_MS).toBe(12 * 3_600_000)
  })

  it('★★★ 从未续期（`undefined`）⇒ 立即刷新', () => {
    /**
     * ⚠️ 这是**冷启动**的形态。宁可多刷一次也不能漏保活 ——
     *   漏一次就可能让闲置超 2 天的账号被上游回收。
     */
    expect(computeFirstRefreshDelayMs(FAR_EXPIRY, NOW, {})).toBe(0)
    expect(computeFirstRefreshDelayMs(FAR_EXPIRY, NOW, { lastRefreshedAtMs: undefined })).toBe(0)
  })

  it('★★★ 已闲置 ≥12 小时 ⇒ 立即刷新（本次修的核心）', () => {
    for (const idleHours of [12, 13, 24, 48, 100]) {
      const last = NOW - idleHours * 3_600_000
      expect(
        computeFirstRefreshDelayMs(FAR_EXPIRY, NOW, { lastRefreshedAtMs: last }),
        `闲置 ${idleHours} 小时必须立即刷新`,
      ).toBe(0)
    }
  })

  it('★★★ 改前的缺陷形态：刚续期过、距到期 27 天 ⇒ 只排 1 小时（不是 27 天）', () => {
    /**
     * ⚠️ 改前这里同样返回「1 小时后」（因为 `REFRESH_LEAD_MS` 就是 1 小时）——
     * **所以本仓改前并没有 workbuddy-shift 0.8.0 的「27 天空档」bug**。
     *
     * 真正的缺口是另一头：**`arm()` 只在启动/刷新成功后调一次**，
     * 若进程不重启、又不刷新，就没有第二次机会。而「闲置上限」保证了
     * 即使 `expiresAt` 还很远，也一定会在 12 小时内被拉起来刷一次。
     */
    const last = NOW - 3_600_000
    const delay = computeFirstRefreshDelayMs(FAR_EXPIRY, NOW, { lastRefreshedAtMs: last })
    expect(delay).toBeGreaterThan(0)
    expect(delay, '延迟必须是 1 小时量级（REFRESH_LEAD_MS）').toBeLessThanOrEqual(REFRESH_LEAD_MS + 60_000)
  })

  it('★★★ 延迟不得超过「剩余闲置额度」（上限是硬约束）', () => {
    /**
     * ⚠️ 这条锁的是 `Math.min(delay, idleRemaining)` 那一行：
     *   闲置 11.5 小时的账号只剩 30 分钟额度，**不能**被排到 1 小时后
     *   （那会突破 12 小时上限）。
     */
    const idle = 11.5 * 3_600_000
    const last = NOW - idle
    const delay = computeFirstRefreshDelayMs(FAR_EXPIRY, NOW, { lastRefreshedAtMs: last })
    const idleRemaining = KEEPALIVE_MAX_IDLE_MS - idle
    expect(delay, '不得超过剩余闲置额度').toBeLessThanOrEqual(idleRemaining)
  })

  it('★★ 时钟回拨（`idle < 0`）⇒ 立即刷新（宁可多刷）', () => {
    const last = NOW + 5 * 3_600_000 // 未来时刻 = 时钟回拨
    expect(computeFirstRefreshDelayMs(FAR_EXPIRY, NOW, { lastRefreshedAtMs: last })).toBe(0)
  })

  it('★★ 到期临近仍然优先（即使刚续期过）', () => {
    const almostExpired = NOW + 30 * 60_000 // 30 分钟后到期
    const last = NOW - 3_600_000
    expect(computeFirstRefreshDelayMs(almostExpired, NOW, { lastRefreshedAtMs: last })).toBe(0)
  })

  it('★★ 非有限 `expiresAt` ⇒ 立即刷新（保持既有行为）', () => {
    expect(computeFirstRefreshDelayMs(Number.NaN, NOW, {})).toBe(0)
    expect(computeFirstRefreshDelayMs(Number.POSITIVE_INFINITY, NOW, {})).toBe(0)
  })
})

describe('★★★ ③ 网关拒绝 6 小时冷却', () => {
  beforeEach(() => resetGatewayRejectStateForTest())
  afterEach(() => resetGatewayRejectStateForTest())

  it('★★★ 常量必须是 6 小时', () => {
    expect(GATEWAY_REJECT_COOLDOWN_MS).toBe(6 * 3_600_000)
  })

  it('★★★ 标记后进入冷却，6 小时后自动解除', () => {
    const now = 1_796_448_000_000
    expect(isGatewayRejectCooling('buddy', 'acc-1', now)).toBe(false)
    markGatewayReject('buddy', 'acc-1', now)
    expect(isGatewayRejectCooling('buddy', 'acc-1', now)).toBe(true)
    expect(
      isGatewayRejectCooling('buddy', 'acc-1', now + GATEWAY_REJECT_COOLDOWN_MS - 1),
      '5:59:59 仍在冷却',
    ).toBe(true)
    expect(
      isGatewayRejectCooling('buddy', 'acc-1', now + GATEWAY_REJECT_COOLDOWN_MS),
      '6 小时整解除',
    ).toBe(false)
  })

  it('★★★ 按 provider + 账号隔离（不能串号）', () => {
    const now = 1_796_448_000_000
    markGatewayReject('buddy', 'acc-1', now)
    expect(isGatewayRejectCooling('buddy', 'acc-2', now), '别的账号不受影响').toBe(false)
    expect(isGatewayRejectCooling('workbuddy', 'acc-1', now), '别的 provider 不受影响').toBe(false)
  })

  it('★★★ 空账号 id 一律不冷却（防误锁整池）', () => {
    /**
     * ⚠️ 变异 M7 第一版无牙（如实登记）：把 `markGatewayReject` 里的
     * `if (accountId.length === 0) return` 删掉后**没有用例变红** ——
     * 因为 `isGatewayRejectCooling` 自己也有同样的空 id 早退，
     * 于是「写了键」这个事实被读取侧的早退掩盖了。
     *
     * ⇒ 必须**绕过读取侧**直接检查组内有没有写入：
     *   用 `gatewayRejectEntryCountForTest()` 数表里的键数。
     */
    const now = 1_796_448_000_000
    expect(gatewayRejectEntryCountForTest(), '起始为空').toBe(0)
    markGatewayReject('buddy', '', now)
    expect(
      gatewayRejectEntryCountForTest(),
      '★★★ 空 id **不得写入**（写入侧必须有早退，不能只靠读取侧）',
    ).toBe(0)
    expect(isGatewayRejectCooling('buddy', '', now)).toBe(false)
  })

  it('★★ 真实账号会写入（自证上一条的探针确实能观测）', () => {
    /** ⚠️ 反向对照：证明 `gatewayRejectEntryCountForTest` 不是恒 0。 */
    markGatewayReject('buddy', 'acc-real', 1_796_448_000_000)
    expect(gatewayRejectEntryCountForTest()).toBe(1)
  })

  it('★★ 手动清除（重登/重测后立即恢复）', () => {
    const now = 1_796_448_000_000
    markGatewayReject('buddy', 'acc-1', now)
    expect(isGatewayRejectCooling('buddy', 'acc-1', now)).toBe(true)
    clearGatewayReject('buddy', 'acc-1')
    expect(isGatewayRejectCooling('buddy', 'acc-1', now)).toBe(false)
  })

  it('★★ 过期后读取会顺手清理（表不无限增长）', () => {
    const now = 1_796_448_000_000
    markGatewayReject('buddy', 'acc-1', now)
    isGatewayRejectCooling('buddy', 'acc-1', now + GATEWAY_REJECT_COOLDOWN_MS + 1)
    /** 再查一次仍为 false（且内部已删） */
    expect(isGatewayRejectCooling('buddy', 'acc-1', now + GATEWAY_REJECT_COOLDOWN_MS + 2)).toBe(false)
  })
})

describe('★★★ ② APISIX / openresty HTML 401 判据', () => {
  /**
   * ⚠️ **这是本次加固里最容易被忽略的一条**，而且变异 M11 第一版无牙
   * （我一开始只在 verify 脚本里测了，没写进 spec —— 脚本不进 CI，
   * 等于没有守卫）。如实登记。
   *
   * ## 为什么必须有
   *
   * 改前 `httpErrorCode(401)` **不看 body 一律返回 `'AUTH'`** ⇒ 网关的
   * 临时拒绝被当成「凭据永久失效」⇒ 好账号被踢出池、用户被引向重新登录。
   *
   * 实测证据（`dsh-connect-workbuddy` #366，2026-12-04）：
   * 三份 HTML 的 sha256 与**匿名请求**的页面逐字节相同 ⇒ HTML 无归因力。
   */

  it('★★★ 真机报文：APISIX/openresty 401 必须认出来', () => {
    /** 这是 2026-12-05 实测从 4 个掉线账号拿到的**原文**。 */
    const realBody = '<html> <head><title>401 Authorization Required</title></head> <body> <center><h1>401 Authorization Required</h1></center> <hr><center>openresty</center> <p><em>Powered by <a href="https://apisix.apache.org/">APISIX</a>.</em></p></body> </html>'
    expect(isGatewayEdgeRejection(realBody), '★★★ 必须返回 true').toBe(true)
  })

  it('★★★ 业务 JSON（12153 / 11140）**不得**被认成网关拒绝', () => {
    for (const body of [
      '{"code":12153,"msg":"refresh token failed:idsvc token: invalid_grant: refresh token revoked (http 401)"}',
      '{"code":11140,"msg":"request illegal"}',
      '{"code":11128,"msg":"conversation id missing"}',
    ]) {
      expect(isGatewayEdgeRejection(body), `不能把业务报文认成网关：${body.slice(0, 40)}`).toBe(false)
    }
  })

  it('★★★ HTML 但**没有**网关标记 ⇒ 不认（避免误伤）', () => {
    /**
     * ⚠️ 判据要求「像 HTML」**且**「带网关标记」两条同时成立。
     * 只认第一条会把「HTML 形态的业务报错」误判成网关拒绝。
     */
    expect(isGatewayEdgeRejection('<html><body>普通业务报错</body></html>')).toBe(false)
    expect(isGatewayEdgeRejection('<html><title>Some App Error</title></html>')).toBe(false)
  })

  it('★★ 其它网关形态也要认（502 / 503 / 504）', () => {
    for (const body of [
      '<html><title>502 Bad Gateway</title></html>',
      '<!DOCTYPE html><html><body>Service Unavailable</body></html>',
      '<html><head><title>504 Gateway Time-out</title></head></html>',
    ]) {
      expect(isGatewayEdgeRejection(body), body.slice(0, 40)).toBe(true)
    }
  })

  it('★★ 空串 / 纯文本 ⇒ false', () => {
    expect(isGatewayEdgeRejection('')).toBe(false)
    expect(isGatewayEdgeRejection('Connection reset by peer')).toBe(false)
  })

  it('★★ 只看前 2 KB（大响应不被整份扫描）', () => {
    const gatewayHead = '<html><title>401 Authorization Required</title><center>openresty</center>'
    const padded = gatewayHead + '<div>' + 'x'.repeat(10_000) + '</div>'
    expect(isGatewayEdgeRejection(padded), '前 2KB 内有标记 ⇒ true').toBe(true)
    /** 反过来：标记在 2 KB 之后 ⇒ 不认（避免误伤，也保证性能） */
    const lateMarker = '<html><title>Error</title>' + 'y'.repeat(3000) + 'openresty'
    expect(isGatewayEdgeRejection(lateMarker), '标记在 2KB 之外 ⇒ false').toBe(false)
  })
})

describe('★★★ ④ 续期审计日志', () => {
  let sandbox: string
  let originalHome: string | undefined

  beforeEach(() => {
    sandbox = mkdtempSync(join(tmpdir(), 'jet-hub-audit-'))
    originalHome = process.env.DSH_HOME
    process.env.DSH_HOME = sandbox
  })

  afterEach(() => {
    if (originalHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = originalHome
    rmSync(sandbox, { recursive: true, force: true })
  })

  it('★★★ 落在 `<DSH_HOME>/jet-hub/refresh-audit.jsonl`', () => {
    expect(refreshAuditPath()).toBe(join(sandbox, 'jet-hub', REFRESH_AUDIT_FILE))
  })

  it('★★★ 写入后文件里能读回同一条 JSON', () => {
    logRefreshAttempt({
      provider: 'buddy',
      account: 'buddy-abc',
      trigger: 'scheduler',
      outcome: 'ok',
      elapsedMs: 278,
      status: 200,
    })
    const text = readFileSync(refreshAuditPath(), 'utf8').trim()
    const row = JSON.parse(text) as Record<string, unknown>
    expect(row.provider).toBe('buddy')
    expect(row.account).toBe('buddy-abc')
    expect(row.trigger).toBe('scheduler')
    expect(row.outcome).toBe('ok')
    expect(row.elapsedMs).toBe(278)
    expect(typeof row.at).toBe('number')
  })

  it('★★★ **绝不写令牌明文**（脱敏守卫）', () => {
    /**
     * ⚠️ 与 `workbuddy-shift` 同一条纪律：「不写任何令牌明文、邮箱或昵称」。
     *   这条用例直接扫整份文件，确保连残片都找不到。
     */
    /**
     * ⚠️ **刻意不用 `eyJ…` 开头的假 JWT**：`repo-pii-guard.spec.ts` 会把
     * 任何 `eyJ<10+>.<10+>.<10+>` 形态判成「真实令牌残留」并让全仓 CI 变红
     * （我第一版就是这么被拦下的）。这里改用**不含 `eyJ` 前缀**的三段串——
     * 脱敏判据锚的是「三段结构」而不是前缀，故测试语义不变。
     */
    const fakeJwt = 'aaaabbbbccccddddeeee.ffffgggghhhhiiii.jjjjkkkkllllmmmm'
    logRefreshAttempt({
      provider: 'buddy',
      account: 'buddy-abc',
      trigger: 'auth-401',
      outcome: 'transient',
      reason: `refresh failed with ${fakeJwt}`,
    })
    const text = readFileSync(refreshAuditPath(), 'utf8')
    expect(text, '不得出现 JWT 原文').not.toContain(fakeJwt)
    expect(text, '不得出现 eyJ 前缀的令牌残片').not.toMatch(/eyJ[\w-]{8,}\./)
    expect(text, '应替换为占位符').toContain('<token>')
  })

  it('★★★ `jti` 只写前 8 位（不可逆，仅配对代次）', () => {
    const token = 'x.eyJqdGkiOiI5MWZmOTYxZS1hYmMtZGVmLWdoaSJ9.y'
    expect(auditJtiOf(token)).toBe('91ff961e')
    logRefreshAttempt({
      provider: 'buddy',
      account: 'acc',
      trigger: 'scheduler',
      outcome: 'ok',
      refreshToken: token,
    })
    const row = JSON.parse(readFileSync(refreshAuditPath(), 'utf8').trim()) as Record<string, unknown>
    expect(row.jti).toBe('91ff961e')
  })

  it('★★ 非 JWT ⇒ `jti` 缺省，但记录照写', () => {
    expect(auditJtiOf('not-a-jwt')).toBeUndefined()
    logRefreshAttempt({
      provider: 'buddy',
      account: 'acc',
      trigger: 'scheduler',
      outcome: 'ok',
      refreshToken: 'not-a-jwt',
    })
    const row = JSON.parse(readFileSync(refreshAuditPath(), 'utf8').trim()) as Record<string, unknown>
    expect(Object.hasOwn(row, 'jti'), '不落 jti 键').toBe(false)
  })

  it('★★ 超长/异常长串也要脱敏', () => {
    const long = 'a'.repeat(120)
    expect(sanitizeAuditReason(`x ${long} y`)).toContain('<long>')
    expect(sanitizeAuditReason('Bearer abcdefghijklmnop')).toBe('Bearer <token>')
  })

  it('★★ 超过上限时环形裁剪（不无限增长）', () => {
    /**
     * ⚠️ 直接造一个超大文件，再写一条，验证被裁到 `KEEP_LINES` 量级。
     */
    const path = refreshAuditPath()
    const { mkdirSync } = require('node:fs') as typeof import('node:fs')
    mkdirSync(join(sandbox, 'jet-hub'), { recursive: true })
    /** 每行约 220 字节 × 3500 行 ≈ 770 KB > 512 KB 上限 */
    const big = Array.from({ length: 3500 }, (_, i) => JSON.stringify({ at: i, filler: 'x'.repeat(170) })).join('\n') + '\n'
    writeFileSync(path, big, 'utf8')
    expect(statSync(path).size).toBeGreaterThan(512 * 1024)
    logRefreshAttempt({ provider: 'buddy', account: 'a', trigger: 'scheduler', outcome: 'ok' })
    expect(statSync(path).size).toBeLessThan(512 * 1024)
    /** 刚写的那条必须还在 */
    expect(readFileSync(path, 'utf8')).toContain('"account":"a"')
  })

  it('★★★ 写入失败**绝不抛错**（磁盘/权限问题不得影响续期）', () => {
    /**
     * ⚠️ 审计是**诊断设施**，不是功能路径。把 DSH_HOME 指到一个
     *    「看起来像目录但其实是文件」的路径，mkdir 必然失败 ⇒ 必须静默。
     */
    const bogus = join(sandbox, 'not-a-dir')
    writeFileSync(bogus, 'x', 'utf8')
    process.env.DSH_HOME = bogus
    expect(() => appendRefreshAudit({
      at: Date.now(), provider: 'buddy', account: 'a', trigger: 'scheduler', outcome: 'ok',
    })).not.toThrow()
  })

  it('★★ 目录不存在时自动创建', () => {
    expect(existsSync(join(sandbox, 'jet-hub'))).toBe(false)
    logRefreshAttempt({ provider: 'buddy', account: 'a', trigger: 'manual', outcome: 'ok' })
    expect(existsSync(join(sandbox, 'jet-hub'))).toBe(true)
  })
})
