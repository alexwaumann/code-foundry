import { createElement as h, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Button } from '@cf/ui'
import { Diff, copyText, useComparison, useSharedPreference, useView, view } from '@cf/view'

/** @typedef {import('@cf/view').DiffSelection} DiffSelection */

function Changes() {
  const { projectId, worktreePath } = useView()?.model ?? {}
  // Without a base and a head: all that the branch changed, committed or not.
  const changes = useComparison(projectId && worktreePath ? { project: projectId, worktree: worktreePath } : null)
  const [split, setSplit] = useSharedPreference('split', false)
  const [wrap, setWrap] = useSharedPreference('wrap', false)
  const [selected, setSelected] = useState(/** @type {DiffSelection | null} */ (null))
  const [note, setNote] = useState('')

  const { data, error, loading, reload } = changes
  // An error is told with and without older changes. It never means that there are none.
  const problem = error && h('p', { key: 'problem', role: 'alert' }, `Could not compare: ${error} `, h(Button, { size: 'sm', variant: 'ghost', onClick: reload }, 'Try again'))
  if (!data) return problem || h('p', { role: 'status' }, loading ? 'Comparing…' : 'This thread has no checkout.')

  const { items: files, totals, refusedFiles } = data
  const toggle = (/** @type {string} */ label, /** @type {boolean} */ on, /** @type {(on: boolean) => void} */ set) =>
    h(Button, { size: 'sm', variant: 'ghost', 'aria-pressed': on, onClick: () => set(!on) }, label)
  const open = async (/** @type {string} */ path) => {
    const opened = await view.invoke('file.open', { path, base: worktreePath })
    setNote(opened.ok ? '' : opened.error)
  }
  return [
    h('header', { key: 'bar' },
      h('span', { className: 'count text-body-sm' }, `${totals.files} ${totals.files === 1 ? 'file' : 'files'}, +${totals.added} −${totals.deleted}`),
      h('span', { className: 'text-caption', role: 'status' }, note),
      selected && h(Button, { size: 'sm', variant: 'ghost', onClick: async () => setNote(await copyText(selected.text) ? 'Copied' : 'Could not copy') }, 'Copy lines'),
      toggle('Side by side', split, setSplit),
      toggle('Wrap', wrap, setWrap)),
    problem,
    refusedFiles > 0 && h('p', { key: 'private' }, `${refusedFiles} private files are not shown.`),
    files.length === 0
      ? !problem && h('p', { key: 'none', role: 'status' }, 'No changes.')
      : h(Diff, {
        key: 'diff', className: 'diff', name: 'Changes', files, split, wrap,
        onSelect: lines => { setSelected(lines); setNote('') },
        actions: file => file.status !== 'deleted' && h(Button, { size: 'sm', variant: 'ghost', onClick: () => open(file.path) }, 'Open'),
      }),
  ]
}

const root = document.getElementById('app')
if (!root) throw Error('Missing #app')
createRoot(root).render(h(Changes))
