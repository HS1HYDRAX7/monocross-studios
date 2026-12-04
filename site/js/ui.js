/* Monocross shared UI manager.
   Every surface mounts the same behaviour layer here. Pages call MCUI for
   buttons, busy states, dialogs, toasts, switches, checkboxes, progress and
   full-page loading. Only the CSS tokens differ between the public site and
   the admin.

   The Material modules are registered once, side-effect style, and the helper
   functions below never depend on a particular page's markup. */
import 'material/buttons/button.js'
import 'material/checkbox/checkbox.js'
import 'material/dialog/dialog.js'
import 'material/indicators/loading.js'
import 'material/indicators/progress.js'
import 'material/switch/switch.js'

const root = document.documentElement
const surface = root.dataset.surface || 'site'
const reduceMotion = typeof matchMedia === 'function'
  ? matchMedia('(prefers-reduced-motion: reduce)').matches
  : false

const busyState = new WeakMap()
let toastHost = null

function node(tag, className, text) {
  const el = document.createElement(tag)
  if (className) el.className = className
  if (text !== undefined) el.textContent = text
  return el
}

/* --------------------------------------------------------------------------
   Progress and loading
   -------------------------------------------------------------------------- */
function createProgress(options = {}) {
  const el = document.createElement('md-progress')
  el.type = options.type || 'linear'
  if (options.shape) el.setAttribute('shape', options.shape)
  if (options.max != null) el.max = options.max
  if (options.value != null) el.value = options.value
  el.indeterminate = Boolean(options.indeterminate)
  el.setAttribute('aria-label', options.label || 'Loading')
  if (options.className) el.className = options.className
  return el
}

function setProgress(el, value, options = {}) {
  if (!el) return
  if (options.max != null && 'max' in el) el.max = options.max
  if ('indeterminate' in el) el.indeterminate = Boolean(options.indeterminate)
  if ('value' in el) el.value = value
}

function createLoading(options = {}) {
  const el = document.createElement('md-loading')
  if (options.size) el.size = options.size
  if (options.contained) el.contained = true
  if (options.color) el.setAttribute('color', options.color)
  if (options.className) el.className = options.className
  if (options.paused || reduceMotion) el.paused = true
  el.setAttribute('aria-label', options.label || 'Loading')
  return el
}

/* --------------------------------------------------------------------------
   Buttons: one busy contract with a wavy progress indicator
   -------------------------------------------------------------------------- */
function setBusy(button, busy) {
  if (!button) return
  const isBusy = button.classList.contains('mc-busy')
  if (busy && !isBusy) {
    busyState.set(button, { disabled: Boolean(button.disabled) })
    button.classList.add('mc-busy')
    button.setAttribute('aria-busy', 'true')
    if ('disabled' in button) button.disabled = true
    const bar = createProgress({ type: 'linear', shape: 'wavy', indeterminate: true, label: 'Working' })
    bar.classList.add('mc-btn-progress')
    bar.setAttribute('aria-hidden', 'true')
    button.append(bar)
    return
  }
  if (!busy && isBusy) {
    const previous = busyState.get(button)
    button.classList.remove('mc-busy')
    button.removeAttribute('aria-busy')
    button.querySelector(':scope > .mc-btn-progress')?.remove()
    if ('disabled' in button) button.disabled = Boolean(previous && previous.disabled)
    busyState.delete(button)
  }
}

function createButton(options = {}) {
  const el = document.createElement('md-button')
  el.color = options.color || 'filled'
  el.textContent = options.label || ''
  if (options.type) el.type = options.type
  if (options.disabled) el.disabled = true
  if (options.className) el.className = options.className
  if (options.ariaLabel) el.setAttribute('aria-label', options.ariaLabel)
  if (options.onClick) el.addEventListener('click', options.onClick)
  return el
}

/* --------------------------------------------------------------------------
   Switches and checkboxes
   -------------------------------------------------------------------------- */
function createSwitch(options = {}) {
  const el = document.createElement('md-switch')
  el.selected = Boolean(options.checked)
  if (options.disabled) el.disabled = true
  if (options.name) el.name = options.name
  if (options.value) el.value = options.value
  if (options.label) el.setAttribute('aria-label', options.label)
  if (options.className) el.className = options.className
  if (options.onChange) {
    el.addEventListener('change', () => options.onChange(el.selected, el))
  }
  return el
}

function createCheckbox(options = {}) {
  const el = document.createElement('md-checkbox')
  el.checked = Boolean(options.checked)
  if (options.disabled) el.disabled = true
  if (options.name) el.name = options.name
  if (options.value) el.value = options.value
  if (options.label) el.setAttribute('aria-label', options.label)
  if (options.className) el.className = options.className
  if (options.onChange) {
    el.addEventListener('change', () => options.onChange(el.checked, el))
  }
  return el
}

/* Firefox cancels the synthetic host click Material dispatches for an outside
   label, so clicking text next to a switch/checkbox would do nothing. Toggle
   the inner native input instead: it keeps the same events and visual state. */
function toggleControl(el) {
  if (!el) return false
  const input = el.shadowRoot && el.shadowRoot.querySelector('input')
  if (input) {
    input.click()
    return true
  }
  if (el.localName === 'md-switch') {
    el.selected = !el.selected
  } else if (el.localName === 'md-checkbox') {
    el.checked = !el.checked
  } else if ('checked' in el) {
    el.checked = !el.checked
  } else {
    return false
  }
  el.dispatchEvent(new Event('input', { bubbles: true, composed: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
  return true
}

/* --------------------------------------------------------------------------
   Dialogs
   -------------------------------------------------------------------------- */
function openDialog(el) {
  if (!el) return
  if (el.localName === 'md-dialog') {
    el.open = true
    return
  }
  if (typeof el.showModal === 'function' && !el.open) {
    try { el.showModal() } catch (err) { el.setAttribute('open', '') }
  }
}

function closeDialog(el, value) {
  if (!el) return
  if (el.localName === 'md-dialog') {
    el.close(value)
    return
  }
  if (el.open) el.close(value)
}

function iconFor(kind) {
  const ns = 'http://www.w3.org/2000/svg'
  const paths = {
    warning: 'M12 2 1 21h22L12 2Zm1 15h-2v-2h2v2Zm0-4h-2V7h2v6Z',
    info: 'M11 7h2v2h-2V7Zm0 4h2v6h-2v-6Zm1-9a10 10 0 1 0 0 20 10 10 0 0 0 0-20Z',
  }
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'currentColor')
  svg.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS(ns, 'path')
  path.setAttribute('d', paths[kind] || paths.info)
  svg.append(path)
  return svg
}

function confirm(options = {}) {
  const title = options.title || 'Are you sure?'
  const text = options.text || ''
  const label = options.label || 'Confirm'
  const cancelLabel = options.cancelLabel || 'Cancel'
  const danger = options.danger !== false

  if (!customElements.get('md-dialog')) {
    return Promise.resolve(window.confirm(title + (text ? '\n\n' + text : '')))
  }

  return new Promise(resolve => {
    let settled = false
    let opened = false
    let pending = null
    let result = false
    const dialog = document.createElement('md-dialog')
    dialog.className = 'mc-dialog' + (danger ? ' is-danger' : '')
    dialog.setAttribute('type', 'alert')

    const icon = node('span', 'mc-dialog-icon')
    icon.setAttribute('slot', 'icon')
    icon.append(iconFor(danger ? 'warning' : 'info'))

    const headline = node('div', '', title)
    headline.setAttribute('slot', 'headline')

    const content = node('div')
    content.setAttribute('slot', 'content')
    content.append(node('p', 'mc-dialog-body', text))

    const cancel = createButton({ label: cancelLabel, color: 'text', type: 'button' })
    cancel.setAttribute('slot', 'actions')
    cancel.setAttribute('autofocus', '')
    cancel.addEventListener('click', () => finish('cancel'))

    const confirmButton = createButton({ label, color: 'filled', type: 'button' })
    confirmButton.setAttribute('slot', 'actions')
    confirmButton.addEventListener('click', () => finish('confirm'))

    function finish(value) {
      if (settled) return
      // A click can land before the opening animation has finished. Wait for
      // the native dialog, otherwise Material's close() returns without firing
      // "closed" and this promise would never settle.
      if (!opened) {
        pending = value
        return
      }
      settled = true
      result = value === 'confirm'
      dialog.close(value)
    }

    dialog.addEventListener('opened', () => {
      opened = true
      if (pending) finish(pending)
    })
    dialog.addEventListener('closed', () => {
      if (!settled) {
        settled = true
        result = dialog.returnValue === 'confirm'
      }
      resolve(result)
      dialog.remove()
    })

    dialog.append(icon, headline, content, cancel, confirmButton)
    document.body.append(dialog)
    dialog.open = true
  })
}

function alertDialog(options = {}) {
  const title = options.title || 'Notice'
  const text = options.text || ''
  const label = options.label || 'OK'
  if (!customElements.get('md-dialog')) {
    window.alert(title + (text ? '\n\n' + text : ''))
    return Promise.resolve()
  }
  return new Promise(resolve => {
    let settled = false
    let opened = false
    let pending = false
    const dialog = document.createElement('md-dialog')
    dialog.className = 'mc-dialog'
    dialog.setAttribute('type', 'alert')
    const headline = node('div', '', title)
    headline.setAttribute('slot', 'headline')
    const content = node('div')
    content.setAttribute('slot', 'content')
    content.append(node('p', 'mc-dialog-body', text))
    const ok = createButton({ label, color: 'filled', type: 'button' })
    ok.setAttribute('slot', 'actions')
    ok.setAttribute('autofocus', '')
    const finish = () => {
      if (settled) return
      if (!opened) {
        pending = true
        return
      }
      settled = true
      dialog.close('ok')
    }
    ok.addEventListener('click', finish)
    dialog.addEventListener('opened', () => {
      opened = true
      if (pending) finish()
    })
    dialog.addEventListener('closed', () => {
      resolve()
      dialog.remove()
    })
    dialog.append(headline, content, ok)
    document.body.append(dialog)
    dialog.open = true
  })
}

/* --------------------------------------------------------------------------
   Toasts
   -------------------------------------------------------------------------- */
function ensureToastHost() {
  if (toastHost && toastHost.isConnected) return toastHost
  toastHost = node('div', 'mc-toasts')
  toastHost.setAttribute('role', 'status')
  toastHost.setAttribute('aria-live', 'polite')
  toastHost.setAttribute('aria-atomic', 'false')
  document.body.append(toastHost)
  return toastHost
}

function toast(message, type = 'ok', options = {}) {
  const host = ensureToastHost()
  const kind = type === 'err' || type === 'error' ? 'error' : type === 'info' ? 'info' : 'ok'
  const el = node('div', 'mc-toast' + (kind === 'error' ? ' is-error' : kind === 'info' ? ' is-info' : ''))
  el.setAttribute('role', kind === 'error' ? 'alert' : 'status')
  el.append(node('span', 'mc-toast-text', String(message ?? '')))
  host.append(el)
  while (host.children.length > 4) host.firstElementChild.remove()

  let timer = 0
  const dismiss = () => {
    clearTimeout(timer)
    if (!el.isConnected) return
    el.classList.add('is-leaving')
    setTimeout(() => el.remove(), reduceMotion ? 0 : 220)
  }
  timer = setTimeout(dismiss, options.duration || 4200)
  el.addEventListener('pointerenter', () => clearTimeout(timer))
  el.addEventListener('pointerleave', () => { timer = setTimeout(dismiss, 1800) })
  el.addEventListener('click', dismiss)
  return el
}

/* --------------------------------------------------------------------------
   Boot
   -------------------------------------------------------------------------- */
function applyMotionPreference() {
  if (!reduceMotion) return
  document.querySelectorAll('md-loading').forEach(el => {
    try { el.paused = true } catch (err) { /* still mounting */ }
  })
}

function boot() {
  root.classList.add('mc-ui-ready')
  root.dataset.mcSurface = surface

  // Keep the old label-row behaviour: clicking the text next to a Material
  // switch toggles it, exactly like the native checkbox it replaced.
  document.querySelectorAll('.switch').forEach(row => {
    if (row.dataset.mcSwitchRow) return
    const control = row.querySelector('md-switch')
    if (!control) return
    row.dataset.mcSwitchRow = '1'
    row.addEventListener('click', event => {
      if (event.target instanceof Element && event.target.closest('md-switch')) return
      if (control.disabled) return
      toggleControl(control)
    })
  })

  applyMotionPreference()
  if (reduceMotion && typeof MutationObserver === 'function') {
    const observer = new MutationObserver(records => {
      records.forEach(record => {
        record.addedNodes.forEach(entry => {
          if (!(entry instanceof Element)) return
          if (entry.localName === 'md-loading') entry.paused = true
          entry.querySelectorAll?.('md-loading').forEach(el => { el.paused = true })
        })
      })
    })
    observer.observe(document.body, { childList: true, subtree: true })
  }
  window.dispatchEvent(new CustomEvent('mc:ui-ready', { detail: { surface } }))
}

const ready = Promise.resolve().then(boot)

const MCUI = {
  surface,
  reducedMotion: reduceMotion,
  ready,
  onReady(callback) { ready.then(callback) },
  button: { create: createButton, busy: setBusy },
  busy: setBusy,
  progress: { create: createProgress, set: setProgress },
  loading: { create: createLoading },
  toggle: toggleControl,
  switch: { create: createSwitch, toggle: toggleControl },
  checkbox: { create: createCheckbox, toggle: toggleControl },
  dialog: {
    open: openDialog,
    close: closeDialog,
    confirm,
    alert: alertDialog,
  },
  confirm,
  alert: alertDialog,
  toast,
}

window.MCUI = MCUI
