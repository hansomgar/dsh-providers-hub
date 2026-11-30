/**
 * 探针的 home 解析必须与 `jet-hub-store` 的 `resolveJetHubHome` **同序**。
 *
 * ## 为什么这条用例必须存在（真实踩坑）
 *
 * 探针第一版直接读 `process.env.DSH_HOME` 拼路径，**连续三轮重启都没产出文件**。
 * 最后靠写在 `TEMP` 的存活标记才看清真相：
 *
 * ```json
 * { "env": { "DSH_HOME": null, "cwd": "C:\\Users\\HSG\\.dsh\\profiles\\desktop" } }
 * ```
 *
 * ⇒ 插件运行时进程里**没有 `DSH_HOME`**（那是 shell/CLI 层的变量），
 *   真源是 `profileContext.home`。`state.json` 一直能写，正因为它走
 *   `resolveJetHubHome(ctx)`。
 *
 * ⇒ 本用例把「两者对同一 ctx 给出同一目录」钉死。任一实现漂移都会红。
 */
import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { resolveProbeHome } from '../../src/llm-adapters-order.js'
import { resolveJetHubHome } from '../../src/jet-hub-store.js'

/** 造一个只实现 `get(service)` 的最小 ctx。 */
function ctxWith(services: Record<string, unknown>): unknown {
  return { get: (name: string) => services[name] }
}

describe('探针 home 解析与 store 同序', () => {
  const savedEnv = { ...process.env }
  beforeEach(() => {
    delete process.env.DSH_JET_HUB_STATE_DIR
    delete process.env.DSH_HOME
  })
  afterEach(() => {
    process.env = { ...savedEnv }
  })

  it('★★ profileContext.home 优先（这是真实生效的那一层）', () => {
    const ctx = ctxWith({ profileContext: { home: 'C:/fake/profile/home' } })
    expect(resolveProbeHome(ctx)).toBe('C:/fake/profile/home')
    expect(resolveJetHubHome(ctx as never)).toBe('C:/fake/profile/home')
  })

  it('★★ DSH_JET_HUB_STATE_DIR 覆盖一切', () => {
    process.env.DSH_JET_HUB_STATE_DIR = 'C:/fake/state/dir'
    const ctx = ctxWith({ profileContext: { home: 'C:/fake/profile/home' } })
    expect(resolveProbeHome(ctx)).toBe('C:/fake/state/dir')
    expect(resolveJetHubHome(ctx as never)).toBe('C:/fake/state/dir')
  })

  it('★★ 没有 profileContext 时回落 DSH_HOME', () => {
    process.env.DSH_HOME = 'C:/fake/env/home'
    const ctx = ctxWith({})
    expect(resolveProbeHome(ctx)).toBe('C:/fake/env/home')
    expect(resolveJetHubHome(ctx as never)).toBe('C:/fake/env/home')
  })

  it('★★ 全都没有时回落 ~/.dsh（且永不返回 undefined）', () => {
    const ctx = ctxWith({})
    const expected = join(homedir(), '.dsh')
    expect(resolveProbeHome(ctx)).toBe(expected)
    expect(resolveJetHubHome(ctx as never)).toBe(expected)
  })

  it('★★ 三者对同一 ctx 结果必须一致（防漂移，逐格对拍）', () => {
    const cases: unknown[] = [
      ctxWith({ profileContext: { home: 'C:/a' } }),
      ctxWith({}),
      undefined,
      null,
      { get: () => undefined },
      { /* 无 get */ },
    ]
    for (const ctx of cases) {
      const probe = resolveProbeHome(ctx)
      const store = resolveJetHubHome(ctx as never)
      expect(probe, 'ctx=' + JSON.stringify(ctx)).toBe(store)
    }
  })

  it('★ ctx.get 抛错时不得让探针抛出（静默回落）', () => {
    const throwing = { get: () => { throw new Error('boom') } }
    expect(() => resolveProbeHome(throwing)).not.toThrow()
    expect(resolveProbeHome(throwing)).toBe(join(homedir(), '.dsh'))
  })
})
