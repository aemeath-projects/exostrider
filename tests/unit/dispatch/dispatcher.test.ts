import { describe, it, expect, vi } from 'vitest'

import { Context } from '../../../src'
import { CompositeHandlerMapping, EventDispatcher, FinishError } from '../../../src/dispatch'
import type {
  ContextConfig,
  HandlerInterceptor,
  HandlerMapping,
  HandlerMethod,
  ResolvedHandler,
} from '../../../src/dispatch'

interface SimpleEvent {
  text?: string
  type?: string
  scope?: string
}
type SimpleApis = Record<string, unknown>
type Ctx = Context<SimpleEvent, SimpleApis>

/** 创建简单的 HandlerMapping mock，返回指定 handler */
function makeMockMapping(handler?: HandlerMethod): HandlerMapping<SimpleEvent, SimpleApis> {
  return {
    priority: 0,
    getHandler: () => handler,
  }
}

/** 创建所有 handler 均匹配的 CompositeMapping mock */
function makeMockCompositeMapping(handlers: HandlerMethod[]): HandlerMapping<
  SimpleEvent,
  SimpleApis
> & {
  getAllHandlers: (ctx: Ctx) => HandlerMethod[]
} {
  return {
    priority: 0,
    getHandler: () => handlers[0],
    getAllHandlers: () => handlers,
  }
}

/** 创建测试用 HandlerMethod */
function makeHandlerMethod(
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
    mappingType: 'command',
    trigger: {},
    interceptors: [],
    requiredBotCapability: null,
    ...overrides,
  }
}

/** 创建标准拦截器 mock */
function makeInterceptor(
  overrides: {
    preHandle?: (ctx: Ctx, h: ResolvedHandler) => Promise<boolean>
    postHandle?: (ctx: Ctx, h: ResolvedHandler) => Promise<void>
    afterCompletion?: (ctx: Ctx, h: ResolvedHandler, err?: Error) => Promise<void>
  } = {},
): HandlerInterceptor<SimpleEvent, SimpleApis> {
  return {
    preHandle: overrides.preHandle ?? vi.fn().mockResolvedValue(true),
    postHandle: overrides.postHandle ?? vi.fn().mockResolvedValue(undefined),
    afterCompletion: overrides.afterCompletion ?? vi.fn().mockResolvedValue(undefined),
  }
}

describe('EventDispatcher', () => {
  const contextConfig = {
    textExtractor: (e: SimpleEvent) => e.text,
  }

  describe('正常分发', () => {
    it('事件 → 映射 → handler 被调用', async () => {
      const handlerFn = vi.fn().mockResolvedValue(undefined)
      const handlerMethod = makeHandlerMethod(handlerFn)

      const dispatcher = new EventDispatcher<SimpleEvent, SimpleApis>({
        mapping: makeMockMapping(handlerMethod),
        contextConfig,
      })

      await dispatcher.dispatch({ text: '/echo' }, {})
      expect(handlerFn).toHaveBeenCalledOnce()
    })

    it('无匹配处理器时静默返回（不抛出错误）', async () => {
      const dispatcher = new EventDispatcher<SimpleEvent, SimpleApis>({
        mapping: makeMockMapping(undefined),
        contextConfig,
      })

      await expect(dispatcher.dispatch({ text: '/unknown' }, {})).resolves.toBeUndefined()
    })

    it('handler 接收到正确的 Context', async () => {
      let capturedCtx: Ctx | undefined

      const handlerFn = async (ctx: Ctx) => {
        capturedCtx = ctx
      }
      const handlerMethod = makeHandlerMethod(handlerFn)

      const dispatcher = new EventDispatcher<SimpleEvent, SimpleApis>({
        mapping: makeMockMapping(handlerMethod),
        contextConfig,
      })

      const event = { text: '/echo hello' }
      await dispatcher.dispatch(event, {})

      expect(capturedCtx).toBeDefined()
      expect(capturedCtx!.event).toBe(event)
    })
  })

  describe('拦截器链顺序', () => {
    it('preHandle → handler → postHandle → afterCompletion 顺序', async () => {
      const calls: string[] = []

      const interceptor = makeInterceptor({
        preHandle: async () => {
          calls.push('preHandle')
          return true
        },
        postHandle: async () => {
          calls.push('postHandle')
        },
        afterCompletion: async () => {
          calls.push('afterCompletion')
        },
      })

      const handlerFn = async () => {
        calls.push('handler')
      }
      const handlerMethod = makeHandlerMethod(handlerFn)

      const dispatcher = new EventDispatcher<SimpleEvent, SimpleApis>({
        mapping: makeMockMapping(handlerMethod),
        interceptors: [interceptor],
        contextConfig,
      })

      await dispatcher.dispatch({ text: '/cmd' }, {})
      expect(calls).toEqual(['preHandle', 'handler', 'postHandle', 'afterCompletion'])
    })

    it('多个拦截器时 postHandle/afterCompletion 逆序执行', async () => {
      const calls: string[] = []

      const i1 = makeInterceptor({
        preHandle: async () => {
          calls.push('pre1')
          return true
        },
        postHandle: async () => {
          calls.push('post1')
        },
        afterCompletion: async () => {
          calls.push('after1')
        },
      })
      const i2 = makeInterceptor({
        preHandle: async () => {
          calls.push('pre2')
          return true
        },
        postHandle: async () => {
          calls.push('post2')
        },
        afterCompletion: async () => {
          calls.push('after2')
        },
      })

      const handlerFn = async () => {
        calls.push('handler')
      }
      const handlerMethod = makeHandlerMethod(handlerFn)

      const dispatcher = new EventDispatcher<SimpleEvent, SimpleApis>({
        mapping: makeMockMapping(handlerMethod),
        interceptors: [i1, i2],
        contextConfig,
      })

      await dispatcher.dispatch({}, {})
      expect(calls).toEqual(['pre1', 'pre2', 'handler', 'post2', 'post1', 'after2', 'after1'])
    })
  })

  describe('preHandle 返回 false', () => {
    it('preHandle 返回 false 时中止分发', async () => {
      const handlerFn = vi.fn()
      const handlerMethod = makeHandlerMethod(handlerFn)

      const interceptor = makeInterceptor({
        preHandle: async () => false,
      })

      const dispatcher = new EventDispatcher<SimpleEvent, SimpleApis>({
        mapping: makeMockMapping(handlerMethod),
        interceptors: [interceptor],
        contextConfig,
      })

      await dispatcher.dispatch({}, {})
      expect(handlerFn).not.toHaveBeenCalled()
    })

    it('preHandle 返回 false 时仍调用 afterCompletion', async () => {
      const afterCompletion = vi.fn().mockResolvedValue(undefined)
      const handlerMethod = makeHandlerMethod(vi.fn())

      const interceptor = makeInterceptor({
        preHandle: async () => false,
        afterCompletion,
      })

      const dispatcher = new EventDispatcher<SimpleEvent, SimpleApis>({
        mapping: makeMockMapping(handlerMethod),
        interceptors: [interceptor],
        contextConfig,
      })

      await dispatcher.dispatch({}, {})
      expect(afterCompletion).toHaveBeenCalledOnce()
    })

    it('全局 preHandle 返回 false 时，声明式拦截器 afterCompletion 不被调用', async () => {
      const declAfterCompletion = vi.fn().mockResolvedValue(undefined)

      class DeclInterceptor {
        async afterCompletion(): Promise<void> {
          declAfterCompletion()
        }
      }

      const handlerMethod = makeHandlerMethod(vi.fn(), {
        interceptors: [{ interceptorClass: DeclInterceptor }],
      })

      const dispatcher = new EventDispatcher<SimpleEvent, SimpleApis>({
        mapping: makeMockMapping(handlerMethod),
        interceptors: [makeInterceptor({ preHandle: async () => false })],
        contextConfig,
      })

      await dispatcher.dispatch({}, {})
      // 声明式拦截器 preHandle 从未执行，afterCompletion 不应被调用
      expect(declAfterCompletion).not.toHaveBeenCalled()
    })
  })

  describe('FinishError 处理', () => {
    it('FinishError 视为正常完成，afterCompletion 不传 error', async () => {
      const afterCompletion = vi.fn().mockResolvedValue(undefined)

      const handlerFn = (_ctx: Ctx) => {
        throw new FinishError('done')
      }
      const handlerMethod = makeHandlerMethod(handlerFn)

      const interceptor = makeInterceptor({ afterCompletion })

      const dispatcher = new EventDispatcher<SimpleEvent, SimpleApis>({
        mapping: makeMockMapping(handlerMethod),
        interceptors: [interceptor],
        contextConfig,
      })

      await dispatcher.dispatch({}, {})

      // afterCompletion 被调用，error 参数为 undefined
      expect(afterCompletion).toHaveBeenCalledWith(
        expect.any(Context),
        expect.objectContaining({ handlerName: 'test' }),
        undefined, // FinishError 不传 error
      )
    })

    it('FinishError 不向外抛出', async () => {
      const handlerFn = (_ctx: Ctx) => {
        throw new FinishError()
      }
      const handlerMethod = makeHandlerMethod(handlerFn)

      const dispatcher = new EventDispatcher<SimpleEvent, SimpleApis>({
        mapping: makeMockMapping(handlerMethod),
        contextConfig,
      })

      await expect(dispatcher.dispatch({}, {})).resolves.toBeUndefined()
    })

    // 跨 handler 阻断（真阻断语义）：FinishError 的作用域是整条 handler 链，
    // 而非仅当前 handler。责任链场景（AI 兜底、多解析器竞争）依赖这一点。
    it('首个 handler 抛 FinishError 时阻断后续全部 handler', async () => {
      const calls: string[] = []
      const first = makeHandlerMethod(
        () => {
          calls.push('first')
          throw new FinishError('handled')
        },
        { handlerName: 'first', priority: 10 },
      )
      const second = makeHandlerMethod(
        () => {
          calls.push('second')
        },
        { handlerName: 'second', priority: 20 },
      )
      const third = makeHandlerMethod(
        () => {
          calls.push('third')
        },
        { handlerName: 'third', priority: 30 },
      )

      const dispatcher = new EventDispatcher<SimpleEvent, SimpleApis>({
        mapping: makeMockCompositeMapping([first, second, third]),
        contextConfig,
      })

      await dispatcher.dispatch({}, {})

      expect(calls).toEqual(['first'])
    })

    it('被阻断的后续 handler 其拦截器 preHandle/afterCompletion 均不执行', async () => {
      const preHandle = vi.fn().mockResolvedValue(true)
      const afterCompletion = vi.fn().mockResolvedValue(undefined)

      const first = makeHandlerMethod(
        () => {
          throw new FinishError()
        },
        { handlerName: 'first', priority: 10 },
      )
      const second = makeHandlerMethod(() => undefined, { handlerName: 'second', priority: 20 })

      const dispatcher = new EventDispatcher<SimpleEvent, SimpleApis>({
        mapping: makeMockCompositeMapping([first, second]),
        interceptors: [makeInterceptor({ preHandle, afterCompletion })],
        contextConfig,
      })

      await dispatcher.dispatch({}, {})

      // 只为终结的那个 handler 走过一轮拦截器链，second 完全未进入
      expect(preHandle).toHaveBeenCalledTimes(1)
      expect(preHandle).toHaveBeenCalledWith(
        expect.any(Context),
        expect.objectContaining({ handlerName: 'first' }),
      )
      expect(afterCompletion).toHaveBeenCalledTimes(1)
      expect(afterCompletion).toHaveBeenCalledWith(
        expect.any(Context),
        expect.objectContaining({ handlerName: 'first' }),
        undefined,
      )
    })

    it('中途 handler 抛 FinishError 时，其之前的 handler 已执行、之后的被阻断', async () => {
      const calls: string[] = []
      const handlers = [
        makeHandlerMethod(
          () => {
            calls.push('a')
          },
          { handlerName: 'a', priority: 10 },
        ),
        makeHandlerMethod(
          () => {
            calls.push('b')
            throw new FinishError()
          },
          { handlerName: 'b', priority: 20 },
        ),
        makeHandlerMethod(
          () => {
            calls.push('c')
          },
          { handlerName: 'c', priority: 30 },
        ),
      ]

      const dispatcher = new EventDispatcher<SimpleEvent, SimpleApis>({
        mapping: makeMockCompositeMapping(handlers),
        contextConfig,
      })

      await dispatcher.dispatch({}, {})

      expect(calls).toEqual(['a', 'b'])
    })

    it('普通错误不阻断后续 handler（与 FinishError 语义区分）', async () => {
      const calls: string[] = []
      const failing = makeHandlerMethod(
        () => {
          calls.push('failing')
          throw new Error('boom')
        },
        { handlerName: 'failing', priority: 10 },
      )
      const next = makeHandlerMethod(
        () => {
          calls.push('next')
        },
        { handlerName: 'next', priority: 20 },
      )

      const dispatcher = new EventDispatcher<SimpleEvent, SimpleApis>({
        mapping: makeMockCompositeMapping([failing, next]),
        contextConfig,
      })

      await dispatcher.dispatch({}, {})

      expect(calls).toEqual(['failing', 'next'])
    })

    it('dispatch 级拦截器 postHandle 在 FinishError 阻断后仍执行', async () => {
      const dispatchPostHandle = vi.fn().mockResolvedValue(undefined)
      const dispatchAfterCompletion = vi.fn().mockResolvedValue(undefined)

      const handlerMethod = makeHandlerMethod(() => {
        throw new FinishError()
      })

      const dispatcher = new EventDispatcher<SimpleEvent, SimpleApis>({
        mapping: makeMockMapping(handlerMethod),
        dispatchInterceptors: [
          {
            preHandle: async () => true,
            postHandle: dispatchPostHandle,
            afterCompletion: dispatchAfterCompletion,
          },
        ],
        contextConfig,
      })

      await dispatcher.dispatch({}, {})

      expect(dispatchPostHandle).toHaveBeenCalledOnce()
      expect(dispatchAfterCompletion).toHaveBeenCalledOnce()
    })
  })

  describe('真实错误处理', () => {
    it('handler 抛出非 FinishError 时 afterCompletion 传入 error', async () => {
      const afterCompletion = vi.fn().mockResolvedValue(undefined)
      const err = new Error('handler failed')

      const handlerFn = () => {
        throw err
      }
      const handlerMethod = makeHandlerMethod(handlerFn)

      const interceptor = makeInterceptor({ afterCompletion })

      const dispatcher = new EventDispatcher<SimpleEvent, SimpleApis>({
        mapping: makeMockMapping(handlerMethod),
        interceptors: [interceptor],
        contextConfig,
      })

      await dispatcher.dispatch({}, {})

      expect(afterCompletion).toHaveBeenCalledWith(
        expect.any(Context),
        expect.objectContaining({ handlerName: 'test' }),
        err,
      )
    })
  })

  describe('afterCompletion 始终运行', () => {
    it('handler 成功时 afterCompletion 被调用', async () => {
      const afterCompletion = vi.fn().mockResolvedValue(undefined)
      const handlerMethod = makeHandlerMethod(async () => {})

      const interceptor = makeInterceptor({ afterCompletion })

      const dispatcher = new EventDispatcher<SimpleEvent, SimpleApis>({
        mapping: makeMockMapping(handlerMethod),
        interceptors: [interceptor],
        contextConfig,
      })

      await dispatcher.dispatch({}, {})
      expect(afterCompletion).toHaveBeenCalledOnce()
    })

    it('handler 失败时 afterCompletion 也被调用', async () => {
      const afterCompletion = vi.fn().mockResolvedValue(undefined)
      const handlerMethod = makeHandlerMethod(() => {
        throw new Error('fail')
      })

      const interceptor = makeInterceptor({ afterCompletion })

      const dispatcher = new EventDispatcher<SimpleEvent, SimpleApis>({
        mapping: makeMockMapping(handlerMethod),
        interceptors: [interceptor],
        contextConfig,
      })

      await dispatcher.dispatch({}, {})
      expect(afterCompletion).toHaveBeenCalledOnce()
    })
  })

  describe('可选拦截器方法', () => {
    it('拦截器可以只实现部分方法', async () => {
      const handlerFn = vi.fn().mockResolvedValue(undefined)
      const handlerMethod = makeHandlerMethod(handlerFn)

      // 只有 preHandle 的拦截器
      const partialInterceptor: HandlerInterceptor<SimpleEvent, SimpleApis> = {
        preHandle: async () => true,
      }

      const dispatcher = new EventDispatcher<SimpleEvent, SimpleApis>({
        mapping: makeMockMapping(handlerMethod),
        interceptors: [partialInterceptor],
        contextConfig,
      })

      await expect(dispatcher.dispatch({}, {})).resolves.toBeUndefined()
      expect(handlerFn).toHaveBeenCalledOnce()
    })
  })

  describe('多处理器按优先级执行', () => {
    it('CompositeMapping 返回的多个处理器均被执行', async () => {
      const calls: string[] = []

      const h1 = makeHandlerMethod(
        async () => {
          calls.push('h1')
        },
        { priority: 10, handlerName: 'h1' },
      )
      const h2 = makeHandlerMethod(
        async () => {
          calls.push('h2')
        },
        { priority: 20, handlerName: 'h2' },
      )

      const dispatcher = new EventDispatcher<SimpleEvent, SimpleApis>({
        mapping: makeMockCompositeMapping([h1, h2]),
        contextConfig,
      })

      await dispatcher.dispatch({}, {})
      expect(calls).toEqual(['h1', 'h2'])
    })
  })

  describe('声明式拦截器', () => {
    it('通过 handler.interceptors 实例化并执行声明式拦截器', async () => {
      const calls: string[] = []

      class DeclInterceptor {
        async preHandle(_ctx: unknown, _h: unknown): Promise<boolean> {
          calls.push('declPre')
          return true
        }
        async postHandle(): Promise<void> {
          calls.push('declPost')
        }
        async afterCompletion(): Promise<void> {
          calls.push('declAfter')
        }
      }

      const handlerFn = async () => {
        calls.push('handler')
      }
      const handlerMethod = makeHandlerMethod(handlerFn, {
        interceptors: [{ interceptorClass: DeclInterceptor }],
      })

      const dispatcher = new EventDispatcher<SimpleEvent, SimpleApis>({
        mapping: makeMockMapping(handlerMethod),
        contextConfig,
      })

      await dispatcher.dispatch({}, {})
      expect(calls).toEqual(['declPre', 'handler', 'declPost', 'declAfter'])
    })

    it('声明式拦截器无 preHandle 时默认放行（handler 正常执行）', async () => {
      const handlerFn = vi.fn().mockResolvedValue(undefined)

      class NoPre {
        async afterCompletion(): Promise<void> {}
      }

      const handlerMethod = makeHandlerMethod(handlerFn, {
        interceptors: [{ interceptorClass: NoPre }],
      })

      const dispatcher = new EventDispatcher<SimpleEvent, SimpleApis>({
        mapping: makeMockMapping(handlerMethod),
        contextConfig,
      })

      await dispatcher.dispatch({}, {})
      expect(handlerFn).toHaveBeenCalledOnce()
    })

    it('声明式拦截器无 postHandle 时 handler 执行不报错', async () => {
      const handlerFn = vi.fn().mockResolvedValue(undefined)

      class NoPost {
        async preHandle(): Promise<boolean> {
          return true
        }
      }

      const handlerMethod = makeHandlerMethod(handlerFn, {
        interceptors: [{ interceptorClass: NoPost }],
      })

      const dispatcher = new EventDispatcher<SimpleEvent, SimpleApis>({
        mapping: makeMockMapping(handlerMethod),
        contextConfig,
      })

      await dispatcher.dispatch({}, {})
      expect(handlerFn).toHaveBeenCalledOnce()
    })

    it('声明式拦截器 preHandle 返回 false 阻断执行', async () => {
      const handlerFn = vi.fn()

      class BlockingInterceptor {
        async preHandle(): Promise<boolean> {
          return false
        }
      }

      const handlerMethod = makeHandlerMethod(handlerFn, {
        interceptors: [{ interceptorClass: BlockingInterceptor }],
      })

      const dispatcher = new EventDispatcher<SimpleEvent, SimpleApis>({
        mapping: makeMockMapping(handlerMethod),
        contextConfig,
      })

      await dispatcher.dispatch({}, {})
      expect(handlerFn).not.toHaveBeenCalled()
    })

    it('声明式拦截器 preHandle 抛出错误时中止执行', async () => {
      const handlerFn = vi.fn()
      const globalAfterCompletion = vi.fn().mockResolvedValue(undefined)

      class ThrowingPreInterceptor {
        async preHandle(): Promise<boolean> {
          throw new Error('pre error')
        }
      }

      const handlerMethod = makeHandlerMethod(handlerFn, {
        interceptors: [{ interceptorClass: ThrowingPreInterceptor }],
      })

      // 全局拦截器的 afterCompletion 应被调用
      const globalInterceptor = makeInterceptor({ afterCompletion: globalAfterCompletion })

      const dispatcher = new EventDispatcher<SimpleEvent, SimpleApis>({
        mapping: makeMockMapping(handlerMethod),
        interceptors: [globalInterceptor],
        contextConfig,
      })

      await dispatcher.dispatch({}, {})
      expect(handlerFn).not.toHaveBeenCalled()
      // 全局拦截器的 afterCompletion 被调用（传入 error）
      expect(globalAfterCompletion).toHaveBeenCalledWith(
        expect.any(Context),
        expect.any(Object),
        expect.any(Error),
      )
    })
  })

  describe('错误边界', () => {
    it('全局 preHandle 抛出错误时 afterCompletion 传入 error', async () => {
      const afterCompletion = vi.fn().mockResolvedValue(undefined)
      const handlerFn = vi.fn()

      const handlerMethod = makeHandlerMethod(handlerFn)

      const interceptor: HandlerInterceptor<SimpleEvent, SimpleApis> = {
        preHandle: async () => {
          throw new Error('pre threw')
        },
        afterCompletion,
      }

      const dispatcher = new EventDispatcher<SimpleEvent, SimpleApis>({
        mapping: makeMockMapping(handlerMethod),
        interceptors: [interceptor],
        contextConfig,
      })

      await dispatcher.dispatch({}, {})
      expect(handlerFn).not.toHaveBeenCalled()
      expect(afterCompletion).toHaveBeenCalledWith(
        expect.any(Context),
        expect.any(Object),
        expect.any(Error),
      )
    })

    it('全局 preHandle 抛出时，声明式拦截器 afterCompletion 不被调用', async () => {
      const declAfterCompletion = vi.fn().mockResolvedValue(undefined)

      class DeclInterceptor {
        async afterCompletion(): Promise<void> {
          declAfterCompletion()
        }
      }

      const handlerMethod = makeHandlerMethod(vi.fn(), {
        interceptors: [{ interceptorClass: DeclInterceptor }],
      })

      const throwingGlobal: HandlerInterceptor<SimpleEvent, SimpleApis> = {
        preHandle: async () => {
          throw new Error('global pre threw')
        },
      }

      const dispatcher = new EventDispatcher<SimpleEvent, SimpleApis>({
        mapping: makeMockMapping(handlerMethod),
        interceptors: [throwingGlobal],
        contextConfig,
      })

      await dispatcher.dispatch({}, {})
      // 声明式拦截器 preHandle 从未执行，afterCompletion 不应被调用
      expect(declAfterCompletion).not.toHaveBeenCalled()
    })

    it('handler 方法不存在时抛出错误并由 afterCompletion 捕获', async () => {
      const afterCompletion = vi.fn().mockResolvedValue(undefined)
      const interceptor = makeInterceptor({ afterCompletion })

      const handlerMethod: HandlerMethod = {
        instance: {}, // 没有 handle 方法
        methodName: 'handle',
        handlerName: 'missing',
        priority: 50,
        scope: 'all',
        permission: 0,
        mappingType: 'command',
        trigger: {},
        interceptors: [],
        requiredBotCapability: null,
      }

      const dispatcher = new EventDispatcher<SimpleEvent, SimpleApis>({
        mapping: makeMockMapping(handlerMethod),
        interceptors: [interceptor],
        contextConfig,
      })

      await dispatcher.dispatch({}, {})
      expect(afterCompletion).toHaveBeenCalledWith(
        expect.any(Context),
        expect.any(Object),
        expect.any(Error),
      )
    })

    it('afterCompletion 自身抛出错误时不向外传播', async () => {
      const handlerFn = vi.fn().mockResolvedValue(undefined)
      const handlerMethod = makeHandlerMethod(handlerFn)

      const interceptor: HandlerInterceptor<SimpleEvent, SimpleApis> = {
        afterCompletion: async () => {
          throw new Error('cleanup error')
        },
      }

      const dispatcher = new EventDispatcher<SimpleEvent, SimpleApis>({
        mapping: makeMockMapping(handlerMethod),
        interceptors: [interceptor],
        contextConfig,
      })

      await expect(dispatcher.dispatch({}, {})).resolves.toBeUndefined()
    })

    it('使用 logger 时 logger 方法被调用', async () => {
      const logger = {
        debug: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
      }

      const handlerMethod = makeHandlerMethod(() => {
        throw new Error('test error')
      })

      const dispatcher = new EventDispatcher<SimpleEvent, SimpleApis>({
        mapping: makeMockMapping(handlerMethod),
        logger,
        contextConfig,
      })

      await dispatcher.dispatch({}, {})
      expect(logger.error).toHaveBeenCalled()
    })

    it('非 Error 对象被转换为 Error', async () => {
      const afterCompletion = vi.fn().mockResolvedValue(undefined)

      const handlerFn = () => {
        // eslint-disable-next-line @typescript-eslint/only-throw-error
        throw 'string error'
      }
      const handlerMethod = makeHandlerMethod(handlerFn)

      const interceptor = makeInterceptor({ afterCompletion })

      const dispatcher = new EventDispatcher<SimpleEvent, SimpleApis>({
        mapping: makeMockMapping(handlerMethod),
        interceptors: [interceptor],
        contextConfig,
      })

      await dispatcher.dispatch({}, {})
      expect(afterCompletion).toHaveBeenCalledWith(
        expect.any(Context),
        expect.any(Object),
        expect.any(Error),
      )
    })
  })

  describe('降级映射（无 getAllHandlers）', () => {
    it('仅有 getHandler 的映射也能正常分发', async () => {
      const handlerFn = vi.fn().mockResolvedValue(undefined)
      const handlerMethod = makeHandlerMethod(handlerFn)

      // 不带 getAllHandlers 的普通映射
      const simpleMapping: HandlerMapping<SimpleEvent, SimpleApis> = {
        priority: 0,
        getHandler: () => handlerMethod,
      }

      const dispatcher = new EventDispatcher<SimpleEvent, SimpleApis>({
        mapping: simpleMapping,
        contextConfig,
      })

      await dispatcher.dispatch({}, {})
      expect(handlerFn).toHaveBeenCalledOnce()
    })
  })

  describe('非 Error 对象在声明式拦截器中的处理', () => {
    it('声明式拦截器 preHandle 抛出非 Error 对象时被转换为 Error', async () => {
      const afterCompletion = vi.fn().mockResolvedValue(undefined)

      class ThrowNonError {
        async preHandle(): Promise<boolean> {
          // eslint-disable-next-line @typescript-eslint/only-throw-error
          throw 'not an error'
        }
        async afterCompletion(): Promise<void> {
          afterCompletion()
        }
      }

      const handlerMethod = makeHandlerMethod(vi.fn(), {
        interceptors: [{ interceptorClass: ThrowNonError }],
      })

      const dispatcher = new EventDispatcher<SimpleEvent, SimpleApis>({
        mapping: makeMockMapping(handlerMethod),
        contextConfig,
      })

      await expect(dispatcher.dispatch({}, {})).resolves.toBeUndefined()
    })
  })

  describe('preHandle 抛出非 Error 对象', () => {
    it('全局 preHandle 抛出字符串时封装为 Error 并调用 afterCompletion', async () => {
      const afterCompletion = vi.fn().mockResolvedValue(undefined)
      const handlerFn = vi.fn()

      const handlerMethod = makeHandlerMethod(handlerFn)

      const interceptor: HandlerInterceptor<SimpleEvent, SimpleApis> = {
        preHandle: async () => {
          // eslint-disable-next-line @typescript-eslint/only-throw-error
          throw 'string error from preHandle'
        },
        afterCompletion,
      }

      const dispatcher = new EventDispatcher<SimpleEvent, SimpleApis>({
        mapping: makeMockMapping(handlerMethod),
        interceptors: [interceptor],
        contextConfig,
      })

      await dispatcher.dispatch({}, {})
      expect(handlerFn).not.toHaveBeenCalled()
      expect(afterCompletion).toHaveBeenCalledWith(
        expect.any(Context),
        expect.any(Object),
        expect.any(Error),
      )
    })

    it('全局 preHandle 抛出非 Error 时有 logger 记录 logger.error', async () => {
      const logger = {
        debug: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
      }

      const handlerMethod = makeHandlerMethod(vi.fn())

      const interceptor: HandlerInterceptor<SimpleEvent, SimpleApis> = {
        preHandle: async () => {
          // eslint-disable-next-line @typescript-eslint/only-throw-error
          throw 'logger pre error'
        },
      }

      const dispatcher = new EventDispatcher<SimpleEvent, SimpleApis>({
        mapping: makeMockMapping(handlerMethod),
        interceptors: [interceptor],
        logger,
        contextConfig,
      })

      await dispatcher.dispatch({}, {})
      expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('preHandle'))
    })
  })

  describe('postHandle 错误路径', () => {
    it('声明式拦截器 postHandle 抛出时 afterCompletion 被调用', async () => {
      const afterCompletion = vi.fn().mockResolvedValue(undefined)

      class ThrowingPostDeclInterceptor {
        async preHandle(): Promise<boolean> {
          return true
        }
        async postHandle(): Promise<void> {
          throw new Error('post decl error')
        }
        async afterCompletion(_ctx: unknown, _h: unknown, err?: Error): Promise<void> {
          afterCompletion(err)
        }
      }

      const handlerFn = vi.fn().mockResolvedValue(undefined)
      const handlerMethod = makeHandlerMethod(handlerFn, {
        interceptors: [{ interceptorClass: ThrowingPostDeclInterceptor }],
      })

      const dispatcher = new EventDispatcher<SimpleEvent, SimpleApis>({
        mapping: makeMockMapping(handlerMethod),
        contextConfig,
      })

      await dispatcher.dispatch({}, {})
      expect(handlerFn).toHaveBeenCalledOnce()
      // afterCompletion 调用时传了 error（来自 declInterceptors）
      expect(afterCompletion).toHaveBeenCalledWith(expect.any(Error))
    })

    it('全局拦截器 postHandle 抛出时 afterCompletion 被调用', async () => {
      const afterCompletion = vi.fn().mockResolvedValue(undefined)

      const handlerFn = vi.fn().mockResolvedValue(undefined)
      const handlerMethod = makeHandlerMethod(handlerFn)

      const interceptor: HandlerInterceptor<SimpleEvent, SimpleApis> = {
        postHandle: async () => {
          throw new Error('post global error')
        },
        afterCompletion,
      }

      const dispatcher = new EventDispatcher<SimpleEvent, SimpleApis>({
        mapping: makeMockMapping(handlerMethod),
        interceptors: [interceptor],
        contextConfig,
      })

      await dispatcher.dispatch({}, {})
      expect(handlerFn).toHaveBeenCalledOnce()
      expect(afterCompletion).toHaveBeenCalledWith(
        expect.any(Context),
        expect.any(Object),
        expect.any(Error),
      )
    })

    it('全局拦截器 postHandle 抛出非 Error 对象时被封装为 Error 传给 afterCompletion', async () => {
      const afterCompletion = vi.fn().mockResolvedValue(undefined)
      const handlerFn = vi.fn().mockResolvedValue(undefined)

      const interceptor: HandlerInterceptor<SimpleEvent, SimpleApis> = {
        postHandle: async () => {
          // eslint-disable-next-line @typescript-eslint/only-throw-error
          throw 'string error from postHandle'
        },
        afterCompletion,
      }

      const dispatcher = new EventDispatcher<SimpleEvent, SimpleApis>({
        mapping: makeMockMapping(makeHandlerMethod(handlerFn)),
        interceptors: [interceptor],
        contextConfig,
      })

      await dispatcher.dispatch({}, {})
      expect(afterCompletion).toHaveBeenCalledWith(
        expect.any(Context),
        expect.any(Object),
        expect.any(Error),
      )
    })

    it('声明式拦截器 postHandle 抛出时有 logger 记录 logger.error', async () => {
      const logger = {
        debug: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
      }

      class ThrowPostDeclInterceptor {
        async preHandle(): Promise<boolean> {
          return true
        }
        async postHandle(): Promise<void> {
          throw new Error('decl post error')
        }
      }

      const handlerFn = vi.fn().mockResolvedValue(undefined)
      const handlerMethod = makeHandlerMethod(handlerFn, {
        interceptors: [{ interceptorClass: ThrowPostDeclInterceptor }],
      })

      const dispatcher = new EventDispatcher<SimpleEvent, SimpleApis>({
        mapping: makeMockMapping(handlerMethod),
        logger,
        contextConfig,
      })

      await dispatcher.dispatch({}, {})
      expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('声明式'))
    })
  })

  // 回归测试：验证 scopeExtractor 在真实 dispatch 调用链路（EventDispatcher → Context 构造 →
  // 真实 CompositeHandlerMapping.getHandler 的 scope 过滤逻辑）中确实生效，而不仅仅是单独测试
  // mapping 时手动赋值 ctx.scope。此前 ContextConfig 无 scopeExtractor 字段，dispatch() 内部
  // 构造的 ctx.scope 恒为 undefined，导致所有声明了非 'all' scope 的 handler 在 mapping 层被
  // 无声跳过（不进入任何拦截器，日志中完全没有痕迹）。这里必须用真实 CompositeHandlerMapping
  // （而非 mock），才能覆盖 mapping.ts 里 `handler.scope !== ctx.scope` 的真实过滤分支。
  describe('scopeExtractor 端到端生效（回归）', () => {
    it('scopeExtractor 从事件提取 scope，group handler 在私聊事件下被真实 CompositeHandlerMapping 跳过', async () => {
      const handlerFn = vi.fn().mockResolvedValue(undefined)
      const handlerMethod = makeHandlerMethod(handlerFn, {
        scope: 'group',
        mappingType: 'command',
        trigger: { cmd: 'test' },
      })

      const mapping = new CompositeHandlerMapping<SimpleEvent, SimpleApis>()
      mapping.register(handlerMethod)

      const dispatcher = new EventDispatcher<SimpleEvent, SimpleApis>({
        mapping,
        contextConfig: {
          ...contextConfig,
          scopeExtractor: (e: SimpleEvent) => e.type,
        },
      })

      await dispatcher.dispatch({ text: '/test', type: 'private' }, {})
      expect(handlerFn).not.toHaveBeenCalled()
    })

    it('scopeExtractor 从事件提取 scope，group handler 在群聊事件下被真实 CompositeHandlerMapping 匹配并调用', async () => {
      const handlerFn = vi.fn().mockResolvedValue(undefined)
      const handlerMethod = makeHandlerMethod(handlerFn, {
        scope: 'group',
        mappingType: 'command',
        trigger: { cmd: 'test' },
      })

      const mapping = new CompositeHandlerMapping<SimpleEvent, SimpleApis>()
      mapping.register(handlerMethod)

      const dispatcher = new EventDispatcher<SimpleEvent, SimpleApis>({
        mapping,
        contextConfig: {
          ...contextConfig,
          scopeExtractor: (e: SimpleEvent) => e.type,
        },
      })

      await dispatcher.dispatch({ text: '/test', type: 'group' }, {})
      expect(handlerFn).toHaveBeenCalledOnce()
    })

    it('未配置 scopeExtractor 时 ctx.scope 恒为 undefined，非 all scope 的 handler 永远不会被真实 mapping 匹配', async () => {
      const handlerFn = vi.fn().mockResolvedValue(undefined)
      const handlerMethod = makeHandlerMethod(handlerFn, {
        scope: 'group',
        mappingType: 'command',
        trigger: { cmd: 'test' },
      })

      const mapping = new CompositeHandlerMapping<SimpleEvent, SimpleApis>()
      mapping.register(handlerMethod)

      const dispatcher = new EventDispatcher<SimpleEvent, SimpleApis>({
        mapping,
        contextConfig,
      })

      await dispatcher.dispatch({ text: '/test', type: 'group' }, {})
      expect(handlerFn).not.toHaveBeenCalled()
    })
  })

  describe('contextConfig 边界', () => {
    it('不传 contextConfig 时使用空对象兜底，分发不崩溃', async () => {
      const handlerFn = vi.fn().mockResolvedValue(undefined)
      const handlerMethod = makeHandlerMethod(handlerFn)

      const mapping = makeMockMapping(handlerMethod)
      const dispatcher = new EventDispatcher<SimpleEvent, SimpleApis>({
        mapping,
      })

      await expect(dispatcher.dispatch({}, {})).resolves.toBeUndefined()
      expect(handlerFn).toHaveBeenCalled()
    })
  })

  describe('声明式 postHandle 非 Error', () => {
    it('声明式 postHandle 抛出字符串时被转换为 Error 传给 afterCompletion', async () => {
      const afterCompletionError: (Error | undefined)[] = []

      class PostStringInterceptor {
        async postHandle(): Promise<void> {
          // eslint-disable-next-line @typescript-eslint/only-throw-error -- 测试非 Error 值的处理
          throw 'string post error'
        }
        async afterCompletion(_ctx: Ctx, _h: ResolvedHandler, error?: Error): Promise<void> {
          afterCompletionError.push(error)
        }
      }

      const handlerFn = vi.fn().mockResolvedValue(undefined)
      const handlerMethod = makeHandlerMethod(handlerFn, {
        interceptors: [{ interceptorClass: PostStringInterceptor }],
      })

      const dispatcher = new EventDispatcher<SimpleEvent, SimpleApis>({
        mapping: makeMockMapping(handlerMethod),
        contextConfig,
      })

      await dispatcher.dispatch({ text: '/test' }, {})
      expect(handlerFn).toHaveBeenCalled()
      expect(afterCompletionError[0]).toBeInstanceOf(Error)
      expect(afterCompletionError[0]?.message).toBe('string post error')
    })
  })

  describe('事件多播分发', () => {
    /** 构造真实 CompositeHandlerMapping + 真实事件分发链路。 */
    function makeMulticastDispatcher(
      handlers: HandlerMethod[],
      contextConfig?: ContextConfig<SimpleEvent, SimpleApis>,
      interceptors?: HandlerInterceptor<SimpleEvent, SimpleApis>[],
    ) {
      const mapping = new CompositeHandlerMapping<SimpleEvent, SimpleApis>('/')
      for (const handler of handlers) mapping.register(handler)
      return new EventDispatcher<SimpleEvent, SimpleApis>({
        mapping,
        contextConfig: contextConfig ?? { textExtractor: (e) => e.text ?? '' },
        interceptors,
      })
    }

    function makeEventHandler(
      fn: (ctx: Ctx) => Promise<void> | void,
      overrides: Partial<HandlerMethod> = {},
    ): HandlerMethod {
      return makeHandlerMethod(fn, {
        mappingType: 'event',
        trigger: { matchConfig: { type: 'notice' } },
        ...overrides,
      })
    }

    it('同一 matchConfig 的多个 event handler 全部被调用', async () => {
      const handlerA = vi.fn().mockResolvedValue(undefined)
      const handlerB = vi.fn().mockResolvedValue(undefined)

      const dispatcher = makeMulticastDispatcher([
        makeEventHandler(handlerA, { handlerName: 'a' }),
        makeEventHandler(handlerB, { handlerName: 'b' }),
      ])

      await dispatcher.dispatch({ type: 'notice' }, {})
      expect(handlerA).toHaveBeenCalledOnce()
      expect(handlerB).toHaveBeenCalledOnce()
    })

    it('多播 handler 按 priority 升序执行', async () => {
      const order: string[] = []

      const handlerA = makeEventHandler(
        async () => {
          order.push('a')
        },
        { handlerName: 'a', priority: 30 },
      )
      const handlerB = makeEventHandler(
        async () => {
          order.push('b')
        },
        { handlerName: 'b', priority: 10 },
      )

      const dispatcher = makeMulticastDispatcher([handlerA, handlerB])
      await dispatcher.dispatch({ type: 'notice' }, {})
      expect(order).toEqual(['b', 'a'])
    })

    it('多播中某一 handler 抛错时，后续 handler 仍执行（监听器隔离）', async () => {
      const throwing = makeEventHandler(
        async () => {
          throw new Error('multicast boom')
        },
        { handlerName: 'boom' },
      )
      const healthy = vi.fn().mockResolvedValue(undefined)
      const survivor = makeEventHandler(healthy, { handlerName: 'survivor' })

      const dispatcher = makeMulticastDispatcher([throwing, survivor])
      // dispatch 不 reject —— handler 异常被捕获并转入 afterCompletion
      await expect(dispatcher.dispatch({ type: 'notice' }, {})).resolves.toBeUndefined()
      expect(healthy).toHaveBeenCalledOnce()
    })

    it('多播 handler 抛错时 afterCompletion 收到对应 error', async () => {
      const errors: (Error | undefined)[] = []
      class ErrorCollector implements HandlerInterceptor<SimpleEvent, SimpleApis> {
        async afterCompletion(_ctx: Ctx, _h: ResolvedHandler, error?: Error): Promise<void> {
          errors.push(error)
        }
      }

      const throwing = makeEventHandler(
        async () => {
          throw new Error('boom-1')
        },
        { handlerName: 'boom' },
      )
      const healthy = makeEventHandler(async () => {}, { handlerName: 'ok' })

      const dispatcher = makeMulticastDispatcher([throwing, healthy], undefined, [
        new ErrorCollector(),
      ])
      await dispatcher.dispatch({ type: 'notice' }, {})
      expect(errors.some((e) => e instanceof Error && e.message === 'boom-1')).toBe(true)
    })

    it('跨 mapping 多播：event 与 command 同时命中时均执行', async () => {
      const eventHandler = vi.fn().mockResolvedValue(undefined)
      const commandHandler = vi.fn().mockResolvedValue(undefined)

      const mapping = new CompositeHandlerMapping<SimpleEvent, SimpleApis>('/')
      mapping.register(makeEventHandler(eventHandler, { handlerName: 'event' }))
      mapping.register(
        makeHandlerMethod(commandHandler, {
          handlerName: 'command',
          mappingType: 'command',
          trigger: { cmd: 'hello', aliases: undefined },
          priority: 10,
        }),
      )

      const dispatcher = new EventDispatcher<SimpleEvent, SimpleApis>({
        mapping,
        contextConfig: { textExtractor: (e) => e.text ?? '' },
      })

      // 事件字段与命令文本同时满足
      await dispatcher.dispatch({ type: 'notice', text: '/hello' }, {})
      expect(eventHandler).toHaveBeenCalledOnce()
      expect(commandHandler).toHaveBeenCalledOnce()
    })

    it('scope 过滤对多播结果生效（不匹配的 handler 不执行）', async () => {
      const groupHandler = vi.fn().mockResolvedValue(undefined)
      const allScopeHandler = vi.fn().mockResolvedValue(undefined)

      const mapping = new CompositeHandlerMapping<SimpleEvent, SimpleApis>('/')
      mapping.register(makeEventHandler(groupHandler, { handlerName: 'group', scope: 'group' }))
      mapping.register(makeEventHandler(allScopeHandler, { handlerName: 'all', scope: 'all' }))

      const dispatcher = new EventDispatcher<SimpleEvent, SimpleApis>({
        mapping,
        contextConfig: {
          textExtractor: (e) => e.text ?? '',
          scopeExtractor: (e) => e.scope,
        },
      })

      // private 作用域：group handler 被过滤
      await dispatcher.dispatch({ type: 'notice', scope: 'private' }, {})
      expect(groupHandler).not.toHaveBeenCalled()
      expect(allScopeHandler).toHaveBeenCalledOnce()

      // group 作用域：两者都执行
      await dispatcher.dispatch({ type: 'notice', scope: 'group' }, {})
      expect(groupHandler).toHaveBeenCalledOnce()
      expect(allScopeHandler).toHaveBeenCalledTimes(2)
    })
  })
})
