// Stops the studio from leaving a page that has unsaved changes. A page with a form registers a check; any move to
// another address (the menu, the Back button, the browser's back) asks it first. Closing or reloading the tab gets
// the browser's own warning.
let check = null

export function setLeaveGuard(fn) {
  check = fn
  return () => { if (check === fn) check = null }
}

/** True if it's fine to leave: nothing is registered, or the person confirmed. */
export const mayLeave = () => !check || check()
