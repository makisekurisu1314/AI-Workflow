import { useEffect, useRef } from 'react'
import {
  resolveTextReference,
  textReferenceExpression,
} from '../utils/workflowTextReferences'

function outputKey(part) {
  return JSON.stringify([part.node_id, part.field])
}

export function textEditorParts(value, binding) {
  if (binding?.source === 'template') return binding.parts
  if (binding) return [binding]
  return value ? [{ source: 'literal', value }] : []
}

export function textEditorValue(parts, previousBinding) {
  if (parts.every((part) => part.source === 'literal')) {
    // A literal-only imported template may intentionally preserve whitespace.
    if (previousBinding?.source === 'template' && parts.length &&
        previousBinding.parts.every((part) => part.source === 'literal')) {
      return ['', { source: 'template', parts }]
    }
    return [parts.map((part) => part.value).join(''), null]
  }
  if (parts.length === 1 && ['input', 'node_output'].includes(previousBinding?.source) &&
      JSON.stringify(parts[0]) === JSON.stringify(previousBinding)) {
    return ['', parts[0]]
  }
  return ['', { source: 'template', parts }]
}

function readParts(editor) {
  const parts = []
  function appendText(value) {
    if (!value) return
    const last = parts.at(-1)
    if (last?.source === 'literal') last.value += value
    else parts.push({ source: 'literal', value })
  }
  for (const child of editor.childNodes) {
    if (child.dataset?.variable) parts.push(JSON.parse(child.dataset.variable))
    else if (child.nodeName === 'BR') {
      if (editor.childNodes.length > 1) appendText('\n')
    } else appendText(child.textContent)
  }
  return parts
}

export function WorkflowTextEditor({
  label,
  value,
  binding,
  outputs,
  multiline = true,
  readOnly,
  onActivate,
  onSearch,
  onBrowse,
  onChange,
}) {
  const editor = useRef(null)
  const latestInsert = useRef(null)
  const range = useRef(null)
  const composing = useRef(false)
  const restoringFocus = useRef(false)
  const cancelInlineEdit = useRef(null)
  const suggestionRange = useRef(null)
  const emitted = useRef(null)

  function chipLabel(part) {
    if (part.source === 'input') return part.field + (part.pointer || '')
    return (outputs.find((output) => output.value === outputKey(part))?.label || part.field) +
      (part.pointer || '')
  }

  function createChip(part) {
    const chip = editor.current.ownerDocument.createElement('button')
    chip.type = 'button'
    chip.className = 'workflow-variable-chip'
    chip.contentEditable = 'false'
    chip.dataset.variable = JSON.stringify(part)
    chip.textContent = chipLabel(part)
    chip.title = textReferenceExpression(part)
    chip.setAttribute('aria-label', `${readOnly ? 'Variable' : 'Select variable'} ${chip.textContent}`)
    if (readOnly) chip.tabIndex = -1
    return chip
  }

  function editChip(chip) {
    const element = editor.current
    cancelInlineEdit.current?.()
    const part = JSON.parse(chip.dataset.variable)
    const original = textReferenceExpression(part)
    const field = element.ownerDocument.createElement('input')
    field.type = 'text'
    field.className = 'workflow-variable-inline-input'
    field.value = original
    field.size = Math.min(Math.max(original.length, 15), 35)
    field.setAttribute('aria-label', 'Edit variable expression')
    const wrapper = element.ownerDocument.createElement('span')
    wrapper.contentEditable = 'false'
    wrapper.dataset.variable = chip.dataset.variable
    wrapper.append(field)
    closeSuggestions()
    chip.replaceWith(wrapper)

    function finish(commit, refocus = false) {
      if (!element.contains(wrapper)) return
      const text = field.value.trim()
      const expression = text.startsWith('${') && text.endsWith('}') ? text.slice(2, -1) : text
      const next = text === original ? part : resolveTextReference(expression, outputs)
      const changed = commit && (Boolean(next) || !text)
      const replacement = changed
        ? (next ? createChip(next) : element.ownerDocument.createTextNode(''))
        : chip
      cancelInlineEdit.current = null
      wrapper.replaceWith(replacement)
      if (refocus) {
        restoringFocus.current = true
        element.focus()
        restoringFocus.current = false
        const position = element.ownerDocument.createRange()
        position.setStartAfter(replacement)
        position.collapse(true)
        const selection = element.ownerDocument.getSelection()
        selection.removeAllRanges()
        selection.addRange(position)
      }
      if (changed && text !== original) emitChange()
    }

    cancelInlineEdit.current = () => finish(false)
    field.addEventListener('keydown', (event) => {
      if (event.isComposing || !['Enter', 'Escape'].includes(event.key)) return
      event.preventDefault()
      event.stopPropagation()
      if (event.key === 'Escape') finish(false, true)
    })
    field.addEventListener('blur', () => finish(true))
    field.focus()
    field.select()
  }

  useEffect(() => {
    const element = editor.current
    if (!element || composing.current) return
    if (emitted.current && emitted.current.value === value && emitted.current.binding === binding &&
      emitted.current.readOnly === readOnly) return
    emitted.current = null
    const parts = textEditorParts(value, binding)
    if (JSON.stringify(readParts(element)) === JSON.stringify(parts)) return
    element.replaceChildren(...parts.map((part) =>
      part.source === 'literal'
        ? element.ownerDocument.createTextNode(part.value)
        : createChip(part),
    ))
    range.current = null
  }, [value, binding, readOnly])

  function emitChange() {
    const [nextValue, nextBinding] = textEditorValue(readParts(editor.current), binding)
    emitted.current = { value: nextValue, binding: nextBinding, readOnly }
    onChange(nextValue, nextBinding)
  }

  function rememberCaret() {
    const selection = editor.current.ownerDocument.getSelection()
    if (!selection?.rangeCount) return
    const selectedRange = selection.getRangeAt(0)
    if (editor.current.contains(selectedRange.commonAncestorContainer))
      range.current = selectedRange.cloneRange()
  }

  function insertFromData(part) {
    if (!editor.current) return
    if (suggestionRange.current) range.current = suggestionRange.current
    else rememberCaret()
    closeSuggestions()
    insertAtCaret(createChip(part))
    emitChange()
  }
  latestInsert.current = insertFromData

  function insertAtCaret(node) {
    const element = editor.current
    const selection = element.ownerDocument.getSelection()
    const insertion = range.current || element.ownerDocument.createRange()
    if (!range.current || !element.contains(insertion.commonAncestorContainer)) {
      insertion.selectNodeContents(element)
      insertion.collapse(false)
    }
    insertion.deleteContents()
    insertion.insertNode(node)
    insertion.setStartAfter(node)
    insertion.collapse(true)
    restoringFocus.current = true
    element.focus()
    restoringFocus.current = false
    selection.removeAllRanges()
    selection.addRange(insertion)
    range.current = insertion.cloneRange()
  }

  function insertText(text) {
    rememberCaret()
    const node = editor.current.ownerDocument.createTextNode(text)
    insertAtCaret(node)
    processReferences(node)
  }

  function processReferences(pastedNode) {
    const selection = editor.current.ownerDocument.getSelection()
    const cursor = selection?.focusNode
    const text = pastedNode || cursor
    if (text?.nodeType === 3 && editor.current.contains(text)) {
      let offset = cursor === text ? selection.focusOffset : text.length
      let caretNode = text
      const matches = [...text.data.matchAll(/(?<!\\)\$\{([^{}\r\n]+)\}/gu)]
      for (const match of matches.reverse()) {
        const reference = resolveTextReference(match[1], outputs)
        if (!reference) continue
        const start = match.index
        const end = start + match[0].length
        const tail = text.splitText(end)
        const token = text.splitText(start)
        const chip = createChip(reference)
        token.replaceWith(chip)
        if (caretNode === text && offset >= start) {
          caretNode = tail
          offset = Math.max(0, offset - end)
        }
      }
      if (matches.length) selection?.collapse(caretNode, offset)
    }
    updateSuggestions(!pastedNode)
    emitChange()
  }

  function updateSuggestions(allowPlain = false) {
    const element = editor.current
    const selection = element.ownerDocument.getSelection()
    const text = selection?.focusNode
    const offset = selection?.focusOffset
    const inText = selection?.isCollapsed && text?.nodeType === 3 && editor.current.contains(text)
    const before = inText ? text.data.slice(0, offset) : ''
    const explicit = before.match(/(?<!\\)\$\{([^{}\r\n]*)$/u)
    const plain = !explicit && allowPlain && inText &&
      !/^[\p{L}\p{N}_-]/u.test(text.data.slice(offset)) &&
      before.match(/[\p{L}\p{N}_-]+$/u)
    const match = explicit || plain
    if (!match || explicit?.[1].includes('#/')) {
      closeSuggestions()
      return
    }
    if (onSearch?.({ text: explicit ? match[1] : match[0], plain: Boolean(plain) }) === false) {
      closeSuggestions()
      return
    }
    const pending = editor.current.ownerDocument.createRange()
    pending.setStart(text, match.index)
    pending.setEnd(text, offset)
    suggestionRange.current = pending
  }

  function closeSuggestions() {
    suggestionRange.current = null
    onSearch?.(null)
  }

  function activate(showPicker) {
    onActivate?.((part) => latestInsert.current(part), editor.current, showPicker)
  }

  return (
    <div
      ref={editor}
      className={`form-control workflow-text-surface${multiline ? '' : ' is-compact'}`}
      role="textbox"
      aria-label={label}
      aria-multiline={multiline}
      aria-readonly={readOnly}
      contentEditable={!readOnly}
      onFocus={(event) => {
        if (!readOnly && event.target === editor.current) {
          activate(!restoringFocus.current)
          if (!restoringFocus.current) updateSuggestions()
        }
      }}
      onBlur={(event) => {
        if (event.target.matches('.workflow-variable-inline-input')) {
          event.stopPropagation()
          return
        }
        rememberCaret()
      }}
      onPointerDown={(event) => {
        if (!readOnly && event.target.closest('button[data-variable]'))
          event.preventDefault()
      }}
      onClick={(event) => {
        if (event.target.matches('input')) return
        const chip = event.target.closest('button[data-variable]')
        if (chip && !readOnly) {
          event.stopPropagation()
          editChip(chip)
        } else if (!readOnly) {
          activate(true)
          updateSuggestions()
        }
      }}
      onInput={(event) => {
        if (event.target === editor.current && !composing.current && !readOnly)
          processReferences()
      }}
      onCompositionStart={(event) => {
        if (event.target === editor.current) composing.current = true
      }}
      onCompositionEnd={(event) => {
        if (event.target !== editor.current) return
        composing.current = false
        if (!readOnly) processReferences()
      }}
      onKeyDown={(event) => {
        if (composing.current || event.target.matches('input')) return
        if (event.key === 'ArrowDown' && onBrowse?.()) {
          event.preventDefault()
          return
        }
        if (suggestionRange.current && event.key === 'Escape') {
          closeSuggestions()
          event.preventDefault()
          return
        }
        if (!readOnly && event.target === editor.current && event.key === 'Enter' && !composing.current) {
          event.preventDefault()
          if (multiline) insertText('\n')
        }
      }}
      onPaste={(event) => {
        if (event.target !== editor.current) return
        event.preventDefault()
        if (!readOnly) {
          const text = event.clipboardData.getData('text/plain')
          insertText(multiline ? text : text.replace(/[\r\n]+/g, ' '))
        }
      }}
      onDrop={(event) => event.preventDefault()}
    />
  )
}
