import { createElement as h } from 'react'
import { Pin, PinOff } from '@cf/icons'
import { Button } from '@cf/ui'
import { Sortable, useDraft, usePreference, useThreads } from '@cf/view'
import { lastActive, mount, Status, status, time } from './app.js'

function Overview() {
  const threads = useThreads()
  const [filter, setFilter] = useDraft('filter', 'All')
  const [pins, setPins] = usePreference('pins', /** @type {string[]} */ ([]))
  if (!threads) return h('p', { role: 'status' }, 'Loading threads…')

  const active = threads.filter(t => !t.archivedAt)
  const byId = new Map(active.map(t => [t.id, t]))
  const pinned = pins.filter(id => byId.has(id))
  const recent = active.filter(t => !pinned.includes(t.id)).sort((a, b) => time(b) - time(a))
  /** @param {string} mode */
  const matching = mode => recent.filter(t => mode === 'All' || (mode === 'Working' ? status(t) === 'Working' : ['Waiting', 'Error'].includes(status(t))))
  /** @param {string} id */
  const title = id => byId.get(id)?.name || 'Untitled thread'

  /** @param {string} id */
  function row(id) {
    const thread = byId.get(id)
    if (!thread) return null
    const saved = pinned.includes(id)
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

  const visible = matching(filter).slice(0, 50)
  return h('div', null,
    h('h1', { className: 'text-title' },
      h('img', { src: './activity.svg', alt: '', width: 19, height: 19 }), 'Thread activity'),
    pinned.length > 0 && h('section', null,
      h('h2', { className: 'text-subheading' }, 'Pinned'),
      h(Sortable, { label: 'Pinned threads', items: pinned, onReorder: setPins, getLabel: title, renderItem: row })),
    h('section', null,
      h('h2', { className: 'text-subheading' }, 'Recent'),
      h('div', { className: 'actions', role: 'group', 'aria-label': 'Filter recent threads' },
        ['All', 'Working', 'Needs attention'].map(mode => h(Button, {
          key: mode, size: 'xs', variant: filter === mode ? 'secondary' : 'ghost',
          'aria-pressed': filter === mode, onClick: () => setFilter(mode),
        }, mode, ' ', matching(mode).length))),
      visible.length
        ? h('ul', { 'aria-label': 'Recent threads' }, visible.map(t => h('li', { key: t.id }, row(t.id))))
        : h('p', { className: 'text-body-sm text-cf-text-muted' }, active.length ? 'No recent threads match this filter.' : 'No active threads.')))
}

mount(Overview)
