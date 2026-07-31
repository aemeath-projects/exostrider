/**
 * 事件多播鲁棒性测试 —— 真实 CompositeHandlerMapping 下多播 handler
 * 并发分发不丢、顺序稳定、异常隔离。
 */

import { describe, expect, it } from 'vitest'

import type { Context } from '../../src'
import { CompositeHandlerMapping, EventDispatcher } from '../../src/dispatch'
import type { HandlerMethod } from '../../src/dispatch'

type SimpleEvent = Record<string, unknown>
type SimpleApis = Record<string, unknown>
type Ctx = Context<SimpleEvent, SimpleApis>

/** 构造一个 event handler（matchConfig 固定匹配 { type: 'notice' }）。 */
function makeEventHandler(
  fn: (ctx: Ctx) => Promise<void> | void,
  overrides: Partial<HandlerMethod> = {},
): HandlerMethod {
  const instance = { handle: fn }
  return {
    instance,
    methodName: 'handle',
    handlerName: 'test',
    priority: 50,
    scope: 'all',
    permission: 0,
    mappingType: 'event',
    trigger: { matchConfig: { type: 'notice' } },
    interceptors: [],
    requiredBotCapability: null,
    ...overrides,
  }
}

/** 构造一个 command handler。 */
function makeCommandHandler(
  fn: (ctx: Ctx) => Promise<void> | void,
  overrides: Partial<HandlerMethod> = {},
): HandlerMethod {
  const instance = { handle: fn }
  return {
    instance,
    methodName: 'handle',
    handlerName: 'cmd',
    priority: 10,
    scope: 'all',
    permission: 0,
    mappingType: 'command',
    trigger: { cmd: 'hello', aliases: undefined },
    interceptors: [],
    requiredBotCapability: null,
    ...overrides,
  }
}

function makeDispatcher(handlers: HandlerMethod[]): EventDispatcher<SimpleEvent, SimpleApis> {
  const mapping = new CompositeHandlerMapping<SimpleEvent, SimpleApis>('/')
  for (const handler of handlers) mapping.register(handler)
  return new EventDispatcher<SimpleEvent, SimpleApis>({
    mapping,
    contextConfig: { textExtractor: (e) => String(e.text ?? '') },
  })
}

describe('事件多播鲁棒性', () => {
  it('200 次并发多播分发，两个同 config handler 均恰好执行 200 次', async () => {
    const counts = { a: 0, b: 0 }

    const dispatcher = makeDispatcher([
      makeEventHandler(
        async () => {
          counts.a++
        },
        { handlerName: 'a' },
      ),
      makeEventHandler(
        async () => {
          counts.b++
        },
        { handlerName: 'b' },
      ),
    ])

    const N = 200
    await Promise.all(Array.from({ length: N }, () => dispatcher.dispatch({ type: 'notice' }, {})))
    expect(counts.a).toBe(N)
    expect(counts.b).toBe(N)
  })

  it('并发下多播 handler 的每次执行顺序保持 priority 稳定', async () => {
    const sequences: string[][] = []

    const dispatcher = makeDispatcher([
      makeEventHandler(
        async (ctx) => {
          const seq = sequences[ctx.event.round as number]
          seq.push('slow')
        },
        { handlerName: 'slow', priority: 30 },
      ),
      makeEventHandler(
        async (ctx) => {
          const seq = sequences[ctx.event.round as number]
          seq.push('fast')
        },
        { handlerName: 'fast', priority: 10 },
      ),
    ])

    const N = 50
    for (let i = 0; i < N; i++) sequences.push([])
    await Promise.all(
      Array.from({ length: N }, (_, i) => dispatcher.dispatch({ type: 'notice', round: i }, {})),
    )

    // 每次分发内部 fast 都在 slow 之前（priority 升序）
    for (const seq of sequences) {
      expect(seq).toEqual(['fast', 'slow'])
    }
  })

  it('多播中随机 handler 抛错，其余 handler 计数完整（监听器隔离）', async () => {
    const survivorCount = { n: 0 }

    const dispatcher = makeDispatcher([
      makeEventHandler(
        async (ctx) => {
          if (ctx.event.boom === true) throw new Error('boom')
        },
        { handlerName: 'flaky' },
      ),
      makeEventHandler(
        async () => {
          survivorCount.n++
        },
        { handlerName: 'survivor' },
      ),
    ])

    const N = 200
    await Promise.all(
      Array.from({ length: N }, (_, i) =>
        dispatcher.dispatch({ type: 'notice', boom: i % 7 === 0 }, {}),
      ),
    )

    // flaky 抛出（i%7==0 的轮次）不影响 survivor 每次都被调用
    expect(survivorCount.n).toBe(N)
  })

  it('并发混合 command + event 多播，各自计数精确', async () => {
    const counts = { cmd: 0, event: 0 }

    const dispatcher = makeDispatcher([
      makeCommandHandler(async () => {
        counts.cmd++
      }),
      makeEventHandler(async () => {
        counts.event++
      }),
    ])

    const N = 100
    await Promise.all(
      Array.from({ length: N }, (_, i) =>
        dispatcher.dispatch({ type: 'notice', text: i % 2 === 0 ? '/hello' : 'plain' }, {}),
      ),
    )

    expect(counts.cmd).toBe(50) // 仅 /hello 命中 command
    expect(counts.event).toBe(N) // 事件字段恒定命中
  })

  it('多播 handler 与 scope 过滤在并发下正确隔离', async () => {
    const counts = { group: 0, all: 0 }

    // 注入 scopeExtractor，事件携带 scope
    const mapping = new CompositeHandlerMapping<SimpleEvent, SimpleApis>('/')
    const handlers = [
      makeEventHandler(
        async () => {
          counts.group++
        },
        { handlerName: 'group', scope: 'group' },
      ),
      makeEventHandler(
        async () => {
          counts.all++
        },
        { handlerName: 'all', scope: 'all' },
      ),
    ]
    for (const h of handlers) mapping.register(h)
    const scopedDispatcher = new EventDispatcher<SimpleEvent, SimpleApis>({
      mapping,
      contextConfig: {
        textExtractor: (e) => String(e.text ?? ''),
        scopeExtractor: (e) => e.scope as string | undefined,
      },
    })

    const N = 100
    await Promise.all(
      Array.from({ length: N }, (_, i) =>
        scopedDispatcher.dispatch({ type: 'notice', scope: i % 2 === 0 ? 'group' : 'private' }, {}),
      ),
    )

    expect(counts.group).toBe(50) // 仅 group 作用域命中
    expect(counts.all).toBe(N)
  })
})
