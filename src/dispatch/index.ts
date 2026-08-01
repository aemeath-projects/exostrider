/**
 * dispatch 模块统一导出入口。
 */

// 模糊匹配工具（纯字符串算法）
export { levenshteinDistance, closestMatch, fuzzySplitCommand } from './fuzzy'

export { Context } from './context'
export type { ContextConfig } from './context'
export { Permission, MessageScope } from './constants'
export type { PermissionLevel, MessageScopeValue } from './constants'
export { FinishError } from './errors'
export type { HandlerInterceptor, ResolvedHandler, DispatchInterceptor } from './interceptor'
export {
  CompositeHandlerMapping,
  CommandHandlerMapping,
  RegexHandlerMapping,
  KeywordHandlerMapping,
  StartsWithHandlerMapping,
  EndsWithHandlerMapping,
  FullMatchHandlerMapping,
  EventTypeHandlerMapping,
} from './mapping'
export type { HandlerMethod, HandlerMapping, MappingType, MatchedHandler } from './mapping'
export { buildHandlerMethod } from './method-builder'
export { HandlerRegistry, handlerRegistry } from './registry'
export type { HandlerOptions, HandlerRegistryData } from './registry'
export { EventDispatcher } from './dispatcher'
export type { EventDispatcherOptions } from './dispatcher'
// 装饰器
export {
  Handler,
  OnCommand,
  OnKeyword,
  OnRegex,
  OnStartsWith,
  OnEndsWith,
  OnFullMatch,
  OnEvent,
  Permission as PermissionDecorator,
  Scope,
  Priority,
  Interceptor,
  HANDLER_METHODS,
  HANDLER_CLASS_INTERCEPTORS,
  HANDLER_NAME,
  HANDLER_OPTIONS,
  RequiresBotCapability,
  getOrCreateMethodEntry,
} from './decorators'
export type {
  OnCommandOptions,
  EventMatchConfig,
  MethodMetaEntry,
  InterceptorEntry,
  HandlerOptions as HandlerDecoratorOptions,
  BotCapability,
} from './decorators'
