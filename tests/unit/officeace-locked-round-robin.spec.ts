/**
 * ★★★ 锁定态回归守卫：officeace 的「同档次内循环请求」必须走八档选号。
 *
 * 根因（2026-12-07 用户实测截图）：officeace 在 `permanent-locks.json` 里为 true，
 * 走 `officeace-lock.ts` 的**锁定路径**。该路径原先按池顺序 for 遍历、
 * 第一个有临期额度的号就返回 ⇒ 即使 8 个账号同档，也永远只用池首。
 *
 * 本文件钉住：
 *  ① 锁定 + 开关开 ⇒ 调 `resolveByTier`，不走旧遍历；
 *  ② 锁定 + 开关关 ⇒ **零回归**，仍走旧遍历；
 *  ③ 回调缺席（旧嵌入方/单测替身）⇒ 仍走旧遍历；
 *  ④ 回调选不到 ⇒ 回落旧错误分支，不吞掉原因。
 */
import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createOfficeAceCredentialProvider } from '../../src/officeace-lock.js'

const ROOT = join(import.meta.dirname, '../..')
const INDEX = readFileSync(join(ROOT, 'src/index.ts'), 'utf8')
  .replace(/(^|[^:])\/\/[^\n]*/g, (_, p: string) => p)
  .replace(/\/\*[\s\S]*?\*\//g, '')
const LOCK = readFileSync(join(ROOT, 'src/officeace-lock.ts'), 'utf8')
  .replace(/(^|[^:])\/\/[^\n]*/g, (_, p: string) => p)
  .replace(/\/\*[\s\S]*?\*\//g, '')

/** 最小可用凭据（只读结构，不发网络）。 */
const CRED = {
  modelAppKey: 'k',
  modelAppSecret: 's',
  access: 'a',
  secret: 'b',
  securityToken: 't',
  refreshToken: 'r',
}

function makeDeps(overrides = {}) {
  return {
    permanentLocked: () => true,
    sameTierRoundRobin: () => true,
    resolveByTier: vi.fn(async () => CRED),
    resolveUnlocked: vi.fn(async () => undefined),
    readCredential: vi.fn(async () => CRED),
    readStoredCredential: vi.fn(() => CRED),
    accounts: vi.fn(() => []),
    summaryOf: vi.fn(async () => ({ ok: false, error: '测试不走上游' })),
    ...overrides,
  }
}

describe('★★★ officeace 锁定态 + 同档循环', () => {
  it('★★★ 开关开 ⇒ 调 resolveByTier，且**不走旧遍历**', async () => {
    const deps = makeDeps()
    const provider = createOfficeAceCredentialProvider(deps)
    const got = await provider('session-x')
    expect(got).toBe(CRED)
    expect(deps.resolveByTier, '★★★ 必须调用八档选号回调').toHaveBeenCalledWith('session-x')
    expect(deps.accounts, '★★ 不应再读旧遍历的账号清单').not.toHaveBeenCalled()
    expect(deps.readCredential, '★★ 不应再按池顺序读凭据').not.toHaveBeenCalled()
  })

  it('★★★ 开关关 ⇒ 不调用回调（零回归）', async () => {
    const deps = makeDeps({ sameTierRoundRobin: () => false })
    const provider = createOfficeAceCredentialProvider(deps)
    /** 旧路径在 accounts=[] 时会读兼容单凭据；summaryOf 失败会抛 unknown，但不应走新回调 */
    await expect(provider('session-x')).rejects.toThrow()
    expect(deps.resolveByTier, '★★★ 开关关闭时不得走新分支').not.toHaveBeenCalled()
  })

  it('★★★ 回调缺席（旧嵌入方）⇒ 走旧遍历，不抛 TypeError', async () => {
    const deps = makeDeps({ resolveByTier: undefined })
    const provider = createOfficeAceCredentialProvider(deps)
    await expect(provider('session-x')).rejects.toThrow()
    /** 真正的断言是「能走到旧错误分支」而不是 `deps.resolveByTier is not a function` */
    expect(deps.readStoredCredential, '★ 旧兼容路径仍应被读取').toHaveBeenCalled()
  })

  it('★★★ 回调选不到 ⇒ 回落旧错误分支，不返回 undefined 冒充成功', async () => {
    const deps = makeDeps({ resolveByTier: vi.fn(async () => undefined) })
    const provider = createOfficeAceCredentialProvider(deps)
    await expect(provider('session-x')).rejects.toThrow()
    expect(deps.resolveByTier).toHaveBeenCalled()
    expect(deps.readStoredCredential, '★ 选不到必须继续走旧错误分支').toHaveBeenCalled()
  })

  it('★★★ 未锁定 ⇒ 仍走 resolveUnlocked，不受新分支影响', async () => {
    const deps = makeDeps({ permanentLocked: () => false })
    const provider = createOfficeAceCredentialProvider(deps)
    await provider('session-x')
    expect(deps.resolveUnlocked).toHaveBeenCalledWith('session-x')
    expect(deps.resolveByTier, '★ 未锁定不得走锁定专用分支').not.toHaveBeenCalled()
  })
})

describe('★★★ 接线守卫：锁定路径不得再被漏接', () => {
  it('★★★ index.ts 必须把锁定态接到 `resolveOfficeAceCredential(sessionId, false)`', () => {
    /**
     * 第二参 `false` 是锁定语义本体：禁烧永久 + 禁未知降级 + 禁回落池首。
     * 若只传 sessionId，就退化成未锁定行为（与本次 bug 同形）。
     */
    expect(INDEX, '★★★ 必须有 resolveByTier 回调').toMatch(
      /resolveByTier:\s*async\s*\(sessionId\)\s*=>\s*resolveOfficeAceCredential\(sessionId,\s*false\)/,
    )
    expect(INDEX, '★★★ 必须把开关读法注入进去').toMatch(
      /sameTierRoundRobin:\s*\(\)\s*=>\s*pool\.sameTierRoundRobin\(OFFICEACE\.id\)/,
    )
  })

  it('★★★ officeace-lock.ts 只在「锁定 + 开关开」时调用新分支', () => {
    expect(LOCK, '★★ 必须有开关判据').toMatch(
      /deps\.sameTierRoundRobin\?\.\(\)\s*===\s*true\s*&&\s*deps\.resolveByTier\s*!==\s*undefined/,
    )
    /** 反向：新分支必须位于 permanentLocked 早退之后，否则未锁定也会被影响 */
    const early = LOCK.indexOf('if (!deps.permanentLocked())')
    const branch = LOCK.indexOf('deps.resolveByTier(sessionId)')
    expect(early).toBeGreaterThan(0)
    expect(branch).toBeGreaterThan(early)
  })
})
