/** message 模块 —— 消息视图与命令解析入口。 */

export { head, createMessageView, resolveEnum, normalizeText } from './command'
export type {
  Token,
  TokenSource,
  HeadRule,
  HeadMatch,
  TokenList,
  ArgList,
  Choice,
  Choices,
  MessageView,
  Parsed,
  ParseOptions,
  MessageSegment,
  MessageEventLike,
} from './types'
