import { createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { Badge } from '@cf/ui'

/** What every view of a thread here reads of it. @typedef {Pick<import('@cf/view').ThreadSummary, 'id' | 'name' | 'status' | 'lastActivityAt' | 'createdAt'>} Thread */

/** @param {import('react').ComponentType} Page */
export function mount(Page) {
  const root = document.getElementById('app')
  if (root) createRoot(root).render(h(Page))
}

/** @param {Thread} thread */
export function status(thread) {
  switch (thread.status) {
    case 'busy': return 'Working'
    case 'attention': return 'Waiting'
    case 'error': return 'Error'
    default: return 'Idle'
  }
}

/** @param {{thread: Thread}} props */
export function Status({ thread }) {
  const text = status(thread)
  const variant = text === 'Error' ? 'error' : text === 'Waiting' ? 'warning' : text === 'Working' ? 'success' : 'secondary'
  return h(Badge, { variant }, text)
}

/** @param {Thread} thread */
export function time(thread) {
  return Date.parse(thread.lastActivityAt || thread.createdAt || '') || 0
}

/** @param {Thread} thread */
export function lastActive(thread) {
  return time(thread) ? new Date(time(thread)).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'No activity yet'
}
