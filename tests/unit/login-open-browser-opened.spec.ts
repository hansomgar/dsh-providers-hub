/**
 * ★★★ **统一「宿主代开登录页」入口 `openBrowserOpened`**（2026-12-05 用户要求）。
 *
 * ## 用户原话
 *
 * > 「现在 officeace 是自动打开浏览器的开关开启时，它是调用默认浏览器的无痕
 * >  模式打开的，把它删除了，改成直接调用默认浏览器打开就行。检查全部供应商，
 * >  凡是需要自动打开浏览器的方式，都是直接调用默认浏览器打开；凡是自动打开
 * >  浏览器的开关关闭后，就只复制打开链接不调用浏览器打开。」
 *
 * ## 三条不变量
 *
 * | # | 不变量 | 违反的后果 |
 * |---|---|---|
 * | 1 | **开关开** ⇒ 打开系统默认浏览器，返回 `true` | 用户点了「新建账号」没反应 |
 * | 2 | **开关关** ⇒ **不 spawn**，返回 `true` | 与「关闭后不调用浏览器」直接冲突 |
 * | 3 | 返回值恒 `true`（空 URL 除外） | 客户端按 `=== true` 跳过自己那次 `window.open`；返回 `false` 会让它**自己开一个** |
 *
 * ⚠️ 第 3 条是本次改动的关键：`incognitoOpened` 这个字段名沿用旧契约，但
 * **语义已变成「宿主已处理（开或按开关不开）」**。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** `openBrowser` 会被 spy 掉 —— 否则测试会真的在你的桌面上弹浏览器。 */
const spawnCalls: Array<{ cmd: string; args: readonly string[] }> = []

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  return {
    ...actual,
    spawn: ((cmd: string, args: readonly string[]) => {
      spawnCalls.push({ cmd, args })
      return { on: () => {}, unref: () => {} }
    }) as never,
    execFile: ((cmd: string, args: readonly string[]) => {
      spawnCalls.push({ cmd, args })
      return {} as never
    }) as never,
  }
})

const loginPreferences = await import('../../src/login-preferences.js')
const { openBrowserOpened } = await import('../../src/login.js')

/** 记录/恢复测试环境中我们改动的环境变量。 */
let originalNodeEnv: string | undefined

beforeEach(() => {
  spawnCalls.length = 0
  originalNodeEnv = process.env.NODE_ENV
})

afterEach(() => {
  if (originalNodeEnv === undefined) delete process.env.NODE_ENV
  else process.env.NODE_ENV = originalNodeEnv
  loginPreferences.configureAutoOpenBrowserEnabled(undefined)
})

describe('★★★ openBrowserOpened：统一入口的三条不变量', () => {
  it('★★★ 开关**开** ⇒ 真去 spawn 系统默认浏览器', () => {
    /**
     * ⚠️ 必须把 `NODE_ENV` 从 `test` 挪开：函数里有测试断路器
     *（真实理由：否则跑一次 `pnpm test` 就在用户桌面上弹一个窗口）。
     * 挪开后才能真正观测「开关开 ⇒ 打开浏览器」。
     */
    process.env.NODE_ENV = 'production'
    loginPreferences.configureAutoOpenBrowserEnabled(() => true)
    const opened = openBrowserOpened('https://example.com/login?x=1')
    expect(opened, '★ 开关开时返回 true（宿主已处理）').toBe(true)
    expect(spawnCalls.length, '★★★ 必须真的调用了打开器').toBe(1)
    const call = spawnCalls[0]!
    /**
     * ⚠️ **不得带任何无痕参数**（这是本次决策的核心）。
     * Windows 走 `cmd /c start`，POSIX 走 `open` / `xdg-open`。
     */
    const flat = [call.cmd, ...call.args].join(' ')
    expect(flat, '★★★ 不得出现 --incognito').not.toContain('incognito')
    expect(flat, '★★★ 不得出现 --user-data-dir（无痕专用）').not.toContain('user-data-dir')
    expect(flat, '★★★ 不得出现 -private-window（Firefox 无痕）').not.toContain('private-window')
    expect(flat, '★ URL 必须原样传给打开器').toContain('https://example.com/login?x=1')
  })

  it('★★★ 开关**关** ⇒ 不 spawn，但仍返回 true', () => {
    process.env.NODE_ENV = 'production'
    loginPreferences.configureAutoOpenBrowserEnabled(() => false)
    const opened = openBrowserOpened('https://example.com/login')
    expect(spawnCalls.length, '★★★ 关闭后绝不能 spawn').toBe(0)
    /**
     * ⚠️⚠️ 这是最容易写错的一格：返回 `false` 会让客户端**自己**开一个窗口，
     * 与「关闭后只复制链接、不调用浏览器」直接冲突。
     */
    expect(opened, '★★★ 关闭时也必须返回 true（告诉客户端「别再自己开」）').toBe(true)
  })

  it('★★★ 测试环境断路器：不 spawn，但仍返回 true', () => {
    /**
     * 真实理由：若干用例会走真实的 `account.create` RPC、桩 URL 是
     * `https://…/stub` ⇒ 不加断路器就会在用户桌面上弹窗。
     * ⚠️ 返回 `true` 而不是 `false`：单测要断言的正是「宿主已处理」这个契约。
     */
    process.env.NODE_ENV = 'test'
    loginPreferences.configureAutoOpenBrowserEnabled(() => true)
    expect(openBrowserOpened('https://example.com/stub')).toBe(true)
    expect(spawnCalls.length, '★ 测试环境不得真开窗').toBe(0)
  })

  it('★★ 空 URL ⇒ 返回 false（没什么可开的）', () => {
    process.env.NODE_ENV = 'production'
    loginPreferences.configureAutoOpenBrowserEnabled(() => true)
    expect(openBrowserOpened('')).toBe(false)
    expect(spawnCalls.length).toBe(0)
  })

  it('★★ 开关来源抛错 ⇒ 按开启处理（绝不让读取失败静默关闭功能）', () => {
    /**
     * ⚠️ 与 `autoOpenBrowserEnabled` 自己的契约一致（`catch` 里返回 `true`）。
     * 这条守的是「上层不要另写一套判据」。
     */
    process.env.NODE_ENV = 'production'
    loginPreferences.configureAutoOpenBrowserEnabled(() => {
      throw new Error('preferences read failed')
    })
    expect(openBrowserOpened('https://example.com/x')).toBe(true)
    expect(spawnCalls.length, '★ 读取失败按开启处理 ⇒ 仍打开').toBe(1)
  })
})
