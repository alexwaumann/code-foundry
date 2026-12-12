// Stable values keep saved progress valid when rows move or labels change.
const boxes = Array.from(document.querySelectorAll('input'))
const progress = document.querySelector('progress')
const summary = document.querySelector('[role=status]')
const reset = document.querySelector('button')
const form = document.querySelector('form')
if (!progress || !summary || !reset || !form) throw Error('Missing review controls')

const render = (save = false) => {
  const completed = boxes.filter(box => box.checked).map(box => box.value)
  progress.max = boxes.length
  progress.value = completed.length
  summary.textContent = `${completed.length} of ${boxes.length} complete`
  reset.disabled = !completed.length
  if (save) cfView.remember({ completed })
}

cfView.subscribe(({ state }) => {
  const saved = state && typeof state === 'object' && 'completed' in state && Array.isArray(state.completed)
    ? state.completed : []
  for (const box of boxes) box.checked = saved.includes(box.value)
  for (const group of form.querySelectorAll('fieldset')) group.disabled = false
  render()
})

form.addEventListener('change', () => render(true))
reset.addEventListener('click', () => {
  form.reset()
  render(true)
  boxes[0]?.focus()
})
