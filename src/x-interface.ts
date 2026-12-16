import { translateLabel } from './x-labels';

const attributes = ['title', 'placeholder', 'aria-label'];
const excluded = 'script,style,code,pre,textarea,[contenteditable]:not([contenteditable="false"]),[data-ft-owned]:not([data-ft-owned="long-post-toggle"]),[data-testid="messageEntry"],[data-message-id],[data-testid="User-Name"],[id$="-author"],.x-middot-group';
const content = '[data-testid="tweetText"],[data-ft-long-remainder],[data-testid="UserDescription"],[data-testid="UserName"],.whitespace-pre-wrap,[dir="auto"]';
const controls = 'button,[role="button"],[role="menuitem"],[role="tab"],[role="tooltip"],[role="option"]';

export class XInterface {
  private observer?: MutationObserver;
  private readonly originals = new Map<Node, Map<string, [string, string]>>();

  update(enabled: boolean): void {
    if (enabled === !!this.observer) return;
    if (!enabled) {
      this.observer?.disconnect();
      delete this.observer;
      for (const node of this.originals.keys()) this.restore(node);
      return;
    }
    this.scan(document.body);
    this.observer = new MutationObserver(records => {
      const added = new Set<Node>();
      let removed = false;
      for (const record of records) {
        if (record.type === 'childList') {
          if (record.target instanceof Element && record.target.closest(excluded)) continue;
          for (const node of record.removedNodes) removed ||= node instanceof Element || this.originals.has(node);
          for (const node of record.addedNodes) added.add(node);
        } else if (record.target.isConnected) this.apply(record.target, record.attributeName ?? '');
      }
      for (const node of added) if (node.isConnected) this.scan(node);
      if (removed) for (const node of this.originals.keys()) if (!node.isConnected) this.restore(node);
    });
    this.observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributeFilter: attributes });
  }

  private scan(root: Node): void {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let node: Node | null = root; node; node = walker.nextNode()) {
      if (node instanceof Text) this.apply(node, '');
      else if (node instanceof Element) for (const attr of attributes) if (node.hasAttribute(attr)) this.apply(node, attr);
    }
  }

  private apply(node: Node, attr: string): void {
    const element = node instanceof Element ? node : node.parentElement;
    if (!element) return;
    const value = attr ? element.getAttribute(attr) : node.nodeValue;
    const previous = this.originals.get(node);
    if (previous?.get(attr)?.[1] === value) return;
    previous?.delete(attr);
    if (!previous?.size) this.originals.delete(node);
    if (!value || value.length > 180 || !/[a-z]/i.test(value) || element.closest(excluded)) return;
    if (!attr && element.closest(controls + ', ' + content)?.matches(content) && !element.matches(controls)) return;
    const key = value.trim();
    const label = translateLabel(key, element);
    if (!label || label === key) return;
    // X splits the sentence at the settings link, including an English word space.
    const translated = !attr && node.nextSibling instanceof Element && node.nextSibling.matches('a[href="/settings/languages"]')
      ? label : value.replace(key, () => label);
    const entries = previous ?? new Map<string, [string, string]>();
    entries.set(attr, [value, translated]);
    this.originals.set(node, entries);
    if (attr) element.setAttribute(attr, translated);
    else node.nodeValue = translated;
  }

  private restore(node: Node): void {
    for (const [attr, [source, translated]] of this.originals.get(node) ?? []) {
      if (node instanceof Element) {
        if (node.getAttribute(attr) === translated) node.setAttribute(attr, source);
      } else if (node.nodeValue === translated) node.nodeValue = source;
    }
    this.originals.delete(node);
  }
}
