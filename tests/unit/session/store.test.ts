import { describe, it, expect, vi, afterEach } from 'vitest'

import { InMemorySessionStore } from '../../../src/session'
import type { SessionRecord } from '../../../src/session'

function makeRecord(overrides: Partial<SessionRecord> = {}): SessionRecord {
  return {
    sessionType: 'test-session',
    currentState: 'step1',
    data: { foo: 'bar' },
    expiresAt: Date.now() + 60_000,
    ...overrides,
  }
}

describe('InMemorySessionStore', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('set 后 get 返回同一记录', async () => {
    const store = new InMemorySessionStore()
    const record = makeRecord()

    await store.set('k1', record, 60_000)

    expect(await store.get('k1')).toEqual(record)
  })

  it('未写入的 key 返回 undefined', async () => {
    const store = new InMemorySessionStore()
    expect(await store.get('missing')).toBeUndefined()
  })

  it('delete 后 get 返回 undefined', async () => {
    const store = new InMemorySessionStore()
    await store.set('k1', makeRecord(), 60_000)

    await store.delete('k1')

    expect(await store.get('k1')).toBeUndefined()
  })

  it('delete 不存在的 key 不抛错', async () => {
    const store = new InMemorySessionStore()
    await expect(store.delete('missing')).resolves.toBeUndefined()
  })

  it('同 key 重复 set 时后者覆盖前者', async () => {
    const store = new InMemorySessionStore()
    await store.set('k1', makeRecord({ currentState: 'step1' }), 60_000)
    await store.set('k1', makeRecord({ currentState: 'step2' }), 60_000)

    expect((await store.get('k1'))?.currentState).toBe('step2')
  })

  // 惰性过期：TTL 到期的记录在 get 时被清除并按「不存在」处理，
  // 不依赖后台定时清理（进程内 Map 与 Redis TTL 行为对齐）。
  it('TTL 到期后 get 返回 undefined 并清除记录', async () => {
    vi.useFakeTimers()
    const store = new InMemorySessionStore()
    await store.set('k1', makeRecord(), 1000)

    expect(await store.get('k1')).toBeDefined()

    vi.advanceTimersByTime(1001)

    expect(await store.get('k1')).toBeUndefined()
    // 已被清除：list 也看不到
    expect(await store.list()).toEqual([])
  })

  it('TTL 边界（正好到期）视为已过期', async () => {
    vi.useFakeTimers()
    const store = new InMemorySessionStore()
    await store.set('k1', makeRecord(), 1000)

    vi.advanceTimersByTime(1000)

    expect(await store.get('k1')).toBeUndefined()
  })

  it('list 返回全部未过期 key', async () => {
    const store = new InMemorySessionStore()
    await store.set('a', makeRecord(), 60_000)
    await store.set('b', makeRecord(), 60_000)

    expect((await store.list()).sort()).toEqual(['a', 'b'])
  })

  it('list 跳过并清除已过期 key，只返回存活的', async () => {
    vi.useFakeTimers()
    const store = new InMemorySessionStore()
    await store.set('short', makeRecord(), 1000)
    await store.set('long', makeRecord(), 60_000)

    vi.advanceTimersByTime(1001)

    expect(await store.list()).toEqual(['long'])
    // 过期项已在 list 内被清除，再查确认
    expect(await store.get('short')).toBeUndefined()
  })

  it('空 store 的 list 返回空数组', async () => {
    const store = new InMemorySessionStore()
    expect(await store.list()).toEqual([])
  })
})
