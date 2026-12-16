const body = 'article :is([data-testid="tweetText"],div.whitespace-pre-wrap[dir="auto"])[lang|="zh" i]';
const tail = '[data-ft-zh-tail]';
const skip = 'button,a,code,pre,[data-ft-owned],[contenteditable="true"],' + tail;

// Keep X's original Text node as the update target. The added sibling holds
// the rest of the same text, including the original whitespace for copying.
export function compactChinesePosts(): () => void {
  const parts = new WeakMap<Element, { node: Text; prefix: string }>();
  function restore(span: Element, updated?: Text): void {
    const part = parts.get(span);
    if (!part) return;
    if (part.node !== updated && span.previousSibling === part.node && part.node.data === part.prefix) {
      part.node.appendData(span.textContent ?? '');
    }
    span.remove();
  }
  function compact(node: Text): void {
    if (!node.data.includes('\n') || !node.parentElement?.closest(body) || node.parentElement.closest(skip)) return;
    const lines = node.data.split(/(\r?\n(?:[^\S\n]*\n)+)/);
    if (lines.length < 3) return;
    const span = document.createElement('span');
    span.dataset.ftZhTail = '';
    const prefix = lines.shift() ?? '';
    for (const [index, value] of lines.entries()) {
      if (index % 2) span.append(value);
      else {
        const gap = document.createElement('span');
        gap.dataset.ftZhGap = '';
        gap.textContent = value;
        span.append(gap);
      }
    }
    parts.set(span, { node, prefix });
    node.data = prefix;
    node.after(span);
  }
  function scan(root: Element): void {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node instanceof Text && node.data.includes('\n')) compact(node);
    }
  }
  const observer = new MutationObserver(records => {
    // Process host writes before inserting any new tails. X can replace the
    // preview and update its text more than once in a single render.
    const changed = new Set<Text>();
    for (const record of records) {
      if (record.target instanceof Text) changed.add(record.target);
    }
    for (const node of changed) {
      const next = node.nextSibling;
      if (next instanceof Element && parts.has(next)) restore(next, node);
    }
    for (const record of records) {
      if (record.type === 'attributes' && record.target instanceof Element) {
        record.target.querySelectorAll(tail).forEach(span => restore(span));
        if (record.target.matches(body)) scan(record.target);
      } else if (record.type === 'childList') {
        if (record.removedNodes.length && record.nextSibling instanceof Element && parts.has(record.nextSibling)) restore(record.nextSibling);
        for (const node of record.addedNodes) {
          if (node instanceof Text) compact(node);
          else if (node instanceof Element && !node.closest(skip)) {
            if (node.closest(body)) scan(node);
            else node.querySelectorAll(body).forEach(scan);
          }
        }
      }
    }
    changed.forEach(compact);
    observer.takeRecords();
  });
  document.querySelectorAll(body).forEach(scan);
  observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributeFilter: ['lang'] });
  return () => {
    observer.disconnect();
    document.querySelectorAll(tail).forEach(span => restore(span));
  };
}
