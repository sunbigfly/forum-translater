import { translateLabel } from './x-labels';
import { postDate, timestampDate, localTime } from './x-dates';

const attributes = ['title', 'placeholder', 'aria-label'];
const excluded = 'script,style,code,pre,textarea,[contenteditable]:not([contenteditable="false"]),[data-ft-owned]:not([data-ft-owned="long-post-toggle"]),[data-testid="messageEntry"],[data-message-id],[id$="-author"]';
const author = '[data-testid="User-Name"],.x-middot-group';
const timestamp = 'article time,article a[id$="-time"],article a[aria-current="page"][href*="/status/"],article a:has(> time)';
const popup = '[role="tooltip"],[data-side][class*="--x-tooltip-bg"]';
const content = '[data-testid="tweetText"],[data-ft-long-remainder],[data-testid="UserDescription"],[data-testid="UserName"],.whitespace-pre-wrap,[dir="auto"]';
const controls = 'button,[role="button"],[role="menuitem"],[role="tab"],[role="tooltip"],[role="option"]';

export class XInterface {
  private observer?: MutationObserver;
  private active?: Element;
  private tip?: HTMLElement;
  private hide = (): void => {
    this.tip?.remove();
    delete this.tip;
    delete this.active;
  };
  private hover = (event: PointerEvent): void => {
    if (event.pointerType === 'touch' || !(event.target instanceof Element)) return;
    const link = event.target.closest(timestamp);
    if (!link || link === this.active || link.closest(excluded + ', ' + content)) return;
    const date = timestampDate(link);
    if (!date) return;
    this.hide();
    this.active = link;
    const tip = document.createElement('div');
    this.tip = tip;
    tip.dataset.ftOwned = 'zone-times';
    tip.dataset.ftZoneTimes = '';
    tip.setAttribute('role', 'tooltip');
    tip.textContent = localTime(date);
    document.body.append(tip);
    const rect = link.getBoundingClientRect();
    const left = rect.left + (rect.width - tip.offsetWidth) / 2;
    const top = rect.top - tip.offsetHeight - 5;
    tip.style.left = Math.max(4, Math.min(left, document.documentElement.clientWidth - tip.offsetWidth - 4)) + 'px';
    tip.style.top = Math.max(4, top >= 4 ? top : Math.min(rect.bottom + 5, innerHeight - tip.offsetHeight - 4)) + 'px';
  };
  private leave = (event: PointerEvent): void => {
    if (this.active && !(event.relatedTarget instanceof Node && this.active.contains(event.relatedTarget))) this.hide();
  };
  private escape = (event: KeyboardEvent): void => { if (event.key === 'Escape') this.hide(); };
  private events?: AbortController;
  private readonly originals = new Map<Node, Map<string, [string, string]>>();

  update(enabled: boolean): void {
    if (enabled === !!this.observer) return;
    if (!enabled) {
      this.events?.abort();
      this.hide();
      this.observer?.disconnect();
      delete this.observer;
      for (const node of this.originals.keys()) this.restore(node);
      return;
    }
    this.events = new AbortController();
    const options = { capture: true, signal: this.events.signal };
    document.addEventListener('pointerover', this.hover, options);
    document.addEventListener('pointerout', this.leave, options);
    document.addEventListener('keydown', this.escape, options);
    window.addEventListener('scroll', this.hide, options);
    window.addEventListener('blur', this.hide, options);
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
      if (this.active && !this.active.isConnected) this.hide();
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
    if (!attr && previous?.has(attr)) element.removeAttribute('data-ft-zone-times');
    previous?.delete(attr);
    if (!previous?.size) this.originals.delete(node);
    if (!value || value.length > 180 || !/[a-z]/i.test(value) || element.closest(excluded)) return;
    if (!attr && element.closest(controls + ', ' + content)?.matches(content) && !element.matches(controls)) return;
    const key = value.trim();
    const isPopup = !attr && element.matches(popup);
    const date = (isPopup || element.matches(timestamp)) ? postDate(key, isPopup || attr === 'title') : undefined;
    if (!date && element.closest(author)) return;
    const label = date ?? translateLabel(key, element);
    if (!label || label === key) return;
    if (isPopup && date) element.setAttribute('data-ft-zone-times', '');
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
      } else {
        node.parentElement?.removeAttribute('data-ft-zone-times');
        if (node.nodeValue === translated) node.nodeValue = source;
      }
    }
    this.originals.delete(node);
  }
}
