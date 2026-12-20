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

cfView.subscribe(snapshot => {
  const { count, opened } = snapshot.model
  document.querySelector('output').textContent = String(count)
  document.querySelector('#opened').textContent = new Date(opened).toLocaleString()
  form.hidden = !snapshot.requests?.includes('set-count')
  actions = snapshot.actions
  updateButtons()
})

// The app's own data needs no Go: a page watches it directly, with the thread of its tab as the
// default.
cfView.watch('thread.get', {}, result => {
  document.querySelector('#thread').textContent = result.ok ? result.data.name : result.error
}, { select: ['name'] })

for (const button of buttons) {
  button.addEventListener('click', async () => {
    busy = true
    updateButtons()
    status.textContent = ''
    message.textContent = await cfView.act(button.value) ? '' : 'The action did not complete. Try again.'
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
