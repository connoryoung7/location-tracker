import escapeHtml from 'escape-html';
import type {
  RouteRuleAreaOption,
  RouteRuleRow,
  RouteRuleView,
} from '@/application/build-route-rule-view.ts';

/** What the new-rule form held when it was rejected, so it comes back filled in. */
export type RouteRuleDraft = {
  name?: string;
  steps?: string[];
  maxStops?: string;
  withinMinutes?: string;
};

/** The most characters a rule's name can have; `CreateRouteRuleSchema` enforces it. */
export const MAX_ROUTE_RULE_NAME_LENGTH = 100;

function rulePath(row: Pick<RouteRuleRow, 'userId' | 'ruleId'>): string {
  return `/rules/${encodeURIComponent(row.userId)}/${encodeURIComponent(row.ruleId)}`;
}

function renderRuleRow(row: RouteRuleRow): string {
  const path = rulePath(row);
  const detail = [row.stopsLabel, row.withinLabel].filter(Boolean).join(' · ');
  const broken = row.isBroken
    ? `<p class="rule-broken" data-tone="error">One of its areas was deleted, so it can't fire. Delete it and set it up again.</p>`
    : '';
  return `
      <li class="rule-row" data-enabled="${row.isEnabled}">
        <div class="rule-summary">
          <span class="rule-name">${escapeHtml(row.name)}${row.isEnabled ? '' : ' <span class="rule-off">Off</span>'}</span>
          <span class="rule-path">${escapeHtml(row.pathLabel)}</span>
          <span class="rule-detail">${escapeHtml(detail)}</span>
          <span class="rule-fired">${escapeHtml(row.lastFiredLabel)}</span>
          ${broken}
        </div>
        <div class="rule-actions">
          <button
            type="button"
            class="rule-toggle secondary outline"
            hx-patch="${path}"
            hx-vals='${JSON.stringify({ isEnabled: String(!row.isEnabled) })}'
            hx-target="#rules"
            hx-swap="innerHTML"
          >${row.isEnabled ? 'Turn off' : 'Turn on'}</button>
          <button
            type="button"
            class="rule-delete outline"
            hx-delete="${path}"
            hx-target="#rules"
            hx-swap="innerHTML"
            hx-confirm="${escapeHtml(`Delete the rule "${row.name}"?`)}"
          >Delete</button>
        </div>
        <details class="rule-edit">
          <summary>Edit</summary>
          <form hx-patch="${path}" hx-target="#rules" hx-swap="innerHTML">
            <label>Name <input type="text" name="name" value="${escapeHtml(row.name)}" required maxlength="${MAX_ROUTE_RULE_NAME_LENGTH}" /></label>
            ${renderStopsField(String(row.maxStops))}
            ${renderWithinField(row.withinMinutes === null ? '' : String(row.withinMinutes))}
            <button type="submit" class="secondary">Save</button>
          </form>
        </details>
      </li>`;
}

function renderStopsField(value: string): string {
  return `<label>Stops allowed between steps
              <input type="number" name="maxStops" min="0" max="10" step="1" value="${escapeHtml(value)}" required />
            </label>`;
}

function renderWithinField(value: string): string {
  return `<label>Time limit in minutes <small>(optional)</small>
              <input type="number" name="withinMinutes" min="1" max="10080" step="1" value="${escapeHtml(value)}" />
            </label>`;
}

function renderStepSelect(
  index: number,
  areas: RouteRuleAreaOption[],
  selected: string | undefined,
): string {
  const isRequired = index < 2;
  const blank = isRequired
    ? '<option value="">Choose an area</option>'
    : '<option value="">None</option>';
  const options = areas
    .map(
      (area) =>
        `<option value="${escapeHtml(area.id)}"${area.id === selected ? ' selected' : ''}>${escapeHtml(area.name)}</option>`,
    )
    .join('');
  // Steps past the second wait hidden until "Add a step" shows them; a hidden
  // one left on None is dropped by the server.
  const isHidden = !isRequired && !selected;
  return `
              <li class="rule-step"${isHidden ? ' hidden' : ''}>
                <select name="steps" aria-label="Step ${index + 1}"${isRequired ? ' required' : ''}>${blank}${options}</select>
              </li>`;
}

function renderAddForm(view: RouteRuleView, draft: RouteRuleDraft): string {
  if (view.areaOptions.length < 2) {
    return '<p class="legend-empty">Save at least two areas to set up a route rule.</p>';
  }
  const steps = Array.from({ length: view.maxSteps }, (_, index) =>
    renderStepSelect(index, view.areaOptions, draft.steps?.[index]),
  ).join('');
  return `
    <details class="rule-add-details"${draft.name !== undefined ? ' open' : ''}>
      <summary>New rule</summary>
      <form id="rule-add" class="rule-add" hx-post="/rules" hx-target="#rules" hx-swap="innerHTML">
        <input type="hidden" name="userId" value="${escapeHtml(view.userId)}" />
        <label>Name <input type="text" name="name" value="${escapeHtml(draft.name ?? '')}" required maxlength="${MAX_ROUTE_RULE_NAME_LENGTH}" placeholder="Morning commute" /></label>
        <fieldset class="rule-steps">
          <legend>Areas, in order</legend>
          <ol>${steps}
          </ol>
          <button type="button" class="rule-add-step secondary outline">Add a step</button>
        </fieldset>
        ${renderStopsField(draft.maxStops ?? '0')}
        ${renderWithinField(draft.withinMinutes ?? '')}
        <button type="submit">Add rule</button>
      </form>
    </details>`;
}

/**
 * The Route rules panel: the user's rules, each with Turn off/on, Edit and
 * Delete, and the form for a new one.
 *
 * @param options.error Shown above the list, for a rejected change.
 * @param options.draft What a rejected new rule held, to fill the form back in.
 */
export function renderRouteRulesFragment(
  view: RouteRuleView,
  options: { error?: string; draft?: RouteRuleDraft } = {},
): string {
  const error = options.error
    ? `<p class="notice" data-tone="error" role="alert">${escapeHtml(options.error)}</p>`
    : '';
  const list =
    view.rows.length === 0
      ? '<p class="events-empty">No route rules yet.</p>'
      : `<ul class="rule-list">${view.rows.map(renderRuleRow).join('')}</ul>`;
  // Names the user the panel is for, so a response that lands after a switch is
  // discarded rather than shown under the new user (see public/user-scope.js).
  const data = `<script type="application/json" id="rules-data">${JSON.stringify({ userId: view.userId }).replace(/</g, '\\u003c')}</script>`;
  return `
    ${error}
    ${list}
    ${renderAddForm(view, options.draft ?? {})}
    ${data}
  `;
}

/**
 * A move's "Notify me" button: a form that sets up a two-step rule for that
 * move. It sits beside the row's locate button, since buttons can't nest.
 */
export function renderNotifyMeForm(move: {
  userId: string;
  fromAreaId: string;
  toAreaId: string;
  fromLabel: string;
  toLabel: string;
}): string {
  const name = `${move.fromLabel} → ${move.toLabel}`.slice(0, MAX_ROUTE_RULE_NAME_LENGTH);
  return `
        <form class="move-notify" hx-post="/rules" hx-target="#rules" hx-swap="innerHTML">
          <input type="hidden" name="userId" value="${escapeHtml(move.userId)}" />
          <input type="hidden" name="name" value="${escapeHtml(name)}" />
          <input type="hidden" name="steps" value="${escapeHtml(move.fromAreaId)}" />
          <input type="hidden" name="steps" value="${escapeHtml(move.toAreaId)}" />
          <button type="submit" class="secondary outline" aria-label="${escapeHtml(`Notify me when ${move.fromLabel} → ${move.toLabel} happens`)}">Notify me</button>
        </form>`;
}
