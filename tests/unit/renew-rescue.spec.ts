/**
 * `renew-rescue` 的行为用例：抢救必须真的落盘，且不拖垮续期。
 *
 * ## 为什么这条必须有
 *
 * 这是「200 但解析失败 ⇒ 新令牌丢失 ⇒ 账号报废」的**唯一补救通道**。
 * 若它自己静默失败，那 5 个账号被杀的形态会再次无声重演。
 */
import { describe, expect, it } from 'vitest'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { rescueRenewResponse } from '../../src/renew-rescue.js'

/** 造一个临时 home（不污染真实 `~/.dsh`）。 */
function makeHome(): string {
  return mkdtempSync(join(tmpdir(), 'renew-rescue-'))
}

describe('rescueRenewResponse：200 后解析失败的抢救通道', () => {
  it('★★★ 必须把原文落盘到 renew-rescue 目录', async () => {
    const home = makeHome()
    try {
      const raw = '{"device_token":"SECRET-XYZ","refresh_token":"RT-2"}'
      const r = await rescueRenewResponse({
        provider: 'cline',
        accountId: 'cline-abc',
        rawText: raw,
        reason: '续期响应不是 JSON',
        home,
      })

      expect(r.saved, '必须落盘成功').toBe(true)
      expect(r.path, '必须返回路径').toBeTruthy()
      /** 目录里应有原文 + meta 两个文件。 */
      const dir = join(home, '.dsh', 'jet-hub', 'renew-rescue')
      const files = readdirSync(dir)
      expect(files.length, '原文 + meta').toBe(2)
      const bodyFile = files.find((f) => f.endsWith('.json') && !f.endsWith('.meta.json'))!
      expect(readFileSync(join(dir, bodyFile), 'utf8'), '★★★ 原文必须逐字节保留').toBe(raw)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('★★★ meta 必须记录 provider / accountId / reason', async () => {
    const home = makeHome()
    try {
      await rescueRenewResponse({
        provider: 'qoder',
        accountId: 'qoder-x1',
        rawText: 'oops',
        reason: '缺少访问令牌',
        home,
      })
      const dir = join(home, '.dsh', 'jet-hub', 'renew-rescue')
      const metaFile = readdirSync(dir).find((f) => f.endsWith('.meta.json'))!
      const meta = JSON.parse(readFileSync(join(dir, metaFile), 'utf8'))
      expect(meta.provider).toBe('qoder')
      expect(meta.accountId).toBe('qoder-x1')
      expect(meta.reason).toContain('缺少访问令牌')
      expect(typeof meta.savedAt).toBe('string')
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('★★ 文件名必须安全（accountId 里的怪字符被替换）', async () => {
    const home = makeHome()
    try {
      await rescueRenewResponse({
        provider: 'trae',
        accountId: '../../etc/passwd',
        rawText: 'x',
        reason: 'r',
        home,
      })
      const dir = join(home, '.dsh', 'jet-hub', 'renew-rescue')
      for (const f of readdirSync(dir)) {
        expect(f, '文件名不得含路径分隔符').not.toContain('/')
        expect(f).not.toContain('..')
      }
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('★★★ 落盘失败必须静默（不得让续期本身崩掉）', async () => {
    /** 传一个不可能创建的路径（把 home 指向一个文件而非目录）。 */
    const bad = join(tmpdir(), 'renew-rescue-not-a-dir-' + Date.now())
    const fs = await import('node:fs')
    fs.writeFileSync(bad, 'x')
    try {
      const r = await rescueRenewResponse({
        provider: 'cline',
        accountId: 'a',
        rawText: 'x',
        reason: 'r',
        home: bad,
      })
      expect(r.saved, '必须返回 saved:false 而不是抛错').toBe(false)
    } finally {
      rmSync(bad, { force: true })
    }
  })

  it('★ 同一账号只保留最近 3 份（防目录无限增长）', async () => {
    const home = makeHome()
    try {
      for (let i = 0; i < 5; i += 1) {
        await rescueRenewResponse({
          provider: 'cline',
          accountId: 'same',
          rawText: 'body' + i,
          reason: 'r',
          home,
        })
        /** 文件名带毫秒时间戳，同一毫秒会重名 ⇒ 隔 2ms 保证唯一。 */
        await new Promise((r) => setTimeout(r, 2))
      }
      const dir = join(home, '.dsh', 'jet-hub', 'renew-rescue')
      const bodies = readdirSync(dir).filter((f) => f.endsWith('.json') && !f.endsWith('.meta.json'))
      expect(bodies.length, '最多保留 3 份').toBeLessThanOrEqual(3)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})

describe('★ 测试隔离：不得污染真实 ~/.dsh', () => {
  /**
   * 2026-12-01 事故：本模块第一版直接 `homedir()` 落盘，跑 vitest 时
   * 在用户真实目录写进 10 个测试替身文件（含令牌）。
   */
  it('★★★ 测试环境下、未显式给 home ⇒ 必须**不落盘**', async () => {
    /** 不传 home ⇒ 走默认路径分支。 */
    const r = await rescueRenewResponse({
      provider: 'cline',
      accountId: 'should-not-be-written',
      rawText: '{"x":1}',
      reason: '测试隔离验证',
    })
    expect(r.saved, '测试环境默认不得落盘').toBe(false)
    expect(r.path, '不该返回路径').toBeUndefined()
  })

  it('★★ 显式给 home（临时目录）⇒ 照常落盘（用例自己的沙箱）', async () => {
    const home = makeHome()
    try {
      const r = await rescueRenewResponse({
        provider: 'cline',
        accountId: 'sandboxed',
        rawText: 'x',
        reason: 'r',
        home,
      })
      expect(r.saved, '显式沙箱必须能写').toBe(true)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})
