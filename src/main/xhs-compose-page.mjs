import description from './app-pages/xhs-compose.json' with { type: 'json' };

// This is an app-specific adapter, not a page-description interpreter. Complex
// cover, keyboard, declaration and dialog rules stay in the existing planners.
export const xhsComposePage = description;
export const isXhsComposeActivity = view => String(view.activity ?? '').split('.').at(-1) === description.foreground.activityClass;
export const isXhsComposeForeground = view => view.packageName === description.foreground.packageName && isXhsComposeActivity(view);
export const matchesXhsComposeControl = (node, name) => {
  const accepted = description.controls[name]?.labels ?? [];
  return [node.text, node.description].some(value => accepted.includes(String(value ?? '').trim()));
};
export const hasXhsComposeControl = (view, name) => (view.nodes ?? []).some(node => matchesXhsComposeControl(node, name));

/** Keep the caller's visibility policy: video fields use tree bounds, whereas
 * optional compose controls require live fields. Both share the exact role map.
 */
export function getXhsComposeFields(view, { accept = node => Boolean(node.bounds), nonOverlapping = true } = {}) {
  if (!isXhsComposeActivity(view)) return [];
  const fields = (view.nodes ?? []).filter(node => String(node.className ?? '').endsWith(description.fields.classNameSuffix) && accept(node))
    .sort((a, b) => a.bounds.top - b.bounds.top);
  if (fields.length !== description.fields.count) return [];
  const { title, body } = description.fields.roleIndexes;
  return !nonOverlapping || fields[title].bounds.bottom <= fields[body].bounds.top ? fields : [];
}
