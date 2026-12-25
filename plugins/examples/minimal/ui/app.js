// Only the backend owns the count. Its revision also decides which
// operations are available. The same keys work from plugin act.
const buttons = document.querySelectorAll('button[value]')
const form = document.querySelector('form')
const value = form.querySelector('input')
const submit = form.querySelector('button')
const status = form.querySelector('[role=status]')
const message = document.querySelector('[role=alert]')
let actions = []
let busy = false

function updateButtons() {
  submit.disabled = value.disabled = busy
  for (const button of buttons) button.disabled = busy || !actions.includes(button.value)
}

let watched = false
cfView.subscribe(snapshot => {
  const { thread, count, opened } = snapshot.model
  if (thread && !watched) watchThread(thread)
  document.querySelector('output').textContent = String(count)
  document.querySelector('#opened').textContent = new Date(opened).toLocaleString()
  form.hidden = !snapshot.requests?.includes('set-count')
  actions = snapshot.actions
  updateButtons()
})

// The app's own data needs no Go: a page watches it directly. The thread of a tab stays the same.
function watchThread(thread) {
  watched = true
  cfView.watch('thread.list', { thread: [thread] }, result => {
    document.querySelector('#thread').textContent = result.ok ? result.data.items[0]?.name ?? '' : result.error
  }, { select: ['items.name'] })
}

for (const button of buttons) {
  button.addEventListener('click', async () => {
    busy = true
    updateButtons()
    status.textContent = ''
    const result = await cfView.act(button.value)
    message.textContent = result.ok ? '' : result.error
    busy = false
    updateButtons()
  })
}

form.addEventListener('submit', async event => {
  event.preventDefault()
  if (busy) return
  busy = true
  updateButtons()
  const result = await cfView.request('set-count', { count: value.valueAsNumber })
  status.textContent = result.ok ? 'Previous count: ' + result.data.previous : ''
  message.textContent = result.ok ? '' : result.error
  busy = false
  updateButtons()
  if (result.ok) value.value = ''
  value.focus()
})
