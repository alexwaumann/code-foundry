import { createElement as h, useState } from 'react'
import { Bot, Clock3, GitBranch, MessageSquare, Terminal } from '@cf/icons'
import { Button } from '@cf/ui'
import { useResource, useView, view } from '@cf/view'
import { lastActive, mount, Status } from './app.js'

const shown = /** @type {const} */ (['id', 'name', 'status', 'statusReason', 'lastActivityAt', 'createdAt', 'branch', 'model'])

function Thread() {
  const page = useView()
  const id = page?.model.threadId
  const { data: thread, loading, code } = useResource('thread.get', id ? { id } : null, { select: shown })
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  if (loading || !page) return h('p', { role: 'status' }, 'Loading thread…')
  if (!thread || code === 'not-found') return h('p', { role: 'status' }, 'Thread unavailable')

  /** @param {Promise<import('@cf/view').PageResult<unknown>>} opening */
  const open = async opening => {
    setPending(true)
    const result = await opening
    setError(result.ok ? '' : result.error)
    setPending(false)
  }
  return h('article', null,
    h('div', { className: 'heading text-caption text-cf-text-muted' }, 'Linked thread', h(Status, { thread })),
    h('h1', { className: 'text-title' }, thread.name || 'Untitled thread'),
    thread.statusReason && h('p', null, thread.statusReason),
    h('div', { className: 'details text-body-sm' },
      thread.branch && h('div', null, h(GitBranch), thread.branch),
      thread.model && h('div', null, h(Bot), thread.model),
      h('div', null, h(Clock3), lastActive(thread))),
    h('div', { className: 'actions' },
      page.commands.includes('thread.open') && h(Button, { size: 'sm', onClick: () => open(view.invoke('thread.open', { id: thread.id })), disabled: pending }, h(MessageSquare), 'Open thread'),
      page.commands.includes('companion.open') && h(Button, { size: 'sm', variant: 'outline', onClick: () => open(view.invoke('companion.open', { task: 'review' })), disabled: pending }, h(Terminal), 'Open terminal')),
    error && h('p', { role: 'alert' }, error))
}

mount(Thread)
