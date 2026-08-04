# 架构与职责边界规则（强制执行）

补充 CLAUDE.md 中的模块架构说明，约定跨模块/跨文件的结构性问题。

## 模块边界（SRP）

- 六个核心模块（`echo`/`lifecycle`/`dispatch`/`session`/`logger`/`pool`）与两个独立工具模块（`config`/`message`）之间只允许通过各自 `index.ts` 的导出 API 交互，禁止跨模块深层导入内部实现文件
- 独立工具模块（Config、Message）**不走门面类与 DI**：不参与 bootstrap、无生命周期，直接 import 访问器即可；核心模块**禁止**反向依赖独立工具模块的实现（如 dispatch 路由层匹配保持纯文本，不 import message）
- `src/types/` 中的接口不得导入任何其他模块的内容（避免循环依赖）

## 禁止局部重复实现

- 已存在跨模块复用的工具函数时（如按 injects 元数据赋值服务实例的逻辑），禁止在多个模块各自重新实现一遍相近逻辑
- 发现重复实现，抽取为公开工具函数并从对应模块 `index.ts` 导出，各消费方改为调用该函数
- 文本归一化语义唯一收敛于 `message` 模块的 `normalizeText`（非 text 段替换为单个空格占位、首尾 trim）；路由/消费层需要纯文本语义时复用该函数，**禁止**另写一套拼接逻辑导致语义分叉

## 全局单例生命周期

- `handlerRegistry`、`serviceEntryRegistry` 是进程级全局单例，`startup` 完成后必须调用 `freeze()` 禁止运行期修改
- 测试文件中每个 `beforeEach` 必须调用 `handlerRegistry.clear()`，防止测试间状态污染（属于结构问题而非测试质量问题——全局单例污染会导致测试结果依赖执行顺序）

## 装饰器契约

- `@Handler` 类装饰器与方法路由装饰器（`@OnCommand` 等）必须配对使用
- 装饰器副作用（写入全局注册表）必须幂等，重复执行不得产生副作用或报错
- 路由装饰器**静态元数据**（触发条件、声明式选项如 `@OnCommand` 的 `take`）统一通过 `src/dispatch/decorators/symbols.ts` 定义的 Symbol key 存储，禁止在其他位置新建等价的 Symbol 定义
- **运行期副作用与匹配分离**：映射匹配保持纯文本，需要延迟到执行前的副作用经 `getAllMatched` 的 apply 钩子写入运行期属性，且仅对通过 scope 过滤、真正执行的候选调用 apply——`CommandHandlerMapping` 把 `take` 写入 `ctx.attributes[COMMAND_TAKE_KEY]`（字符串常量，定义于 `src/dispatch/context.ts` 并从 `index.ts` 导出），与 `RegexHandlerMapping` 写 `ctx.regexMatch` 同构；`COMMAND_TAKE_KEY` 是运行期属性 key，不属于装饰器静态元数据，禁止混用
