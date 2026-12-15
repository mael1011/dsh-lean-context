#!/usr/bin/env node
/**
 * Dependency-free package consistency check:
 * - manifest shape, exports and `files` coverage
 * - bundle patch row
 * - locale metadata and detail documents/images
 * - icon and preview SVG constraints
 * - runtime module and export loading
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const abs = (relative) => path.join(root, relative)
const readText = (relative) => readFileSync(abs(relative), 'utf8')
const readJson = (relative) => JSON.parse(readText(relative))

let checks = 0
const failures = []

function check(name, run) {
  checks += 1
  try {
    const result = run()
    if (result === false) failures.push(`${name}: check failed`)
  } catch (error) {
    failures.push(`${name}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

function walk(dir = root, prefix = '') {
  const entries = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) entries.push(...walk(path.join(dir, entry.name), relative))
    else entries.push(relative)
  }
  return entries
}

function escapeRegex(value) {
  return value.replace(/[.+^${}()|[\]\\]/g, '\\$&')
}

function matchesPattern(pattern, file) {
  const normalized = String(pattern).replace(/^\.\//, '')
  if (normalized.endsWith('/**')) {
    return file.startsWith(`${normalized.slice(0, -3)}/`)
  }
  if (!normalized.includes('*')) {
    return file === normalized || file.startsWith(`${normalized}/`)
  }
  const regex = new RegExp(`^${normalized.split('*').map(escapeRegex).join('[^/]*')}$`)
  return regex.test(file)
}

const files = walk()
const packageJson = readJson('package.json')
const locales = ['en', 'zh']

check('package name is dsh-lean-context', () => packageJson.name === 'dsh-lean-context')
check('package version is semver', () => /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(packageJson.version))
check('package is an ES module', () => packageJson.type === 'module')
check('package is MIT licensed with LICENSE file', () => packageJson.license === 'MIT' && existsSync(abs('LICENSE')))
check('bundle patch is declared', () => packageJson.dsh?.bundle?.patch === './cordis.patch.yml')
check('bundle patch exists', () => existsSync(abs('cordis.patch.yml')))

const patch = readText('cordis.patch.yml')
check('patch inserts the lean-context row', () => patch.includes('- insert:')
  && patch.includes('id: lean-context')
  && patch.includes('name: dsh-lean-context'))

const exportTargets = {
  '.': 'index.js',
  './icon': 'icon.svg',
  './package.json': 'package.json',
}
check('runtime exports exist', () => {
  const exportsField = packageJson.exports ?? {}
  for (const [subpath, file] of Object.entries(exportTargets)) {
    if (exportsField[subpath] !== `./${file}`) throw new Error(`exports["${subpath}"] is not ./${file}`)
    if (!existsSync(abs(file))) throw new Error(`missing ${file}`)
  }
  if (exportsField['./locale/*.json'] !== './locale/*.json') {
    throw new Error('missing ./locale/*.json export')
  }
  return true
})

check('files field covers every shipped file', () => {
  if (!Array.isArray(packageJson.files) || packageJson.files.length === 0) {
    throw new Error('package.json files is empty')
  }
  for (const pattern of packageJson.files) {
    if (!files.some((file) => matchesPattern(pattern, file))) {
      throw new Error(`files entry matches nothing: ${pattern}`)
    }
  }
  const devOnly = (file) => file === 'package.json'
    || file === '.gitignore'
    || file.startsWith('scripts/')
    || file.startsWith('test/')
  for (const file of files) {
    if (devOnly(file)) continue
    if (!packageJson.files.some((pattern) => matchesPattern(pattern, file))) {
      throw new Error(`file not covered by files: ${file}`)
    }
  }
  return true
})

check('locale export pattern resolves', () => {
  for (const locale of locales) {
    if (!existsSync(abs(`locale/${locale}.json`))) throw new Error(`missing locale/${locale}.json`)
  }
  return true
})

for (const locale of locales) {
  const localePath = `locale/${locale}.json`
  check(`${locale} locale parses`, () => readJson(localePath) !== null)
  const localeData = readJson(localePath)
  const meta = localeData.meta ?? {}
  check(`${locale} meta has title and description`, () => typeof meta.title === 'string'
    && meta.title.trim().length > 0
    && typeof meta.description === 'string'
    && meta.description.trim().length > 0)
  check(`${locale} description mentions the command surface`, () => meta.description.includes('/lean-context')
    && meta.description.includes('status')
    && meta.description.includes('expand')
    && meta.description.includes('search'))
  check(`${locale} detail path is a docs markdown file`, () => typeof meta.detail === 'string'
    && /^docs\/[^/]+\.md$/.test(meta.detail)
    && existsSync(abs(meta.detail)))
  check(`${locale} detail document is one image line beside its image`, () => {
    const detailPath = meta.detail
    const lines = readText(detailPath).split(/\r?\n/).filter((line) => line.trim().length > 0)
    if (lines.length !== 1) throw new Error(`expected exactly one non-empty line, found ${lines.length}`)
    const match = /^!\[[^\]]+\]\(([^)]+)\)$/.exec(lines[0].trim())
    if (match === null) throw new Error('line is not a Markdown image')
    const imagePath = path.resolve(path.dirname(abs(detailPath)), match[1])
    const docsDir = path.resolve(abs('docs'))
    if (!imagePath.startsWith(`${docsDir}${path.sep}`)) throw new Error('image is outside docs/')
    if (!existsSync(imagePath)) throw new Error(`missing image ${match[1]}`)
    if (statSync(imagePath).size > 5 * 1024 * 1024) throw new Error('image exceeds 5 MiB')
    return true
  })
}

function checkSvg(relative, width, height, maxBytes) {
  const text = readText(relative)
  const size = statSync(abs(relative)).size
  if (!/^\s*<svg[\s>]/.test(text)) throw new Error('does not start with <svg>')
  if (!text.includes(`width="${width}"`) || !text.includes(`height="${height}"`)) {
    throw new Error(`expected width="${width}" height="${height}"`)
  }
  if (!text.includes(`viewBox="0 0 ${width} ${height}"`)) throw new Error('unexpected viewBox')
  if (size > maxBytes) throw new Error(`size ${size} exceeds ${maxBytes}`)
  if (/<(?:script|style|foreignObject|text|tspan|font|animate|animateTransform|set|image)\b/i.test(text)) {
    throw new Error('contains a prohibited element')
  }
  if (/\son[a-z]+\s*=/i.test(text)) throw new Error('contains an event handler')
  if (/javascript:/i.test(text)) throw new Error('contains a javascript: URL')
  if (/(?:href|src)\s*=\s*["'](?:https?:)?\/\//i.test(text)) throw new Error('contains a remote resource')
  if (/url\(\s*["']?(?:https?:)?\/\//i.test(text)) throw new Error('contains a remote paint server')
  if (/@import|@font-face/i.test(text)) throw new Error('contains remote style directives')
  return true
}

check('icon.svg is a valid 36x36 self-contained icon', () => checkSvg('icon.svg', 36, 36, 256 * 1024))
check('docs/preview.svg is a valid 640x300 self-contained feature image', () => checkSvg('docs/preview.svg', 640, 300, 5 * 1024 * 1024))

const runtimeModules = [
  'index.js',
  'src/config.js',
  'src/estimate.js',
  'src/summarize.js',
  'src/archive.js',
  'src/commands.js',
]
const asyncFailures = []
for (const relative of runtimeModules) {
  checks += 1
  try {
    await import(pathToFileURL(abs(relative)).href)
  } catch (error) {
    asyncFailures.push(`${relative}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

let plugin = null
try {
  plugin = await import(pathToFileURL(abs('index.js')).href)
} catch (error) {
  failures.push(`index.js import failed: ${error instanceof Error ? error.message : String(error)}`)
}
check('index.js exports name, inject and apply', () => plugin !== null
  && plugin.name === 'lean-context'
  && Array.isArray(plugin.inject)
  && typeof plugin.apply === 'function')
check('inject lists llm, commands and tokenMeter', () => Array.isArray(plugin?.inject)
  && ['llm', 'commands', 'tokenMeter'].every((service) => plugin.inject.includes(service)))

for (const message of asyncFailures) failures.push(message)

if (failures.length > 0) {
  console.error(`dsh-lean-context package check FAILED (${failures.length} of ${checks}):`)
  for (const failure of failures) console.error(` - ${failure}`)
  process.exitCode = 1
} else {
  console.log(`dsh-lean-context package check OK (${checks} checks)`)
}
