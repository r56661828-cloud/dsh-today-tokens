import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const readJson = (rel) => JSON.parse(readFileSync(join(ROOT, rel), 'utf8'))
const exists = (rel) => existsSync(join(ROOT, rel))

const pkg = readJson('package.json')
const en = readJson('locale/en.json')
const zh = readJson('locale/zh.json')

test('package.json declares version 0.4.1 and DSH engine ^0.3.0-rc.3', () => {
  assert.equal(pkg.version, '0.4.1')
  assert.deepEqual(pkg.engines, { dsh: '^0.3.0-rc.3' })
})

test('package.json exports expose index, client, locale, and icon', () => {
  assert.deepEqual(pkg.exports, {
    '.': './index.js',
    './client': './client.js',
    './locale/*.json': './locale/*.json',
    './icon': './icon.svg',
  })
})

test('package.json files list ships the plugin runtime, assets, and README', () => {
  const files = new Set(pkg.files)
  for (const entry of [
    'index.js',
    'client.js',
    'client.*.js',
    'host/*',
    'cordis.patch.yml',
    'locale/*.json',
    'icon.svg',
    'README.md',
  ]) {
    assert.ok(files.has(entry), `files is missing ${entry}`)
  }
})

test('package.json dsh manifest wires the bundle patch and web client', () => {
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(pkg.dsh.client.platform, 'web')
  assert.equal(pkg.dsh.client.immediately, true)
  for (const dep of [
    '@deepseek-ai/dsh-client-locale',
    '@deepseek-ai/dsh-client-ui-sidebar',
    '@deepseek-ai/dsh-client-ui-slots',
  ]) {
    assert.ok(pkg.dsh.client.inject.includes(dep), `inject is missing ${dep}`)
  }
})

test('package.json export targets and shipped manifest files exist on disk', () => {
  for (const target of [pkg.exports['.'], pkg.exports['./client'], pkg.exports['./icon'], './locale/en.json', './locale/zh.json', pkg.dsh.bundle.patch, './README.md']) {
    assert.ok(exists(target), `missing export/manifest file: ${target}`)
  }
  assert.ok(exists('locale/en.json'))
  assert.ok(exists('locale/zh.json'))
})

test('cordis.patch.yml registers the bundle by its package name', () => {
  const patch = readFileSync(join(ROOT, 'cordis.patch.yml'), 'utf8')
  assert.match(patch, /^\s*-\s*id:\s*today-tokens\s*$/m)
  assert.match(patch, new RegExp(`^\\s*name:\\s*['"]?${pkg.name}['"]?\\s*$`, 'm'))
})

test('locale metadata has titles, accurate descriptions, and no stale gauge-ring copy', () => {
  for (const [lang, locale] of [['en', en], ['zh', zh]]) {
    assert.equal(typeof locale.meta.title, 'string', `${lang} meta.title`)
    assert.ok(locale.meta.title.trim().length > 0, `${lang} meta.title is empty`)
    assert.equal(typeof locale.meta.description, 'string', `${lang} meta.description`)
    assert.ok(locale.meta.description.trim().length > 0, `${lang} meta.description is empty`)
    assert.equal(locale.meta.detail, undefined, `${lang} meta.detail should be omitted so detail falls back to README`)
    assert.doesNotMatch(locale.meta.description, /gauge ring/i, `${lang} mentions removed gauge ring`)
    assert.doesNotMatch(locale.meta.description, /仪表环/, `${lang} mentions removed 仪表环`)
  }
  assert.equal(en.meta.title, 'Today tokens')
  assert.equal(zh.meta.title, '今日 tokens')
})

test('en description covers entry point, capabilities, and limits', () => {
  const d = en.meta.description
  assert.match(d, /sidebar/i)
  assert.ok(d.includes('Usage stats'))
  assert.match(d, /cache hit/i)
  assert.match(d, /7-day|last 7 days/i)
  assert.match(d, /success rate/i)
  assert.match(d, /details table/i)
  assert.match(d, /cost/i)
  assert.match(d, /provider\/model/i)
})

test('zh description covers entry point, capabilities, and limits', () => {
  const d = zh.meta.description
  assert.match(d, /侧边栏/)
  assert.ok(d.includes('用量统计'))
  assert.match(d, /缓存命中/)
  assert.match(d, /7 天|7 日/)
  assert.match(d, /成功率/)
  assert.match(d, /明细表/)
  assert.match(d, /费用/)
  assert.match(d, /provider\/model/)
})

test('icon.svg is a small, script-free SVG', () => {
  const file = join(ROOT, 'icon.svg')
  assert.ok(existsSync(file), 'icon.svg is missing')
  assert.ok(statSync(file).size <= 256 * 1024, 'icon.svg exceeds 256 KiB')
  const svg = readFileSync(file, 'utf8')
  assert.ok(svg.startsWith('<svg'), 'icon.svg must start with <svg')
  assert.doesNotMatch(svg, /<script/i)
  assert.doesNotMatch(svg, /\son\w+\s*=/i)
  assert.doesNotMatch(svg, /<foreignObject/i)
})
