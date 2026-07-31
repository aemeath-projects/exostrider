/**
 * 日志广播鲁棒性测试 —— 大批量日志下广播不丢条、多订阅者一致、双写互不干扰。
 */

import { describe, expect, it, vi } from 'vitest'

import { createLogger, logBroadcaster } from '../../src/logger'

/** 等待 pino 异步流冲刷完成。 */
function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 100))
}

/** 在 listener 生命周期内写入日志并返回收到的条目数组。 */
async function collectBroadcasts(
  write: (log: ReturnType<typeof createLogger>) => void,
  options: Parameters<typeof createLogger>[0],
): Promise<unknown[]> {
  const received: unknown[] = []
  const listener = (entry: unknown) => received.push(entry)
  logBroadcaster.on('log', listener)
  try {
    const log = createLogger({ level: 'info', windowsCompat: false, ...options })
    write(log)
    await flush()
  } finally {
    logBroadcaster.off('log', listener)
  }
  return received
}

describe('日志广播鲁棒性', () => {
  it('500 条并发日志全部广播，无丢失', async () => {
    const received = await collectBroadcasts(
      (log) => {
        for (let i = 0; i < 500; i++) {
          log.info(`msg-${i}`)
        }
      },
      { format: 'console', broadcast: true },
    )
    expect(received).toHaveLength(500)
    // 每条消息都收到
    for (let i = 0; i < 500; i++) {
      expect(received.some((e) => (e as { msg?: string }).msg === `msg-${i}`)).toBe(true)
    }
  })

  it('多个订阅者收到一致的广播条目', async () => {
    const receivedA: unknown[] = []
    const receivedB: unknown[] = []
    const listenerA = (e: unknown) => receivedA.push(e)
    const listenerB = (e: unknown) => receivedB.push(e)
    logBroadcaster.on('log', listenerA)
    logBroadcaster.on('log', listenerB)
    try {
      const log = createLogger({ format: 'json', level: 'info' })
      for (let i = 0; i < 100; i++) log.info(`multi-${i}`)
      await flush()
    } finally {
      logBroadcaster.off('log', listenerA)
      logBroadcaster.off('log', listenerB)
    }
    expect(receivedA).toHaveLength(100)
    expect(receivedB).toHaveLength(100)
    expect(receivedA.map((e) => (e as { msg?: string }).msg)).toEqual(
      receivedB.map((e) => (e as { msg?: string }).msg),
    )
  })

  it('广播期间移除一个订阅者不影响其他订阅者', async () => {
    const receivedA: unknown[] = []
    const receivedB: unknown[] = []
    const listenerA = (e: unknown) => receivedA.push(e)
    const listenerB = (e: unknown) => receivedB.push(e)
    logBroadcaster.on('log', listenerA)
    logBroadcaster.on('log', listenerB)
    try {
      const log = createLogger({ format: 'console', level: 'info', broadcast: true })
      log.info('before-unsubscribe')
      await flush()
      logBroadcaster.off('log', listenerA) // 中途退订
      log.info('after-unsubscribe')
      await flush()
    } finally {
      logBroadcaster.off('log', listenerA)
      logBroadcaster.off('log', listenerB)
    }
    // A 只收到退订前的一条，B 收到全部两条
    expect(receivedA).toHaveLength(1)
    expect(receivedB).toHaveLength(2)
  })

  it('console + broadcast 双写：stdout 逐行格式化，广播逐条完整', async () => {
    const writes: Buffer[] = []
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      writes.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
      return true
    })
    try {
      const received = await collectBroadcasts(
        (log) => {
          for (let i = 0; i < 50; i++) log.info({ idx: i }, 'dual-stress')
        },
        { format: 'console', broadcast: true },
      )
      // stdout 每行一条（50 条 + 可能的换行边界）
      const stdoutText = Buffer.concat(writes).toString()
      const lines = stdoutText.split('\n').filter((l) => l.length > 0)
      expect(lines.length).toBeGreaterThanOrEqual(50)
      // 广播逐条完整，键值对不被格式破坏
      expect(received).toHaveLength(50)
      expect(received[0]).toMatchObject({ msg: 'dual-stress', idx: 0 })
    } finally {
      spy.mockRestore()
    }
  })
})
