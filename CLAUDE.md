# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 团队规则（必读）

本项目强制遵守 `.claude/rules/` 下的团队规则，这些规则会自动加载到每次 Claude Code 会话中：

| 规则文件           | 覆盖范围                                   |
| ------------------ | ------------------------------------------ |
| `security.md`      | Secrets 管理、动态导入安全、连接池安全     |
| `coding-style.md`  | 不可变优先、模块结构、命名规范、错误处理   |
| `architecture.md`  | 模块边界、去重、全局单例生命周期、装饰器契约 |
| `git-workflow.md`  | 提交格式、PR 流程、变更范围控制            |
| `performance.md`   | 拦截器与分发效率、会话管理、排障节奏       |

任何代码变更都必须符合上述规则。如有冲突，规则文件优先于本文件中的一般性描述。

## Commands

```bash
# 构建
pnpm build           # tsup 生产构建
pnpm dev             # tsup 监听模式

# 代码质量
pnpm lint            # ESLint 检查
pnpm lint:fix        # ESLint 自动修复
pnpm format          # Prettier 检查
pnpm format:fix      # Prettier 自动修复
pnpm type-check      # tsc --noEmit

# 测试
pnpm test            # 运行全部测试（vitest run）
pnpm test:watch      # 监听模式
pnpm test:coverage   # 生成覆盖率报告

# 运行单个测试文件
pnpm test -- tests/unit/dispatch/registry.test.ts

# 版本发布
pnpm bump:patch   # 补丁版本 (1.0.x)
pnpm bump:minor   # 次要版本 (1.x.0)
pnpm bump:major   # 主版本 (x.0.0)

# 交互式提交（commitizen，遵循 Conventional Commits）
pnpm commit
```

覆盖率阈值：functions 95%、lines 90%、branches 85%。

## 架构

本项目是一个**平台无关的事件驱动框架库**，泛型 `TEvent`/`TApis` 由宿主（调用方）传入。入口是 `Exostrider` 门面类，组装六个核心模块：

```
bootstrap 流程：
  Echo.discoverAll()           ← 扫描目录，import 触发装饰器副作用注册
  LifecycleOrchestrator.startup() ← Kahn 拓扑排序 + @Startup/@Inject/@Provide
  handlerRegistry.instantiate()   ← Handler 实例化 + 依赖注入
  handlerRegistry.buildMappings() ← 构建 CompositeHandlerMapping
  new EventDispatcher(mapping)    ← 分发器就绪
  pool.connectAll() + startStatePolling() ← 可选，pool 配置 statePollingIntervalMs 后自动执行
```

### 六个核心模块

**Echo** (`src/echo/`)
- `EchoLoader`：按 `EchoConfig` 配置，扫描指定目录下的 `.ts/.js/.mts/.mjs` 文件并动态 import。import 是副作用——触发 `@Handler`/`@Service` 装饰器将元数据写入全局注册表。

**Lifecycle** (`src/lifecycle/`)
- `LifecycleOrchestrator`：读取 `ServiceEntry` 列表，Kahn BFS 拓扑排序，按序 `new` + `@Inject` + `@Startup`，完成后冻结 `ServiceRegistry`，关闭时逆序执行 `@Shutdown`。
- `ServiceRegistry<TMap>`：类型安全的服务容器，`startup` 完成后 `freeze()` 禁止新增。
- **全局单例**：`serviceEntryRegistry`（`@Service` 装饰器写入）。

**Dispatch** (`src/dispatch/`)
- **全局单例**：`handlerRegistry`（`@Handler` 装饰器写入）。测试中每 `beforeEach` 需调用 `handlerRegistry.clear()`。
- `CompositeHandlerMapping`：聚合 7 种子映射，按优先级顺序尝试匹配（command 10 → regex 20 → keyword 30 → startswith 40 → endswith 50 → fullmatch 60 → event 70）。`getAllHandlers` 返回所有命中处理器（供多播场景）；`getAllMatched` 返回携带执行前副作用钩子的候选（如 Regex 匹配结果延迟写入 `ctx.regexMatch`），仅对通过 scope 过滤、真正执行的候选调用 `apply`。
- `EventDispatcher`：拦截器链顺序为 —— 全局 preHandle → 声明式 preHandle → handler.method → 声明式 postHandle（逆序）→ 全局 postHandle（逆序）→ afterCompletion（始终，逆序）。`FinishError` 视为正常终止，不传 error 给 afterCompletion。
- 路由装饰器：`@OnCommand`、`@OnKeyword`、`@OnRegex`、`@OnStartsWith`、`@OnEndsWith`、`@OnFullMatch`、`@OnEvent`。
- 辅助装饰器：`@Permission(level)`、`@Scope(scope)`、`@Priority(n)` 设置路由元数据；`@Interceptor(cls, opts)` 声明式绑定拦截器（类级/方法级）；`@RequiresBotCapability('group_admin' | 'group_owner')` 声明 Bot 群权限要求。
- **`@Scope` 生效前提**：`Context` 构造时从 `ContextConfig.scopeExtractor(event)` 提取 `ctx.scope`；宿主若不配置 `scopeExtractor`，`ctx.scope` 恒为 `undefined`，所有非 `'all'` scope 的 handler 会在 `CompositeHandlerMapping` 层被静默跳过（无日志、无报错）。

**Session** (`src/session/`)
- `SessionManager<TContext>`：会话状态（类型、当前步骤、已收集数据）外置于 `SessionStore`（默认 `InMemorySessionStore`），是唯一事实源，进程内不保留会话状态；仅存超时定时器与最近交互上下文两类易失附属物。`start()` 返回 `'started' | 'rejected'`（同 key 已有活跃会话被拒绝）；`processMessage` 按记录中 `sessionType` 经 `registerSession()` 注册的重建工厂即时重建会话实例与状态机，`restoreState()` 恢复步骤后继续处理，再写回新状态。`LockProvider` 保证同 key 互斥。
- 会话参数持久化：子类实现 `serializeParams()`/`restoreParams()`，跨消息重建时恢复构造期传入的业务参数（如踢人确认会话的目标 QQ）。
- `StateMachine<TContext>`：有限状态机，`StateDefinition` 包含 `onEnter`/`onExit`/`onInput`，`onInput` 返回 `{ finished, nextState, data }`。
- 会话构建支持两种方式：`buildStates()` 配置式（优先）或装饰器 DSL。

**Logger** (`src/logger/`)
- 封装 pino，全局 `setLogger()` 统一注入到各模块。`LogBroadcaster` 允许外部订阅日志事件。

**Pool** (`src/pool/`)
- `ClientPool<TClient, TRole, TEvent>`：管理多个 `ClientAdapter` 实例，按角色字符串（`TRole`）分类，支持连接/断开、健康检测；`getClientRole(clientId)` 可反查已注册客户端的角色。
- `ClientAdapter`：由宿主实现的协议适配器接口，仅含 `connect()`/`disconnect()`（连接生命周期——何时重连、何时放弃——完全由适配器背后的客户端自行决定，连接池不再提供 `healthCheck`/`forceReconnect` 等反向操作生命周期的方法）。可选方法 `wireToPool?(pool: PoolEmitter, role: string): void` 在 `addClient()` 时由连接池自动调用，用于将客户端原生事件绑定到连接池；`PoolEmitter` 是为避免循环依赖而抽取的最小接口。`ClientState` 新增 `reconnecting` 状态，供适配器上报重连中的观测态。
- **路由策略**：`StickyStrategy`（同一 key 总路由到同一客户端）、`PriorityStrategy`（按 `priority` 数值升序优先）、`PriorityStickyStrategy`（两者结合）——这里的 `priority` 由调用方在构造 `RoutingCandidate` 时传入，与 `RoleDefinition.priority` 是两回事；`RoleDefinition`（`name`/`priority`）仅供宿主自行组织角色优先级语义，`ClientPool` 本身不消费它。`RoutingTable` 聚合策略并执行选择。
- **去重流水线**（`DedupPipeline`）：基于滑动窗口（`windowMs` + `maxCacheSize`）过滤重复事件，Key 由 `DedupKeyExtractor` 提取；收到事件后 emit `AggregatedEvent`。
- **可选模块**：在 `ExostriderOptions.pool` 中提供配置后，门面类自动在 bootstrap/shutdown 时管理连接生命周期。

### Config（独立工具模块）

**Config** (`src/config/`) — 基于 TypeBox 的 env 配置中心，两层 API：

- `defineEnvConfig(schema, opts)`：零缓存加载器工厂，把「读 env → 类型强转 → 填默认值 → 校验 → 加工 → 冻结」收敛为一个 `(env?) => Readonly<T>` 函数，适合跨域基础设施配置（测试可注入自定义 env）。
- `defineDomainEnvConfig(namespace, schema, opts)`：领域配置访问器，按 namespace 注册。首次访问加载并缓存冻结实例，之后全进程共享；同 namespace 重复定义幂等，异 schema 冲突立即抛 `EnvConfigError`。
- 辅助 API：`EnvConfigError`（统一异常）、`resetEnvConfigCache()`（仅测试用）、`validateRegisteredEnvConfigs()`（组合根启动期一次性 fail-fast 校验全部已注册 namespace）。
- **不走门面类与 DI**：配置加载后即不可变、无生命周期，直接 import 访问器即可；`Exostrider` 门面类不组装 Config，Config 不参与 bootstrap 流程。

### Message（独立工具模块）

**Message** (`src/message/`) — 平台无关的消息视图与命令解析：`MessageSegment` 结构类型（宿主判别联合段结构兼容，data 按约定名 text/qq/file/name/id 索引）、`Token`/`HeadRule`/`MessageView`/`Parsed` 类型、`head.prefix(p)`（**前缀必传**，框架不持有宿主配置）与 `head.word(trigger)` 两套词法规则、`parse(rule, { take })` 截断、`args.enums`/`textValues` 参数投影、`normalizeText`（唯一文本语义）、`resolveEnum`。零第三方依赖，纯 TS。`@OnCommand` 的 `take` 选项（`OnCommandOptions.take`，主命令与别名共享）经 `CommandHandlerMapping.getAllMatched` 的 apply 钩子写入 `ctx.attributes[COMMAND_TAKE_KEY]`，宿主 `ctx.command` 懒解析消费——路由层匹配保持纯文本，take 只影响参数形态。**不走门面类与 DI**，直接 import 访问器。

### 重要约定

- **Node.js 版本**：引擎要求 `>=24.17.0`（原生支持 TC39 装饰器元数据 `Symbol.metadata`）。
- **ESM only**：`moduleResolution: bundler`，`src/` 内部导入路径**禁止**使用 `.js` 后缀（直接写 `'./foo'` 即可）。
- **TC39 Stage 3 装饰器**：使用 `ClassMethodDecoratorContext`/`ClassDecoratorContext`，不是旧版 TypeScript 装饰器。
- **全局单例隔离**：`Exostrider` 设计为进程单实例。隔离测试时，每次测试前必须调用 `handlerRegistry.clear()`。
- **包导出路径**：`@aemeath-projects/exostrider`（主入口）、`/echo`、`/lifecycle`、`/dispatch`、`/session`、`/logger`、`/config`、`/pool`、`/message`、`/types`，均独立导出以支持 tree-shaking。

### 测试目录

- `tests/unit/`：单元测试，按模块分目录（`dispatch/`、`session/`、`pool/` 等）
- `tests/integration/`：集成测试（`facade.test.ts` 覆盖完整 bootstrap + 分发流程）
- `tests/robustness/`：并发/压力/边界场景测试
