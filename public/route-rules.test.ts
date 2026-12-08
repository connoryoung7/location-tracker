import { describe, expect, mock, test } from 'bun:test';
import { Window } from 'happy-dom';

import { attachRouteRules } from '@/../public/route-rules.js';

type Clickable = { click(): void };

/** The rules panel as the server renders it: two steps showing, two hidden. */
const PANEL = `
  <form id="rule-add">
    <fieldset class="rule-steps">
      <ol>
        <li class="rule-step"><select name="steps"></select></li>
        <li class="rule-step"><select name="steps"></select></li>
        <li class="rule-step" hidden><select name="steps" id="step-3"></select></li>
        <li class="rule-step" hidden><select name="steps" id="step-4"></select></li>
      </ol>
      <button type="button" class="rule-add-step">Add a step</button>
    </fieldset>
  </form>`;

function setup() {
  const window = new Window();
  const document = window.document;
  document.body.innerHTML = `
    <section id="rules-panel"><div id="rules">${PANEL}</div></section>
    <form class="move-notify"><button type="submit">Notify me</button></form>
    <button class="area-list-delete">Delete</button>
    <button class="something-else">Other</button>`;
  const refreshRules = mock(() => {});
  attachRouteRules({ root: document, refreshRules });

  const panel = document.getElementById('rules')!;
  const addStep = () => (panel.querySelector('.rule-add-step') as unknown as Clickable).click();
  const isHidden = (selector: string) =>
    (document.querySelector(selector) as unknown as { hidden: boolean }).hidden;
  /** What htmx fires once a request from `elt` finishes. */
  const finishRequest = (elt: unknown, successful = true) =>
    document.body.dispatchEvent(
      new window.CustomEvent('htmx:afterRequest', { detail: { elt, successful } }),
    );

  return { window, document, panel, addStep, isHidden, finishRequest, refreshRules };
}

describe('attachRouteRules', () => {
  test('"Add a step" shows one more step at a time, then hides itself', () => {
    const { addStep, isHidden, document } = setup();

    addStep();
    expect(isHidden('li:has(#step-3)')).toBe(false);
    expect(isHidden('li:has(#step-4)')).toBe(true);
    expect(document.activeElement?.id).toBe('step-3');

    addStep();
    expect(isHidden('li:has(#step-4)')).toBe(false);
    expect(isHidden('.rule-add-step')).toBe(true);
  });

  test('a swapped-in panel with every step showing has no "Add a step"', () => {
    const { panel, window, isHidden } = setup();

    panel.innerHTML = PANEL.replaceAll(' hidden>', '>');
    panel.dispatchEvent(new window.CustomEvent('htmx:afterSwap', { bubbles: true }));

    expect(isHidden('.rule-add-step')).toBe(true);
  });

  test('"Notify me" brings the rules panel into view', () => {
    const { document, finishRequest } = setup();
    const rulesPanel = document.getElementById('rules-panel')!;
    const scrollIntoView = mock(() => {});
    Object.assign(rulesPanel, { scrollIntoView });

    finishRequest(document.querySelector('.move-notify button'));

    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  });

  test('reloads the rules after an area is deleted, and only then', () => {
    const { document, finishRequest, refreshRules } = setup();

    finishRequest(document.querySelector('.area-list-delete'), false);
    finishRequest(document.querySelector('.something-else'));
    expect(refreshRules).not.toHaveBeenCalled();

    finishRequest(document.querySelector('.area-list-delete'));
    expect(refreshRules).toHaveBeenCalledTimes(1);
  });
});
