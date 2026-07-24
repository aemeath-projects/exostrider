import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { describe, it, expect, afterEach } from 'vitest'

import type { EchoConfig, EchoValidator } from '../../../src'
import { EchoLoader } from '../../../src/echo'

/** 创建临时目录，返回路径。 */
async function makeTmpDir(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'echo-loader-include-test-'))
}

describe('EchoLoader include 白名单', () => {
  const tmpDirs: string[] = []

  afterEach(async () => {
    await Promise.all(tmpDirs.map((d) => fs.rm(d, { recursive: true, force: true })))
    tmpDirs.length = 0
  })

  async function createTmpDir(): Promise<string> {
    const dir = await makeTmpDir()
    tmpDirs.push(dir)
    return dir
  }

  it('未配置 include 时行为不变（全部纳入，仅受 exclude 约束）', async () => {
    const tmpDir = await createTmpDir()
    await fs.writeFile(path.join(tmpDir, 'a.js'), 'export const x = 1;\n')
    await fs.writeFile(path.join(tmpDir, 'b.js'), 'export const x = 2;\n')

    const config: EchoConfig = { echoes: { domain: { dir: tmpDir } } }
    const loader = new EchoLoader(config, '/')
    const result = await loader.discoverByType('domain')

    expect(result).toHaveLength(2)
  })

  it('配置 include 后仅匹配白名单 glob 的文件被发现', async () => {
    const tmpDir = await createTmpDir()
    await fs.mkdir(path.join(tmpDir, 'alpha'))
    await fs.mkdir(path.join(tmpDir, 'beta'))
    await fs.writeFile(path.join(tmpDir, 'alpha', 'index.js'), 'export const x = 1;\n')
    await fs.writeFile(path.join(tmpDir, 'alpha', 'service.js'), 'export const x = 2;\n')
    await fs.writeFile(path.join(tmpDir, 'beta', 'index.js'), 'export const x = 3;\n')
    await fs.writeFile(path.join(tmpDir, 'top.js'), 'export const x = 4;\n')

    const config: EchoConfig = { echoes: { domain: { dir: tmpDir, include: ['*/index.js'] } } }
    const loader = new EchoLoader(config, '/')
    const result = await loader.discoverByType('domain')

    expect(result).toHaveLength(2)
    const paths = result.map((e) => e.path.replace(/\\/g, '/')).sort()
    expect(paths.some((p) => p.endsWith('alpha/index.js'))).toBe(true)
    expect(paths.some((p) => p.endsWith('beta/index.js'))).toBe(true)
  })

  it('include 与 exclude 组合：先白名单再黑名单', async () => {
    const tmpDir = await createTmpDir()
    await fs.mkdir(path.join(tmpDir, 'alpha'))
    await fs.mkdir(path.join(tmpDir, 'beta'))
    await fs.writeFile(path.join(tmpDir, 'alpha', 'index.js'), 'export const x = 1;\n')
    await fs.writeFile(path.join(tmpDir, 'beta', 'index.js'), 'export const x = 2;\n')

    const config: EchoConfig = {
      echoes: {
        domain: { dir: tmpDir, include: ['*/index.js'], exclude: ['beta/**'] },
      },
    }
    const loader = new EchoLoader(config, '/')
    const result = await loader.discoverByType('domain')

    expect(result).toHaveLength(1)
    expect(result[0].path.replace(/\\/g, '/').endsWith('alpha/index.js')).toBe(true)
  })

  it('include 为空数组时全部排除', async () => {
    const tmpDir = await createTmpDir()
    await fs.writeFile(path.join(tmpDir, 'a.js'), 'export const x = 1;\n')

    const config: EchoConfig = { echoes: { domain: { dir: tmpDir, include: [] } } }
    const loader = new EchoLoader(config, '/')
    const result = await loader.discoverByType('domain')

    expect(result).toHaveLength(0)
  })

  it('多个 include 模式组合：不同模式各自命中', async () => {
    const tmpDir = await createTmpDir()
    await fs.mkdir(path.join(tmpDir, 'alpha'))
    await fs.writeFile(path.join(tmpDir, 'alpha', 'handler.js'), 'export const x = 1;\n')
    await fs.writeFile(path.join(tmpDir, 'top.js'), 'export const x = 2;\n')
    await fs.writeFile(path.join(tmpDir, 'ignored.js'), 'export const x = 3;\n')

    const config: EchoConfig = {
      echoes: { domain: { dir: tmpDir, include: ['alpha/handler.js', 'top.js'] } },
    }
    const loader = new EchoLoader(config, '/')
    const result = await loader.discoverByType('domain')

    expect(result).toHaveLength(2)
    const names = result.map((e) => e.name).sort()
    expect(names).toEqual(['handler', 'top'])
  })

  it('include 匹配根目录文件，子目录不命中', async () => {
    const tmpDir = await createTmpDir()
    await fs.mkdir(path.join(tmpDir, 'sub'))
    await fs.writeFile(path.join(tmpDir, 'a.js'), 'export const x = 1;\n')
    await fs.writeFile(path.join(tmpDir, 'b.ts'), 'export const x = 2;\n')
    await fs.writeFile(path.join(tmpDir, 'sub', 'c.js'), 'export const x = 3;\n')

    const config: EchoConfig = { echoes: { domain: { dir: tmpDir, include: ['*.js'] } } }
    const loader = new EchoLoader(config, '/')
    const result = await loader.discoverByType('domain')

    expect(result).toHaveLength(1)
    expect(result[0].name).toBe('a')
  })

  it('深度嵌套目录 + ** glob 匹配任意深度', async () => {
    const tmpDir = await createTmpDir()
    await fs.mkdir(path.join(tmpDir, 'alpha'))
    await fs.mkdir(path.join(tmpDir, 'alpha', 'beta'))
    await fs.mkdir(path.join(tmpDir, 'alpha', 'beta', 'gamma'))
    await fs.writeFile(path.join(tmpDir, 'alpha', 'index.js'), 'export const x = 1;\n')
    await fs.writeFile(path.join(tmpDir, 'alpha', 'beta', 'index.js'), 'export const x = 2;\n')
    await fs.writeFile(
      path.join(tmpDir, 'alpha', 'beta', 'gamma', 'index.js'),
      'export const x = 3;\n',
    )
    await fs.writeFile(path.join(tmpDir, 'alpha', 'service.js'), 'export const x = 4;\n')

    const config: EchoConfig = { echoes: { domain: { dir: tmpDir, include: ['**/index.js'] } } }
    const loader = new EchoLoader(config, '/')
    const result = await loader.discoverByType('domain')

    expect(result).toHaveLength(3)
    const paths = result.map((e) => e.path.replace(/\\/g, '/'))
    expect(paths.some((p) => p.endsWith('alpha/index.js'))).toBe(true)
    expect(paths.some((p) => p.endsWith('beta/index.js'))).toBe(true)
    expect(paths.some((p) => p.endsWith('gamma/index.js'))).toBe(true)
  })

  it('discoverAll 多类型各自 include 独立生效', async () => {
    const domainDir = await createTmpDir()
    const handlerDir = await createTmpDir()
    await fs.writeFile(path.join(domainDir, 'alpha.js'), 'export const x = 1;\n')
    await fs.writeFile(path.join(domainDir, 'beta.js'), 'export const x = 2;\n')
    await fs.writeFile(path.join(handlerDir, 'h1.js'), 'export const x = 3;\n')
    await fs.writeFile(path.join(handlerDir, 'h2.js'), 'export const x = 4;\n')

    const config: EchoConfig = {
      echoes: {
        domain: { dir: domainDir, include: ['alpha.js'] },
        handler: { dir: handlerDir, include: ['h1.js'] },
      },
    }
    const loader = new EchoLoader(config, '/')
    const manifest = await loader.discoverAll()

    expect(manifest.entries.get('domain')).toHaveLength(1)
    expect(manifest.entries.get('domain')![0].name).toBe('alpha')
    expect(manifest.entries.get('handler')).toHaveLength(1)
    expect(manifest.entries.get('handler')![0].name).toBe('h1')
  })

  it('include 与 validator 叠加：include 筛选后再经 validator 过滤', async () => {
    const tmpDir = await createTmpDir()
    await fs.writeFile(path.join(tmpDir, 'valid.js'), 'export const valid = true;\n')
    await fs.writeFile(path.join(tmpDir, 'invalid.js'), 'export const valid = false;\n')
    // 这个文件虽然匹配 include，但被 validator 拒绝
    await fs.writeFile(path.join(tmpDir, 'rejected.js'), 'export const x = 1;\n')
    // 这个文件不匹配 include，即使 validator 接受也不应出现
    await fs.writeFile(path.join(tmpDir, 'filtered-out.js'), 'export const valid = true;\n')

    const validator: EchoValidator = {
      validate(mod: unknown): boolean {
        return (mod as Record<string, unknown>).valid === true
      },
    }

    const config: EchoConfig = {
      echoes: { domain: { dir: tmpDir, include: ['valid.js', 'rejected.js'] } },
    }
    const loader = new EchoLoader(config, '/', { validators: { domain: validator } })
    const result = await loader.discoverByType('domain')

    expect(result).toHaveLength(1)
    expect(result[0].name).toBe('valid')
  })

  it('include 模式匹配不到任何文件时返回空列表', async () => {
    const tmpDir = await createTmpDir()
    await fs.writeFile(path.join(tmpDir, 'a.js'), 'export const x = 1;\n')
    await fs.writeFile(path.join(tmpDir, 'b.ts'), 'export const x = 2;\n')

    const config: EchoConfig = {
      echoes: { domain: { dir: tmpDir, include: ['nonexistent/*.js'] } },
    }
    const loader = new EchoLoader(config, '/')
    const result = await loader.discoverByType('domain')

    expect(result).toHaveLength(0)
  })

  it('重叠的 include 模式不导致同一文件重复出现', async () => {
    const tmpDir = await createTmpDir()
    await fs.writeFile(path.join(tmpDir, 'a.js'), 'export const x = 1;\n')
    await fs.writeFile(path.join(tmpDir, 'b.js'), 'export const x = 2;\n')

    const config: EchoConfig = {
      echoes: { domain: { dir: tmpDir, include: ['*.js', 'a*.js'] } },
    }
    const loader = new EchoLoader(config, '/')
    const result = await loader.discoverByType('domain')

    expect(result).toHaveLength(2)
    const names = result.map((e) => e.name).sort()
    expect(names).toEqual(['a', 'b'])
  })
})
