import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import React from 'react'
import { transformWithOxc } from 'vite'

const sourceRoot = fileURLToPath(new URL('../../src/', import.meta.url))
const stubs = {
  DialogShell: 'dialog-shell', Icon: 'icon', Pagination: 'pagination',
  TaskDetailsTools: 'task-tools', ConfirmationDialog: 'confirmation-dialog',
  NodeIcon: 'node-icon', ExecutionTrendChart: 'execution-trend-chart',
}
const pureComponents = new Set(['FormFeedback', 'ExecutionDetails', 'FilterCheckbox', 'AnalyticsScopeFields', 'WorkflowRecommendations'])

// Evaluate actual imported utilities/services against each test's API stub.
// Stateful child dialogs stay opaque; pure shared components are rendered below.
export async function mount(file, name, props, api = async () => { throw new Error('Unexpected API request') }, { apiStream, args = (value) => [value] } = {}) {
  let index = 0
  const slots = []
  const effects = []
  const hooks = {
    useState(initial) {
      const id = index++
      if (!(id in slots)) slots[id] = typeof initial === 'function' ? initial() : initial
      return [slots[id], (next) => { slots[id] = typeof next === 'function' ? next(slots[id]) : next }]
    },
    useRef(initial) {
      const id = index++
      if (!(id in slots)) slots[id] = { current: initial }
      return slots[id]
    },
    useEffect(fn, deps) {
      const id = index++
      if (!slots[id] || deps.some((value, i) => !Object.is(value, slots[id].deps[i]))) {
        const previous = slots[id]
        slots[id] = { deps }
        effects.push(() => { previous?.cleanup?.(); slots[id].cleanup = fn() })
      }
    },
    useMemo(fn, deps) {
      const id = index++
      if (!slots[id] || deps.some((value, i) => !Object.is(value, slots[id].deps[i]))) slots[id] = { deps, value: fn() }
      return slots[id].value
    },
    useLayoutEffect(fn, deps) {
      hooks.useEffect(fn, deps)
    },
    useCallback(fn, deps) {
      return hooks.useMemo(() => fn, deps)
    },
  }
  const cache = new Map()
  async function load(filename, root = false) {
    if (!root && stubs[path.basename(filename, '.jsx')]) {
      const component = path.basename(filename, '.jsx')
      return { default: stubs[component], [component]: stubs[component] }
    }
    if (cache.has(filename)) return cache.get(filename)
    let source = await fs.readFile(filename, 'utf8')
    const bindings = { React }
    const imports = [...source.matchAll(/^import\s+([\s\S]*?)\s+from\s+['"]([^'"]+)['"]\s*;?$/gm)]
    for (const entry of imports) {
      const [, declaration, specifier] = entry
      let dependency
      if (specifier === 'react') dependency = { default: React, ...hooks }
      else if (specifier === 'react-dom') dependency = await import('react-dom')
      else if (/\/(?:api)(?:\.js)?$/.test(specifier)) dependency = { api, apiStream }
      else {
        let resolved = path.resolve(path.dirname(filename), specifier)
        if (!path.extname(resolved)) {
          try { await fs.access(`${resolved}.jsx`); resolved += '.jsx' }
          catch { resolved += '.js' }
        }
        dependency = await load(resolved)
      }
      const named = declaration.match(/\{([\s\S]*?)\}/)
      if (named) for (const part of named[1].split(',').map((value) => value.trim()).filter(Boolean)) {
        const [exported, local = exported] = part.split(/\s+as\s+/)
        bindings[local] = dependency[exported]
      }
      const defaultName = declaration.replace(/\{[\s\S]*?\}/, '').replace(/,/g, '').trim()
      if (defaultName) bindings[defaultName] = dependency.default
      source = source.replace(entry[0], '')
    }
    source = source.replace(/^import\s+['"][^'"]+['"]\s*;?$/gm, '')
    const exports = [...source.matchAll(/export\s+(?:default\s+)?(?:async\s+)?(?:function|const|class)\s+(\w+)/g)].map((match) => match[1])
    const defaultExport = source.match(/export default (?:async )?(?:function|class) (\w+)/)?.[1]
    source = source.replace(/export default /g, '').replace(/export /g, '')
    const compiled = await transformWithOxc(source, filename, { jsx: { runtime: 'classic' } })
    const values = new Function(...Object.keys(bindings), `${compiled.code}; return { ${exports.join(', ')}, default: ${defaultExport || 'undefined'} }`)(...Object.values(bindings))
    cache.set(filename, values)
    return values
  }
  const component = (await load(path.resolve(sourceRoot, file), true))[name]
  const render = () => { index = 0; return component(...args(props)) }
  async function flush() {
    render()
    while (effects.length) effects.shift()()
    await new Promise((resolve) => setImmediate(resolve))
    return render()
  }
  return { render, flush, dispose() { slots.forEach((slot) => slot?.cleanup?.()) } }
}

function expand(tree) {
  return typeof tree?.type === 'function' && pureComponents.has(tree.type.name) ? tree.type(tree.props) : tree
}

export function nodes(tree, predicate) {
  if (Array.isArray(tree)) return tree.flatMap((child) => nodes(child, predicate))
  if (!tree || typeof tree !== 'object') return []
  const resolved = expand(tree)
  if (resolved !== tree) return nodes(resolved, predicate)
  return [...(predicate(tree) ? [tree] : []), ...nodes(tree.props?.children, predicate)]
}

export function text(tree) {
  if (Array.isArray(tree)) return tree.map(text).join('')
  const resolved = expand(tree)
  return resolved && typeof resolved === 'object' ? text(resolved.props?.children) : String(resolved ?? '')
}

export const button = (tree, label) => {
  const found = nodes(tree, (node) => node.type === 'button' && text(node).trim() === label)[0]
  assert.ok(found, `Button ${label}`)
  return found
}

export const field = (tree, label) => {
  const found = nodes(tree, (node) => node.type === 'label' && text(node).trim().startsWith(label))[0]
  assert.ok(found, `Field ${label}`)
  return nodes(found, (node) => ['input', 'select', 'textarea'].includes(node.type))[0]
}

export const event = { preventDefault() {} }
