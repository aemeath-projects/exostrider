# Changelog

所有版本变更记录

## [1.3.0](https://github.com/aemeath-projects/exostrider/compare/v1.2.1...v1.3.0) (2026-08-04)

### 新功能

* **message:** 新增平台无关消息视图与命令解析独立模块 ([a467600](https://github.com/aemeath-projects/exostrider/commit/a467600726e059fbd99a0475eaa15b75970599a2))
## [1.2.1](https://github.com/aemeath-projects/exostrider/compare/v1.2.0...v1.2.1) (2026-08-02)

### 新功能

* **dispatch:** reply 返回平台结果并同步会话状态外置文档 ([823ab5d](https://github.com/aemeath-projects/exostrider/commit/823ab5d84500ed6e6041aec1785823308114b352))
* **session:** 会话状态外置到 SessionStore 并新增多候选分发支持 ([e0183ac](https://github.com/aemeath-projects/exostrider/commit/e0183ac1a667753c78f9cc5a9043d55f64775e5e))

### Bug 修复

* **logger:** 修复 multistream 子 stream 未指定 level 导致 debug/trace 日志被过滤 ([0df42c6](https://github.com/aemeath-projects/exostrider/commit/0df42c6edc6e8378736cfeadfa6dde242b418002))

### 重构

* **dispatch:** 移除未使用的模糊匹配工具模块 ([273b8cc](https://github.com/aemeath-projects/exostrider/commit/273b8cc53e64a70520099a4fee81de72657686a9))

### 文档

* **config:** 在项目文档中补充 config 模块说明 ([d60b9ae](https://github.com/aemeath-projects/exostrider/commit/d60b9ae77f62fae693bbffe4320c9d5769da8f0f))
## [1.2.0](https://github.com/aemeath-projects/exostrider/compare/v1.1.13...v1.2.0) (2026-07-31)

### 新功能

* **config:** 新增基于 TypeBox 的 env 配置中心 ([490e896](https://github.com/aemeath-projects/exostrider/commit/490e8967b58db328645643a332054976a44b4a30))
* **dispatch:** 新增事件多播扩展点，支持同一 matchConfig 多 handler ([2036a20](https://github.com/aemeath-projects/exostrider/commit/2036a20c09a9df2e2631fd64ae5ec18b51c4a8bb))
* **logger:** createLogger 新增 broadcast 选项，console 模式支持广播 ([c118617](https://github.com/aemeath-projects/exostrider/commit/c11861788612dd5274e3ba78c7ea4b374d239e86))
## [1.1.13](https://github.com/aemeath-projects/exostrider/compare/v1.1.12...v1.1.13) (2026-07-30)

### 新功能

* **dispatch:** 新增模糊匹配工具，改进拦截器链文档注释 ([713e36d](https://github.com/aemeath-projects/exostrider/commit/713e36db1e33c4c0594aab5334109f546b534d16))

### 重构

* **dispatch:** 精简 fuzzy.ts 中冗余的空值合并和变量内联 ([88e29b6](https://github.com/aemeath-projects/exostrider/commit/88e29b64d51a16740dd82ea9ebbc392c4fa35997))
## [1.1.12](https://github.com/aemeath-projects/exostrider/compare/v1.1.11...v1.1.12) (2026-07-29)

### 重构

* **dispatch:** 移除 HandlerOptions 中未使用的 tags 属性 ([60bd611](https://github.com/aemeath-projects/exostrider/commit/60bd611dffe7962801a6596ba7e2a5e0b432257b))
## [1.1.11](https://github.com/aemeath-projects/exostrider/compare/v1.1.10...v1.1.11) (2026-07-24)

### 新功能

* **echo:** echoDirConfig 新增 include 白名单 glob 过滤 ([d09a098](https://github.com/aemeath-projects/exostrider/commit/d09a09899af5296feb69c3720c5040ef72f420dc))
* **logger:** 新增 AsyncLocalStorage trace context 基础设施 ([99a9f2e](https://github.com/aemeath-projects/exostrider/commit/99a9f2ee70a6774527070d6f2d6e5aa99be3d957))
* **logger:** createLogger 接入 mixin 自动附加 traceId ([71f7309](https://github.com/aemeath-projects/exostrider/commit/71f73096ba982ad1f01c4f240a060f4fd3a7266a))

### 文档

* **core:** 补充各模块 JSDoc 文档注释 ([17dbab2](https://github.com/aemeath-projects/exostrider/commit/17dbab29ebcbf5a0af3ff0e45c2e40f72b75073f))
## [1.1.10](https://github.com/aemeath-projects/exostrider/compare/v1.1.9...v1.1.10) (2026-07-17)


### 新功能

* **dispatch:** 新增 dispatch 级拦截器与自定义 Context 构造工厂，修复 SERVICE_INJECTS 注入失效 ([5d3ba50](https://github.com/aemeath-projects/exostrider/commit/5d3ba507d4e94905438bbd39cfe7be4e0eb8e23b))


### 重构

* **lifecycle,session:** 消除 DI 注入逻辑重复，session 模块拆分并接入 TimeoutConfig/TransitionConfig ([1016169](https://github.com/aemeath-projects/exostrider/commit/1016169d0b12fd36d4bec01179b91e42925d3c19))

## [1.1.9](https://github.com/aemeath-projects/exostrider/compare/v1.1.8...v1.1.9) (2026-07-11)


### 重构

* **pool:** 精简为纯观测聚合，删除 healthCheck/forceReconnect ([90df244](https://github.com/aemeath-projects/exostrider/commit/90df244ce0dcdc82589568a82dd17d6019b4b911))

## [1.1.8](https://github.com/aemeath-projects/exostrider/compare/v1.1.7...v1.1.8) (2026-07-11)


### Bug 修复

* **pool:** 健康检查失败时先尝试强制重连，不再单次失败即标记 error ([5992e19](https://github.com/aemeath-projects/exostrider/commit/5992e19988594418df072c4a313773b181463e25))

## [1.1.7](https://github.com/aemeath-projects/exostrider/compare/v1.1.6...v1.1.7) (2026-07-08)


### 重构

* 精简 ClientPool API 并新增 scopeExtractor 上下文提取回调 ([6d700db](https://github.com/aemeath-projects/exostrider/commit/6d700dbebedec6bd7ab70f93a7443d3243affccc))

## [1.1.6](https://github.com/aemeath-projects/exostrider/compare/v1.1.5...v1.1.6) (2026-07-08)


### 重构

* 强制 barrel 文件导入并移除 prepublishOnly 脚本 ([a50b894](https://github.com/aemeath-projects/exostrider/commit/a50b894f601fb8c6dd01ebf464b5f6c2f28c86c1))

## [1.1.5](https://github.com/aemeath-projects/exostrider/compare/v1.1.4...v1.1.5) (2026-07-04)


### 重构

* **dispatch:** 移除 SettingNode 装饰器机制，恢复框架抽象边界 ([5aa8828](https://github.com/aemeath-projects/exostrider/commit/5aa8828146af4d8fa077d9003546047420fb335a))

## [1.1.4](https://github.com/aemeath-projects/exostrider/compare/v1.1.3...v1.1.4) (2026-06-24)


### 新功能

* **logger:** 实现 Spring Boot 风格 console 日志输出 ([c2f9a40](https://github.com/aemeath-projects/exostrider/commit/c2f9a403056a5f58e98b70960f2b3a9406526a44))

## [1.1.3](https://github.com/aemeath-projects/exostrider/compare/v1.1.2...v1.1.3) (2026-06-24)


### 新功能

* **logger:** 添加 Windows 终端兼容层（chcp 65001 + ANSI 检测） ([5f79f99](https://github.com/aemeath-projects/exostrider/commit/5f79f99648ab873db44b67a44f06556814c19044))


### Bug 修复

* **lifecycle:** 修复拓扑排序中同一 provider 多 serviceKey 的 inDegree 重复计数 ([18054f3](https://github.com/aemeath-projects/exostrider/commit/18054f399e1c68a1d2dd3ce77bd05a86ad497fbf))


### 文档

* 更新changelog ([21de33a](https://github.com/aemeath-projects/exostrider/commit/21de33a6b775580171415e51b77f6bcf300952ee))

## [1.1.2](https://github.com/aemeath-projects/exostrider/compare/v1.1.1...v1.1.2) (2026-06-24)


### 新功能

* **dispatch:** 添加 @RequiresBotCapability 装饰器，支持 Bot 群内权限声明 ([d177051](https://github.com/aemeath-projects/exostrider/commit/d177051045f3ea3a078747d3ca4ce1ead7975c3c))


### Bug 修复

* **dispatch:** 全局拦截器阻断时不再调用声明式拦截器的 afterCompletion ([4c47be5](https://github.com/aemeath-projects/exostrider/commit/4c47be5f44de86efa8c4ba20baf82704a5577a98))

## [1.1.1](https://github.com/aemeath-projects/exostrider/compare/v1.1.0...v1.1.1) (2026-06-23)


### 新功能

* **pool:** 完善 Pool 生命周期与客户端事件绑定 ([4e079c5](https://github.com/aemeath-projects/exostrider/commit/4e079c54da0d69be34b03c5a0357a47e2c710040))

## [1.1.0](https://github.com/aemeath-projects/exostrider/compare/v1.0.1...v1.1.0) (2026-06-23)


### 新功能

* **pool:** 集成 pool 生命周期管理，完善 ClientPool API 与测试覆盖 ([7ab7b95](https://github.com/aemeath-projects/exostrider/commit/7ab7b959806a19ad44893a95f0d9da777d1893d2))
* **pool:** 新增 pool 模块，支持客户端池管理和负载均衡 ([8da5183](https://github.com/aemeath-projects/exostrider/commit/8da5183430a517d00dd47f17ad4ee23690e71cb7))


### 文档

* 更新框架文档与包元数据，反映 Pool 模块功能 ([bade746](https://github.com/aemeath-projects/exostrider/commit/bade7465c6150e1aa31722d46932270c6fea13be))
* 更新codecov badge ([9c7c1c6](https://github.com/aemeath-projects/exostrider/commit/9c7c1c6f96ebe2972dd1cd882b9a1a481ffdb219))

## [1.0.1](https://github.com/aemeath-projects/exostrider/compare/v1.0.0...v1.0.1) (2026-06-22)


### 重构

* **core:** 统一导入规范与代码风格规则 ([8fe592f](https://github.com/aemeath-projects/exostrider/commit/8fe592f21afd169b5608e1660eba99aca7e69c45))

## 1.0.0 (2026-06-22)


### 新功能

* **core:** 初始化 Exostrider 事件驱动框架库 ([7784cf7](https://github.com/aemeath-projects/exostrider/commit/7784cf78fe482cb22d85d09085b17a120611d518))
