const $ = selector => document.querySelector(selector)
const threads = new Map()
let linked
const filter = $('#filter')

function status(thread) {
  switch (thread.status) {
    case 'THREAD_STATUS_BUSY': return ['working', 'Working']
    case 'THREAD_STATUS_NEEDS_ATTENTION': return ['attention', 'Waiting']
    case 'THREAD_STATUS_ERROR': return ['attention', 'Error']
    default: return ['idle', 'Idle']
  }
}

function label(el, thread) {
  const [key, text] = status(thread)
  el.dataset.state = key
  el.textContent = text
}

function render() {
  const current = threads.get(linked)
  if (current) {
    $('#name').textContent = current.name || 'Untitled thread'
    $('#info').textContent = [current.branch, current.model, current.statusReason].filter(Boolean).join(' · ')
    label($('#status'), current)
  } else {
    $('#name').textContent = 'Thread unavailable'
    $('#info').textContent = ''
    $('#status').textContent = ''
  }
  const time = t => t.lastActivityAt || t.createdAt
  const rows = [...threads.values()]
    .filter(t => !t.archivedAt && (filter.value === 'all' || status(t)[0] === filter.value))
    .sort((a, b) => Date.parse(time(b)) - Date.parse(time(a)))
  $('#count').textContent = rows.length
  $('#empty').textContent = rows.length ? '' : 'No threads match this filter.'
  $('ul').replaceChildren(...rows.slice(0, 50).map(thread => {
    const li = document.createElement('li')
    const name = document.createElement('strong')
    const detail = document.createElement('small')
    const state = document.createElement('span')
    li.toggleAttribute('data-linked', thread.id === linked)
    name.textContent = thread.name || 'Untitled thread'
    detail.textContent = new Date(time(thread)).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
    label(state, thread)
    li.append(name, detail, state)
    return li
  }))
}

filter.onchange = () => {
  cfView.remember(filter.value)
  render()
}

cfView.subscribe(({ model, state, actions }) => {
  linked = model.threadId
  filter.value = state || 'all'
  for (const button of document.querySelectorAll('button')) {
    const kind = button.dataset.open
    button.disabled = !actions.includes('open-' + kind)
    button.onclick = async () => {
      button.disabled = true
      const ok = await cfView.open(kind)
      $('#result').textContent = ok ? '' : 'Could not open the linked tab.'
      button.disabled = false
    }
  }
})

let redraw
cfView.on('threads', ({ event: { threadList } }) => {
  if (threadList.snapshot) {
    threads.clear()
    for (const t of threadList.snapshot.threads || []) threads.set(t.id, t)
  }
  if (threadList.updated) threads.set(threadList.updated.id, threadList.updated)
  if (threadList.removedId) threads.delete(threadList.removedId)
  redraw ??= requestAnimationFrame(() => {
    redraw = undefined
    render()
  })
})
