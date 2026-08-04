/**
 * 消息解析类型定义：token 原语 + 两条正交轴（头部识别 / 正文投影）+ 可枚举参数。
 *
 * 设计原则：
 * - 功能正交的接口并列：头部识别（HeadRule）与正文投影（MessageView）互不嵌入
 * - 基于另一个接口的在其上二次封装：args 挂在 tokens 上，enums 挂在 args 上
 * - 解析的输入是函数参数，不进返回类型：take 是 parse 的参数而非返回字段
 *
 * token 是消息的唯一原语：保持消息段原始语义（at/image 不被文本化抹掉），
 * 携带段索引与字符偏移（source），支撑 take 截断后的原始段无损切片。
 *
 * @example
 *   消息 "/help 跑团 [图片] @某人 备注"
 *   → tokens: [
 *       { type: 'text', value: '/help', source: { segIndex: 0, start: 0 } },
 *       { type: 'text', value: '跑团', source: { segIndex: 0, start: 6 } },
 *       { type: 'image', url: 'https://...', value: 'https://...', source: { segIndex: 1, start: 0 } },
 *       { type: 'at', qq: '123456', value: '123456', source: { segIndex: 2, start: 0 } },
 *       { type: 'text', value: '备注', source: { segIndex: 3, start: 0 } },
 *     ]
 */

/**
 * 通用消息段结构类型。宿主的具体段判别联合（如 OneBot 的 MessageSegment）只要
 * data 带 `[key: string]: unknown` 索引签名即结构兼容，无需转换。
 * data 字段按约定名索引：text/qq/file/name/id——命名约定是本模块的文档化契约。
 */
export interface MessageSegment {
  readonly type: string
  readonly data: Record<string, unknown>
}

/**
 * 消息事件的最小形状：createMessageView 的入参。
 * 宿主完整事件对象（如 OneBot 的 AnyOneBotEvent）结构兼容，多出的字段被忽略。
 */
export interface MessageEventLike {
  readonly postType?: string
  readonly message?: MessageSegment[] | string
}

export interface TokenSource {
  /** 该 token 来自原始消息段数组中的哪一段。 */
  readonly segIndex: number
  /** 该 token 在所在 text 段内的字符起始偏移；非 text 段恒为 0。 */
  readonly start: number
}

/**
 * 类型化 token。每个变体都有 `value`——token 的规范字符串形式（text→原文、
 * at→qq、image→url、reply→messageId 字符串、segment→segType、rest→保留格式文本），
 * 供纯文本消费（如 `args[1]?.value`、enums 输入）；需要结构化字段时按 type 窄化。
 */
export type Token =
  | { readonly type: 'text'; readonly value: string; readonly source: TokenSource }
  | {
      readonly type: 'at'
      readonly qq: string
      readonly value: string
      readonly source: TokenSource
    }
  | {
      readonly type: 'image'
      readonly url: string
      readonly file?: string
      readonly value: string
      readonly source: TokenSource
    }
  | {
      readonly type: 'reply'
      readonly messageId: number
      readonly value: string
      readonly source: TokenSource
    }
  | {
      readonly type: 'segment'
      readonly segType: string
      readonly data: Readonly<Record<string, unknown>>
      readonly value: string
      readonly source: TokenSource
    }
  | {
      /** take 截断后的剩余：不再切分，保留原始段切片与保留格式文本。 */
      readonly type: 'rest'
      readonly value: string
      readonly segments: readonly MessageSegment[]
      readonly source: TokenSource
    }

/**
 * 头部识别结局。命中与近似命中是互斥结局，判别联合强制消费端分支，
 * 拿不到不存在的字段。`nearMiss` 的字段形状与宿主的「未知命令」模板数据同构，
 * 可直传渲染。
 *
 * `matched.args` 是头部之后的参数 token 流——规则自己知道消费了什么，
 * 直接返回剩余，不需要 consumed 计数（word 规则的连写剩余以 carry token 并入首位）。
 */
export type HeadMatch =
  | { readonly kind: 'matched'; readonly name: string; readonly args: readonly Token[] }
  | { readonly kind: 'nearMiss'; readonly input: string; readonly suggestion: string }

/**
 * 头部识别规则：从 token 流识别命令名。返回 null 表示完全未命中（非本规则的消息）。
 *
 * 可传函数而非闭集枚举——新增识别方式（域内特殊语法）不需改框架，
 * 框架只内置 `head.prefix()` 与 `head.word()` 两个常用形态。
 */
export type HeadRule = (tokens: readonly Token[]) => HeadMatch | null

/** parse 的选项（解析输入，不进返回类型）。 */
export interface ParseOptions {
  /**
   * 截断：只把前 N 个参数切分为独立 token，第 N 个之后的全部内容合并为
   * 单个 rest token（保留原始段切片，`.segments` 可取回原文）。`take: 0` 即
   * 「触发词后全部内容进一个 token」（存瓶、反馈正文保格式）。
   */
  readonly take?: number
}

/**
 * 参数 token 列表（不含根命令）。在 ReadonlyArray 上二次封装出 enums——
 * 候选集解释是「解析之后」的事，故挂在 args 上而非 parse 的选项。
 */
export interface ArgList extends ReadonlyArray<Token> {
  /**
   * 用候选集解释第 index 个参数：精确/别名命中归一为规范值（matched），
   * 编辑距离近似给建议（nearMiss），不在候选集但合法（free），参数缺省（absent）。
   *
   * 逐槽自愿调用，不是命令签名声明——纯自由参数（合法输入集合不含枚举值）
   * 不要调用，直接 `args[i]?.value` 下标直读。
   */
  enums(index: number, choices: Choices): Choice
  /**
   * 纯文本参数投影（text token 的 value 列表）。
   *
   * at/image/reply/segment 段不混入纯文本参数流：at 的目标经 message.mentions 单独取，
   * 避免 `/mute @某人 10m` 把 qq 混进 args 当时长。自由参数下标直读优先用本方法。
   */
  textValues(): string[]
}

/**
 * 完整 token 流（含根命令）。`args` 是不含根命令的参数流，作为调用链挂在
 * tokens 上而非与之平铺。
 */
export interface TokenList extends ReadonlyArray<Token> {
  readonly args: ArgList
}

/**
 * 全消息视图：同一条消息的四个投影（tokens 原语 + 三个派生），
 * 派生投影挂在原语旁边而非平铺到 ctx。
 */
export interface MessageView {
  /** 完整 token 流（未按任何头部规则识别，`.args` 仅为「去掉首 token」的约定视图）。 */
  readonly tokens: TokenList
  /** 归一化文本：非 text 段替换为单个空格占位后拼接、首尾 trim。唯一文本语义。 */
  readonly text: string
  /** 归一化的原始消息段数组（string 消息包装为单 text 段，非消息事件空数组）。 */
  readonly segments: readonly MessageSegment[]
  /** 消息中全部被 @ 目标的 ID（按出现顺序）。 */
  readonly mentions: readonly string[]
  /** 按指定头部规则解析命令。 */
  parse(rule: HeadRule, opts?: ParseOptions): Parsed
}

/**
 * 命令解析结果：头部识别结局 + 完整 token 流。
 *
 * `head` 为 null 表示头部未命中（非命令消息），此时 `tokens.args` 为全量 token
 * （无根命令可去）；`head` 命中时 `tokens.args` 为规则识别的参数流。
 */
export interface Parsed {
  readonly head: HeadMatch | null
  readonly tokens: TokenList
}

/**
 * 候选集声明：数组（仅规范值）或 Record（规范值 → 别名数组）。
 * 与 `@OnCommand('cmd', { aliases: [...] })` 同一心智模型。
 */
export type Choices = Record<string, readonly string[]> | readonly string[]

/**
 * 候选集解释结局。四态而非三态：参数层比头部层多两种合法结局——
 * 自由值（`/like 5`）与缺省（`/like`），这两种在头部识别里不存在。
 */
export type Choice =
  | { readonly kind: 'matched'; readonly value: string }
  | { readonly kind: 'nearMiss'; readonly input: string; readonly suggestion: string }
  | { readonly kind: 'free'; readonly input: string }
  | { readonly kind: 'absent' }
