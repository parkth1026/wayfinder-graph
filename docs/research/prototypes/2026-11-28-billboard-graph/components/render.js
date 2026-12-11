// Forward shadcn's rendered root props onto the prototype's native controls.
// Keeping each control preserves its event handlers, selection and keyboard focus.
const issueComponentTemplates = Object.fromEntries(Object.entries(issueComponentMarkup).map(([name, html]) => {
  const template = document.createElement('template');
  template.innerHTML = html;
  return [name, template.content.firstElementChild];
}));

function attachIssueComponent(element, name) {
  const template = issueComponentTemplates[name];
  let root = template;
  if (name === 'select') {
    const wrapper = template.cloneNode(true);
    root = wrapper.querySelector('select');
    element.before(wrapper);
    root.replaceWith(element);
  }
  element.classList.add(...root.classList);
  for (const attr of root.attributes) {
    if (attr.name.startsWith('data-')) element.setAttribute(attr.name, attr.value);
  }
}

function renderIssueComponents(root) {
  const components = [
    ['.p-surface,.p-body-card,.p-comment,.graph-node,.p-direct-node', 'card'],
    ['.p-body-card > header,.p-comment > header', 'cardHeader'],
    ['.p-body-card > article,.p-comment > .p-reader-copy', 'cardContent'],
    ['.graph-node > strong,.p-direct-node > strong', 'cardTitle'],
    ['#p-reader .p-heading-row', 'sheetHeader'],
    ['#p-reader #p-reader-title', 'sheetTitle'],
    ['.p-title[data-read]', 'title'],
    ['[data-list-link],.p-full-link', 'navigation'],
    ['#p-copy-issue,#p-close-reader,#graphMinus,#graphPlus', 'icon'],
    ['.p-open,.p-toggle,[data-preset],#p-reader-back,#p-reveal,#p-clear', 'ghost'],
    ['.p-tag,.p-lab,.p-owner-badge,.links-badge', 'label'],
    ['.p-state-pill', 'state'],
    ['select', 'select'],
    ['input', 'input'],
    ['button:not(.graph-node)', 'outline'],
  ];
  for (const [selector, name] of components) {
    for (const element of root.querySelectorAll(selector)) {
      if (element.hasAttribute('data-slot') || element.parentElement?.closest('.p-reader-copy')) continue;
      attachIssueComponent(element, name);
    }
  }
}
