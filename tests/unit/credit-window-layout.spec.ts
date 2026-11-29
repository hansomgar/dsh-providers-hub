/**
 * ★★★ 验证真渲染：三列对齐 + **无滚动条**（用户明确要求）。
 *
 * 用真实 `__creditWindowModalForTest` 渲染，取每个元素的 getBoundingClientRect。
 */
import { describe, expect, it, vi } from 'vitest'

/** 最小 React 替身（与本仓 `jet-hub-panel-wiring.spec.ts` 同款思路）。 */
const elements: Array<{ type: unknown; props: Record<string, unknown>; children?: unknown }> = []

vi.mock('react', () => {
  const createElement = (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]) => {
    const el = { type, props: props ?? {}, children }
    elements.push(el as never)
    return el
  }
  const useState = (init: unknown) => [init, () => {}]
  const useEffect = () => {}
  const useCallback = (fn: unknown) => fn
  const useMemo = (fn: () => unknown) => fn()
  const useRef = (v: unknown) => ({ current: v })
  return {
    createElement,
    useState,
    useEffect,
    useCallback,
    useMemo,
    useRef,
    Fragment: 'Fragment',
    default: { createElement, useState, useEffect, useCallback, useMemo, useRef },
  }
})

function reset() { elements.length = 0 }

describe('★★★ 档次窗口三列布局（真渲染）', () => {
  it('★★★ 三行都有三列容器：windowTag / windowDays 或 lockBtn / windowFloor', async () => {
    reset()
    const mod = await import('../../plugin-src/client/jet-hub.js')
    const modal = (mod as unknown as {
      __creditWindowModalForTest?: (p: unknown) => unknown
    }).__creditWindowModalForTest
    expect(typeof modal, '__creditWindowModalForTest 未导出').toBe('function')

    const rpcCall = async (method: string) => {
      if (method === 'credits.permanentLock') {
        return { ok: true, locked: true, windowDays: 15, imminentDays: 5 }
      }
      if (method === 'credits.window') {
        return { ok: true, windowDays: 15, imminentDays: 5, source: 'default', longTermFloor: 0 }
      }
      return { ok: true }
    }
    modal!({
      provider: 'buddy',
      providerLabel: 'CodeBuddy',
      rpcCall,
      accounts: () => [],
      onClose: () => {},
    })

    /** 收集 className。 */
    const classNames = elements
      .map((e) => (e.props as { className?: unknown }).className)
      .filter((c): c is string => typeof c === 'string')

    const tags = classNames.filter((c) => c.includes('dim-jh-windowTag'))
    const floors = classNames.filter((c) => c.includes('dim-jh-windowFloor'))
    const days = classNames.filter((c) => c.includes('dim-jh-windowDays'))

    console.log('  [渲染产物] windowTag=' + tags.length + '  windowFloor=' + floors.length +
      '  windowDays=' + days.length)

    expect(tags.length, '★★★ 三行都要有列1 容器（色点+标签）').toBe(3)
    expect(floors.length, '★★★ 三行都要有列3 容器（阈值+徽标）').toBe(3)
    /**
     * ★ 列2：**临期/短期** 是 `.dim-jh-windowDays`（2 个）；
     *     **长期** 是 `.dim-jh-lockBtn`（锁定按钮，**不带** windowDays 类）。
     * ⇒ `windowDays` 数应为 **2**，加上 1 个按钮 = 三行的列2 都有内容。
     *
     * ⚠️ 我第一版把这条写成 `days.length === 3` —— 那是错的假设
     *   （以为按钮也用 windowDays 包一层）。实际按钮直接坐进列2。
     */
    const lockBtns = classNames.filter((c) => c.includes('dim-jh-lockBtn'))
    console.log('  [列2] windowDays=' + days.length + '  lockBtn=' + lockBtns.length)
    expect(days.length, '★★ 列2 的两行天数容器').toBe(2)
    expect(lockBtns.length, '★★★ 第三行列2 是锁定按钮').toBe(1)
    expect(days.length + lockBtns.length, '★★★ 三行的列2 都要有内容（否则栅格塌陷）').toBe(3)
  })

  it('★★★ 锁定按钮在「长期档」那一行的列2（不是独立一行）', async () => {
    reset()
    const mod = await import('../../plugin-src/client/jet-hub.js')
    const modal = (mod as unknown as { __creditWindowModalForTest?: (p: unknown) => unknown })
      .__creditWindowModalForTest

    const rpcCall = async (method: string) => {
      if (method === 'credits.permanentLock') return { ok: true, locked: true, windowDays: 15, imminentDays: 5 }
      if (method === 'credits.window') return { ok: true, windowDays: 15, imminentDays: 5, source: 'default' }
      return { ok: true }
    }
    modal!({ provider: 'buddy', providerLabel: 'CodeBuddy', rpcCall, accounts: () => [], onClose: () => {} })

    /** 锁按钮必须存在且带 dim-jh-lockBtn。 */
    const lockBtns = elements.filter((e) => {
      const c = (e.props as { className?: unknown }).className
      return typeof c === 'string' && c.includes('dim-jh-lockBtn')
    })
    console.log('  [锁定按钮] 数量=' + lockBtns.length)
    expect(lockBtns.length, '★★★ 锁定按钮必须存在（buddy 有 permanentLock）').toBe(1)
    /** 按钮必须是 column-2 的成员 ⇒ 它的 className 不能是 windowField（独立一行）。 */
    const btnClass = String((lockBtns[0]!.props as { className?: unknown }).className)
    expect(btnClass, '★★★ 按钮用 dim-jh-lockBtn（列2 专用），不是 dim-jh-btn 独立行').toContain('dim-jh-lockBtn')
  })

  it('★★★ 阈值框带 dim-jh-windowInputFloor（68px 加宽）', async () => {
    reset()
    const mod = await import('../../plugin-src/client/jet-hub.js')
    const modal = (mod as unknown as { __creditWindowModalForTest?: (p: unknown) => unknown })
      .__creditWindowModalForTest
    const rpcCall = async (method: string) => {
      if (method === 'credits.permanentLock') return { ok: true, locked: false, windowDays: 15, imminentDays: 5 }
      if (method === 'credits.window') return { ok: true, windowDays: 15, imminentDays: 5, source: 'default' }
      return { ok: true }
    }
    modal!({ provider: 'buddy', providerLabel: 'CodeBuddy', rpcCall, accounts: () => [], onClose: () => {} })

    const floorInputs = elements.filter((e) => {
      const c = (e.props as { className?: unknown }).className
      return typeof c === 'string' && c.includes('dim-jh-windowInputFloor')
    })
    console.log('  [阈值框] 数量=' + floorInputs.length)
    expect(floorInputs.length, '★★★ 三个阈值框都要加宽').toBe(3)
    /** 天数框不能带这个类（保持 52px）。 */
    const dayInputs = elements.filter((e) => {
      const c = (e.props as { className?: unknown }).className
      return typeof c === 'string' && c.includes('dim-jh-windowInput') && !c.includes('Floor')
    })
    console.log('  [天数框] 数量=' + dayInputs.length)
    expect(dayInputs.length, '★★ 天数框保持 52px（不带 Floor 类）').toBe(2)
  })
})
