const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
const controlRipples = new WeakMap()

function createRipple(event) {
  if (reducedMotion.matches || event.defaultPrevented) return
  const control = event.target.closest('button:not(.sidebar-scrim), a.btn, .guide-toc a')
  if (!control || control.matches(':disabled, [aria-disabled="true"], [aria-busy="true"]') || !control.clientWidth) return

  const width = control.clientWidth
  const height = control.clientHeight
  const rect = control.getBoundingClientRect()
  const x = event.detail ? (event.clientX - rect.left) * width / rect.width : width / 2
  const y = event.detail ? (event.clientY - rect.top) * height / rect.height : height / 2
  const radius = Math.hypot(Math.max(Math.abs(x), Math.abs(width - x)), Math.max(Math.abs(y), Math.abs(height - y)))
  controlRipples.get(control)?.remove()
  const ripple = document.createElement('span')
  ripple.className = 'control-ripple'
  ripple.setAttribute('aria-hidden', 'true')
  ripple.style.width = ripple.style.height = `${radius * 2}px`
  ripple.style.left = `${x}px`
  ripple.style.top = `${y}px`
  control.append(ripple)
  controlRipples.set(control, ripple)
  // The timer also cleans up if the control is replaced or reduced motion changes mid-animation.
  setTimeout(() => {
    ripple.remove()
    if (controlRipples.get(control) === ripple) controlRipples.delete(control)
  }, 540)
}

function animateDomainToggle(button, opening) {
  if (!button || reducedMotion.matches) return
  button.classList.add('is-toggling')
  if (opening) button.closest('tr')?.nextElementSibling?.querySelector('.domain-detail-panel')?.classList.add('is-revealing')
}
