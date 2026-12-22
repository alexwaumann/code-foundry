// The backend owns the state and says which actions and requests there are now; the page
// shows them. The same actions run from `code-foundry plugin act hello demo <action>`.
const buttons = document.querySelectorAll('button[value]')
const form = document.querySelector('form')
const send = form.querySelector('[type=submit]')
const status = document.querySelector('[role=status]')
const alert = document.querySelector('[role=alert]')
let snapshot
let busy = false

function update() {
  for (const b of buttons) b.disabled = busy || !snapshot?.actions.includes(b.value)
  send.disabled = busy || !snapshot?.requests?.includes('ask-assistant')
}

async function run(work) {
  busy = true
  status.textContent = alert.textContent = ''
  update()
  await work()
  busy = false
  update()
}

cfView.subscribe(next => {
  snapshot = next
  document.querySelector('output').textContent = String(next.model.clicks)
  update()
})

for (const b of buttons) {
  b.addEventListener('click', () => run(async () => {
    const result = await cfView.act(b.value)
    if (!result.ok) alert.textContent = result.error
  }))
}

form.addEventListener('submit', event => {
  event.preventDefault()
  if (busy) return
  void run(async () => {
    const result = await cfView.request('ask-assistant', { text: form.elements.text.value })
    if (result.ok) {
      form.reset()
      status.textContent = 'Sent to ' + result.data.assistant + '.'
    } else alert.textContent = result.error
  })
})
