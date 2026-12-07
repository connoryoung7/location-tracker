/**
 * Behaviour for the Route rules panel that htmx can't give on its own: showing
 * one more step select at a time, and keeping the panel in step with the
 * areas its rules go through. The panel itself is server-rendered and swapped
 * in by htmx; this only listens on the page.
 */

/** Requests after which the rules panel may name or offer areas that changed. */
const AREA_CHANGE_CLASSES = ['area-list-delete', 'popup-delete'];

/**
 * Hides "Add a step" once every step select is showing, so it never offers a
 * step that isn't there.
 */
function syncAddStepButton(fieldset) {
  const button = fieldset.querySelector('.rule-add-step');
  if (button) button.hidden = !fieldset.querySelector('.rule-step[hidden]');
}

/**
 * @param options.root The document.
 * @param options.refreshRules Reloads the rules panel, e.g. with htmx's `refresh` trigger.
 */
export function attachRouteRules({ root = document, refreshRules }) {
  const panel = root.getElementById('rules');

  // Steps past the second are rendered hidden; each click shows the next one.
  panel.addEventListener('click', (event) => {
    const button = event.target.closest('.rule-add-step');
    if (!button) return;
    const fieldset = button.closest('.rule-steps');
    const next = fieldset.querySelector('.rule-step[hidden]');
    if (!next) return;
    next.hidden = false;
    next.querySelector('select')?.focus();
    syncAddStepButton(fieldset);
  });

  root.body.addEventListener('htmx:afterSwap', (event) => {
    if (event.target !== panel) return;
    // A rejected rule comes back with its steps filled in, some of them shown.
    for (const fieldset of panel.querySelectorAll('.rule-steps')) syncAddStepButton(fieldset);
  });

  root.body.addEventListener('htmx:afterRequest', (event) => {
    const { elt, successful } = event.detail;
    if (!successful) return;
    // "Notify me" on a move answers with the rules panel, which is further down
    // the sidebar: bring it into view so the new rule is seen.
    if (elt.closest?.('.move-notify')) {
      root.getElementById('rules-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    // A deleted area breaks the rules through it and leaves the step selects.
    if (AREA_CHANGE_CLASSES.some((name) => elt.classList?.contains(name))) refreshRules();
  });
}
