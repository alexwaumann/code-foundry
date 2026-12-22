import { createElement as h, useEffect, useMemo } from 'react'
import { Pin, PinOff } from '@cf/icons'
import { Button } from '@cf/ui'
import { Sortable, VirtualList, useDraft, usePreference, useResource, view } from '@cf/view'
import { lastActive, mount, Status, status, time } from './app.js'

/**
 * @param {readonly import('./app.js').Thread[]} threads
 * @param {string[]} pins
 */
function groupThreads(threads, pins) {
  const byId = new Map(threads.map(t => [t.id, t]))
  const pinned = pins.filter(id => byId.has(id))
  const saved = new Set(pinned)
  const recent = Array.from(byId.values()).filter(t => !saved.has(t.id))
    .map(thread => ({ thread, at: time(thread) })).sort((a, b) => b.at - a.at)
  /** @type {string[]} */
  const all = []
  /** @type {string[]} */
  const working = []
  /** @type {string[]} */
  const attention = []
  for (const { thread } of recent) {
    all.push(thread.id)
    const state = status(thread)
    if (state === 'Working') working.push(thread.id)
    if (state === 'Waiting' || state === 'Error') attention.push(thread.id)
  }
  const groups = new Map([['All', all], ['Working', working], ['Needs attention', attention]])
  return { byId, pinned, saved, groups, all }
}

// Only what a row shows. What else moves in a thread, such as its cost, sends this page nothing.
const shown = /** @type {const} */ (['items.id', 'items.name', 'items.status', 'items.lastActivityAt', 'items.createdAt'])
const emptyPins = /** @type {string[]} */ ([])

function Overview() {
  // Those that are not archived, the last active first.
  const { data: list, error } = useResource('thread.list', { limit: 1000 }, { select: shown })
  const threads = list?.items
  const [filter, setFilter] = useDraft('filter', 'All')
  const [pins, setPins] = usePreference('pins', emptyPins)
  const data = useMemo(() => threads && groupThreads(threads, pins), [threads, pins])
  // Let the shell own tab actions and keyboard handling. These complement
  // the on-page controls so the same filter works in compact panes.
  useEffect(() => view.setTabMenu?.([
    { id: 'waiting', label: 'Show threads needing attention', onSelect: () => setFilter('Needs attention') },
    { id: 'all', label: 'Show all threads', disabled: filter === 'All', onSelect: () => setFilter('All') },
  ]), [filter, setFilter])
  if (!data) return h('p', { role: 'status' }, error ?? 'Loading threads…')

  const { byId, pinned, saved: pinSet, groups, all } = data
  /** @param {string} id */
  const title = id => byId.get(id)?.name || 'Untitled thread'

  /** @param {string} id */
  function row(id) {
    const thread = byId.get(id)
    if (!thread) return null
    const saved = pinSet.has(id)
    return h('div', { className: 'row' },
      h('div', { className: 'info' },
        h('strong', { className: 'text-label' }, title(id)),
        h('div', { className: 'text-caption text-cf-text-muted' }, lastActive(thread))),
      h(Status, { thread }),
      h(Button, {
        variant: 'ghost', size: 'icon-xs', 'aria-label': (saved ? 'Unpin ' : 'Pin ') + title(id),
        onClick: () => setPins(saved ? pinned.filter(key => key !== id) : [...pinned, id]),
      }, h(saved ? PinOff : Pin)))
  }

  const visible = groups.get(filter) ?? all
  return h('div', null,
    h('h1', { className: 'text-title' },
      h('img', { src: './activity.svg', alt: '', width: 19, height: 19 }), 'Thread activity'),
    pinned.length > 0 && h('section', null,
      h('h2', { className: 'text-subheading' }, 'Pinned'),
      h(Sortable, { label: 'Pinned threads', items: pinned, onReorder: setPins, getLabel: title, renderItem: row })),
    h('section', null,
      h('h2', { className: 'text-subheading' }, 'Recent'),
      h('div', { className: 'actions', role: 'group', 'aria-label': 'Filter recent threads' },
        Array.from(groups, ([mode, ids]) => h(Button, {
          key: mode, size: 'xs', variant: filter === mode ? 'secondary' : 'ghost',
          'aria-pressed': filter === mode, onClick: () => setFilter(mode),
        }, mode, ' ', ids.length))),
      visible.length
        ? h(VirtualList, { label: 'Recent threads', items: visible, renderItem: row, estimateSize: 62 })
        : h('p', { className: 'text-body-sm text-cf-text-muted' }, byId.size ? 'No recent threads match this filter.' : 'No active threads.')))
}

mount(Overview)
