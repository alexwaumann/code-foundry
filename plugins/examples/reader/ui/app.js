import { createElement as h, useCallback, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Button, SegmentedTabs } from '@cf/ui'
import { Code, Markdown, copyText, useDraft, usePreference } from '@cf/view'
import { files } from './files.js'

/** @typedef {import('@cf/view').LineRange} LineRange */

const tabs = [
  { id: 'README.md', label: 'README.md' },
  { id: 'src/queue.ts', label: 'queue.ts' },
  { id: 'log/events.ts', label: 'events.ts (30,000 lines)' },
]

/** Where a link in the README goes: a file here, at a line if it names one.
 * @param {string} href */
function target(href) {
  const url = new URL(href, 'repo:///')
  const path = url.pathname.slice(1)
  const [, start, end] = /^#L(\d+)(?:-L(\d+))?$/.exec(url.hash) ?? []
  return { path: url.protocol === 'repo:' && path in files ? path : null, marked: start ? { start: Number(start), end: Number(end ?? start) } : null }
}

/** @param {string} src */
const resolveImage = src => src === 'docs/logo.svg' ? new URL('./logo.svg', import.meta.url).href : null

function Reader() {
  const [file, setFile] = useDraft('file', 'README.md')
  const [goto, setGoto] = useDraft('goto', /** @type {{marked: LineRange | null, count: number}} */ ({ marked: null, count: 0 }))
  const [wrap, setWrap] = usePreference('wrap', false)
  const [edits, setEdits] = useState(0)
  const [selected, setSelected] = useState(/** @type {LineRange | null} */ (null))
  const [note, setNote] = useState('')

  /** @param {string} path @param {LineRange | null} [marked] */
  const open = (path, marked = null) => {
    setFile(path)
    setNote('')
    // Counted, so that the same line twice in a row scrolls twice.
    setGoto(last => ({ marked, count: last.count + 1 }))
  }
  /** @param {string} href */
  const resolveLink = href => {
    const { path, marked } = target(href)
    if (path) return () => open(path, marked)
    return href.startsWith('https:') ? undefined : null
  }
  const select = useCallback((/** @type {LineRange | null} */ lines) => { setSelected(lines); setNote('') }, [])

  const text = (file === 'README.md' ? '' : '// Edited.\n'.repeat(edits)) + files[file]
  const copy = async () => {
    const lines = text.split('\n')
    const part = selected ? lines.slice(selected.start - 1, selected.end).join('\n') : text
    setNote(await copyText(part) ? 'Copied' : 'Could not copy')
  }

  return [
    h('header', { key: 'bar' },
      h(SegmentedTabs, { label: 'Files', items: tabs, value: file, onChange: (/** @type {string} */ id) => open(id) }),
      file !== 'README.md' && [
        h(Button, { key: 'wrap', size: 'sm', variant: 'ghost', 'aria-pressed': wrap, onClick: () => setWrap(on => !on) }, wrap ? 'Do not wrap' : 'Wrap'),
        h(Button, { key: 'edit', size: 'sm', variant: 'ghost', onClick: () => setEdits(n => n + 1) }, 'Edit'),
      ],
      h(Button, { size: 'sm', variant: 'ghost', onClick: copy }, selected ? 'Copy lines' : 'Copy file'),
      h('span', { className: 'status text-body-sm', role: 'status' },
        note || (selected ? selected.start === selected.end ? `Line ${selected.start}` : `Lines ${selected.start}–${selected.end}` : '')),
    ),
    file === 'README.md'
      ? h('article', { key: 'page', className: 'file page' },
        h('div', { className: 'cf-markdown' }, h(Markdown, { text, resolveLink, resolveImage, onLink: (/** @type {string} */ url) => setNote(url) })))
      : h(Code, { key: 'code', className: 'file', name: file, text, wrap, marked: goto.marked, reveal: goto.count, onSelect: select }),
  ]
}

const root = document.getElementById('app')
if (!root) throw Error('Missing #app')
createRoot(root).render(h(Reader))
