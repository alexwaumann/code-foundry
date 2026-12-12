// Only the backend owns the count. Its revision also decides which
// operations are available. The same keys work from plugin act.
const buttons = document.querySelectorAll('button')
const message = document.querySelector('[role=alert]')
let actions = []
let busy = false

function updateButtons() {
  for (const button of buttons) button.disabled = busy || !actions.includes(button.value)
}

cfView.subscribe(snapshot => {
  const { count, opened, thread } = snapshot.model
  document.querySelector('output').textContent = String(count)
  document.querySelector('#thread').textContent = thread
  document.querySelector('#opened').textContent = new Date(opened).toLocaleString()
  actions = snapshot.actions
  updateButtons()
})

for (const button of buttons) {
  button.addEventListener('click', async () => {
    busy = true
    updateButtons()
    message.textContent = await cfView.act(button.value) ? '' : 'The action did not complete. Try again.'
    busy = false
    updateButtons()
  })
}
