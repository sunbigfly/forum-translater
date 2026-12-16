// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { XLayout } from '../src/x-layout';
import { DEFAULTS, normalizeSettings } from '../src/settings';
import { XPostViewport } from '../src/x-post-viewport';
import { XVideoResize } from '../src/x-video-resize';
let layout: XLayout | undefined;
beforeEach(() => { vi.stubGlobal('GM_getValue', (_key: string, fallback: unknown) => fallback); vi.stubGlobal('GM_setValue', vi.fn()); });
afterEach(() => { layout?.destroy(); layout = undefined; vi.unstubAllGlobals(); document.body.replaceChildren(); });

it('compacts Chinese blank lines without losing text, links or host updates', async () => {
  vi.stubGlobal('location', { hostname: 'x.com', pathname: '/home' });
  document.body.innerHTML = '<article><div lang="zh-CN" dir="auto" class="whitespace-pre-wrap"><span>第一行\n第二行\n　\n第三行\n\n\n第四行</span><a href="/x">链接</a></div></article>';
  const post = document.querySelector('article div')!;
  const text = post.querySelector('span')!.firstChild as Text;
  const original = post.textContent;
  const link = post.querySelector('a');
  layout = new XLayout(DEFAULTS, vi.fn());
  expect(post.querySelectorAll('[data-ft-zh-gap]')).toHaveLength(2);
  expect(post.textContent).toBe(original);
  expect(post.querySelector('a')).toBe(link);
  text.data = '加载中';
  text.data = '更新\n\n展开的内容';
  await Promise.resolve();
  expect(post.textContent).toBe('更新\n\n展开的内容链接');
  expect(post.querySelectorAll('[data-ft-zh-gap]')).toHaveLength(1);
  post.setAttribute('lang', 'ja');
  await Promise.resolve();
  expect(post.querySelector('[data-ft-zh-gap]')).toBeNull();
  expect(text.data).toBe('更新\n\n展开的内容');
  post.setAttribute('lang', 'zh');
  await Promise.resolve();
  expect(post.querySelectorAll('[data-ft-zh-gap]')).toHaveLength(1);
  layout.destroy();
  layout = undefined;
  expect(text.data).toBe('更新\n\n展开的内容');
});

it('restores active layout options and saved media sizes after X resets the root during hydration', async () => {
  vi.stubGlobal('location', { hostname: 'x.com', pathname: '/home' });
  vi.stubGlobal('GM_getValue', (key: string, fallback: unknown) => {
    const sizes: Record<string, number> = { 'ft:x-image-width:v1': 367, 'ft:x-video-width:v1': 405, 'ft:x-gallery-height:v1': 381 };
    return sizes[key] ?? fallback;
  });
  layout = new XLayout(DEFAULTS, vi.fn());
  const root = document.documentElement;
  const flags = ['data-ft-x-layout', 'data-ft-x-sidebar-collapsed', 'data-ft-x-right-hidden', 'data-ft-x-hide-icons'];
  for (const name of flags) root.removeAttribute(name);
  root.style.cssText = '--host: 1';
  await Promise.resolve();
  for (const name of flags) expect(root.hasAttribute(name)).toBe(true);
  expect(root.style.getPropertyValue('--ft-x-image-width')).toBe('367px');
  expect(root.style.getPropertyValue('--ft-x-video-width')).toBe('405px');
  expect(root.style.getPropertyValue('--ft-x-gallery-height')).toBe('381px');
  expect(root.style.getPropertyValue('--host')).toBe('1');
  root.style.removeProperty('--host');
  layout.update({ xCollapseSidebar: false, xHideFloatingIcons: false, xHideRightSidebar: false, xHideAds: false });
  await Promise.resolve();
  for (const name of flags.slice(1)) expect(root.hasAttribute(name)).toBe(false);
  layout.destroy(); layout = undefined;
  await Promise.resolve();
  expect(root.hasAttribute('data-ft-x-layout')).toBe(false);
  expect(root.style.getPropertyValue('--ft-x-image-width')).toBe('');
  expect(GM_setValue).not.toHaveBeenCalled();
});

it('restores saved image width on each X Web remount before deferred controls, including lazy sources', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('location', { hostname: 'x.com', pathname: '/home' });
  vi.stubGlobal('GM_getValue', (key: string, fallback: unknown) => key === 'ft:x-image-width:v1' ? 367 : fallback);
  try {
    layout = new XLayout(DEFAULTS, vi.fn());
    const mount = async (lazy: boolean): Promise<HTMLElement> => {
      const url = 'https://pbs.twimg.com/media/example';
      document.body.innerHTML = `<main class="max-w-(--x-main-column-width)"><div>
        <article><div style="aspect-ratio: 2/1"><a><img src="${lazy ? '' : url}"></a></div></article>
      </div></main>`;
      await Promise.resolve();
      if (lazy) { document.images[0]!.src = url; await Promise.resolve(); }
      const frame = document.querySelector<HTMLElement>('article > div')!;
      expect(frame.hasAttribute('data-ft-image-resizable')).toBe(true);
      expect(document.documentElement.style.getPropertyValue('--ft-x-image-width')).toBe('367px');
      expect(frame.querySelector('[data-edge]')).toBeNull();
      return frame;
    };
    window.dispatchEvent(new Event('scroll'));
    const previous = await mount(false);
    const current = await mount(true);
    await vi.advanceTimersByTimeAsync(300);
    expect(previous.hasAttribute('data-ft-image-resizable')).toBe(false);
    expect(current.querySelectorAll('[data-edge]')).toHaveLength(4);
    const pending = await mount(false);
    layout.destroy(); layout = undefined;
    expect(pending.hasAttribute('data-ft-image-resizable')).toBe(false);
  } finally { vi.useRealTimers(); }
});

it('collapses ads before scroll idle and releases recycled rows as soon as the ad disappears', async () => {
  vi.stubGlobal('location', { hostname: 'x.com', pathname: '/home' });
  document.body.innerHTML = '<main class="max-w-(--x-main-column-width)"></main>';
  layout = new XLayout(DEFAULTS, vi.fn());
  window.dispatchEvent(new Event('scroll'));
  const main = document.querySelector('main')!;
  main.innerHTML = '<div data-navigation-stop><article><span id="a-promoted">Ad</span></article></div><div data-navigation-stop><article><div id="b-attachments"><span>Loading</span></div></article></div>';
  await Promise.resolve();
  const [first, second] = main.children;
  expect(first?.hasAttribute('data-ft-x-ad')).toBe(true);
  expect(second?.hasAttribute('data-ft-x-ad')).toBe(false);
  first!.removeAttribute('data-ft-x-ad');
  await Promise.resolve();
  expect(first?.hasAttribute('data-ft-x-ad')).toBe(true);
  main.querySelector('#b-attachments span')!.firstChild!.nodeValue = 'Ad from example.com';
  await Promise.resolve();
  expect(main.querySelectorAll('[data-ft-x-ad]')).toHaveLength(2);
  first!.innerHTML = '<article>Normal post</article>';
  await Promise.resolve();
  expect(first?.hasAttribute('data-ft-x-ad')).toBe(false);
  expect(second?.hasAttribute('data-ft-x-ad')).toBe(true);
  layout.update({ ...DEFAULTS, xHideAds: false });
  await Promise.resolve();
  expect(main.querySelector('[data-ft-x-ad]')).toBeNull();
});

it('reconciles return navigation immediately ahead of the deferred media scan', async () => {
  vi.useFakeTimers();
  const route = { hostname: 'x.com', pathname: '/home' }; vi.stubGlobal('location', route);
  const viewport = vi.spyOn(XPostViewport.prototype, 'reconcile'); const media = vi.spyOn(XVideoResize.prototype, 'reconcile');
  try {
    layout = new XLayout(DEFAULTS, vi.fn()); viewport.mockClear(); media.mockClear();
    route.pathname = '/user/status/123'; window.dispatchEvent(new PopStateEvent('popstate'));
    expect(viewport).toHaveBeenCalledOnce(); expect(media).not.toHaveBeenCalled();
    document.body.append(document.createElement('main')); await Promise.resolve();
    expect(viewport).toHaveBeenCalledOnce(); expect(media).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(150);
    expect(viewport).toHaveBeenCalledTimes(2); expect(media).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(32); expect(media).toHaveBeenCalledTimes(2);
  } finally { layout?.destroy(); viewport.mockRestore(); media.mockRestore(); vi.useRealTimers(); }
});
it('uses the native post back button on Escape and respects editing and dialogs', () => {
  vi.stubGlobal('location', { hostname: 'x.com', pathname: '/someone/status/123' });
  document.body.innerHTML = '<main data-testid="primaryColumn"><button data-testid="app-bar-back">返回</button><input></main>';
  const back = document.querySelector('button'); const clicked = vi.fn(); back?.addEventListener('click', clicked);
  layout = new XLayout(DEFAULTS, vi.fn());
  const escape = (): KeyboardEvent => new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  document.querySelector('input')?.dispatchEvent(escape()); expect(clicked).not.toHaveBeenCalled();
  const dialog = document.createElement('div'); dialog.setAttribute('role', 'dialog'); document.body.append(dialog);
  document.dispatchEvent(escape()); expect(clicked).not.toHaveBeenCalled(); dialog.remove();
  const host = document.createElement('div'); document.body.append(host);
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = '<dialog open><button>关闭设置</button></dialog>';
  shadow.querySelector('button')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true, cancelable: true }));
  expect(clicked).not.toHaveBeenCalled(); host.remove();
  document.dispatchEvent(escape()); expect(clicked).toHaveBeenCalledOnce();
  layout.destroy(); document.dispatchEvent(escape()); expect(clicked).toHaveBeenCalledOnce();
});
it('consumes post Escape before host shortcuts can navigate a second time', () => {
  vi.stubGlobal('location', { hostname: 'x.com', pathname: '/someone/status/123' });
  document.body.innerHTML = '<main data-testid="primaryColumn"><button data-testid="app-bar-back">返回</button><span>Post</span></main>';
  const clicked = vi.fn();
  document.querySelector('button')?.addEventListener('click', clicked);
  const hostShortcut = vi.fn();
  document.addEventListener('keydown', hostShortcut);
  layout = new XLayout(DEFAULTS, vi.fn());
  const laterCaptureShortcut = vi.fn();
  document.addEventListener('keydown', laterCaptureShortcut, true);
  try {
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    document.querySelector('span')?.dispatchEvent(event);
    expect(clicked).toHaveBeenCalledOnce();
    expect(event.defaultPrevented).toBe(true);
    expect(hostShortcut).not.toHaveBeenCalled();
    expect(laterCaptureShortcut).not.toHaveBeenCalled();
    layout.destroy();
    document.querySelector('span')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(hostShortcut).toHaveBeenCalledOnce();
    expect(laterCaptureShortcut).toHaveBeenCalledOnce();
    expect(clicked).toHaveBeenCalledOnce();
  } finally {
    document.removeEventListener('keydown', hostShortcut);
    document.removeEventListener('keydown', laterCaptureShortcut, true);
  }
});
it.each(['/someone/status/123', '/messages/42', '/i/chat/thread'])('closes the unmarked Post opened from Messages at %s', pathname => {
  vi.stubGlobal('location', { hostname: 'x.com', pathname });
  document.body.innerHTML = `
    <div role="dialog" data-testid="DMDrawer">
      <div data-testid="primaryColumn"><button data-testid="app-bar-back">Messages back</button></div>
    </div>
    <div role="dialog"><div role="dialog" id="post">
      <main data-testid="primaryColumn"><button data-testid="app-bar-back">Posts back</button>
      <article data-testid="tweet"><div data-testid="tweetText">Shared post</div></article></main>
    </div></div>`;
  const backs = [...document.querySelectorAll('button')];
  const messages = vi.fn(); const post = vi.fn();
  backs[0]?.addEventListener('click', messages); backs[1]?.addEventListener('click', post);
  layout = new XLayout(DEFAULTS, vi.fn());
  const escape = (): KeyboardEvent => new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  const overlay = document.createElement('div'); overlay.setAttribute('role', 'dialog'); document.body.append(overlay);
  document.dispatchEvent(escape()); expect(post).not.toHaveBeenCalled();
  overlay.remove();
  const event = escape(); document.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true); expect(post).toHaveBeenCalledOnce(); expect(messages).not.toHaveBeenCalled();
  document.querySelector('#post')?.parentElement?.remove();
  document.dispatchEvent(escape()); expect(messages).not.toHaveBeenCalled();
});
it.each(['/someone/status/123', '/i/web/status/123', '/i/thread/123'])('closes a native Post modal at %s on Escape while respecting nested dialogs and editors', pathname => {
  vi.stubGlobal('location', { hostname: 'x.com', pathname });
  document.body.innerHTML = '<main data-testid="primaryColumn"><button data-testid="app-bar-back">Feed back</button></main><div role="dialog"><div role="dialog" data-ft-x-native-post><div data-testid="primaryColumn"><button data-testid="app-bar-back">Post back</button><input></div></div></div>';
  const back = document.querySelector('[data-ft-x-native-post] button'); const clicked = vi.fn(); back?.addEventListener('click', clicked);
  const feedBack = vi.fn(); document.querySelector('main button')?.addEventListener('click', feedBack);
  layout = new XLayout(DEFAULTS, vi.fn());
  const escape = (): KeyboardEvent => new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  document.querySelector('input')?.dispatchEvent(escape()); expect(clicked).not.toHaveBeenCalled();
  const nested = document.createElement('div'); nested.setAttribute('role', 'dialog'); back?.parentElement?.append(nested);
  document.dispatchEvent(escape()); expect(clicked).not.toHaveBeenCalled(); nested.remove();
  back?.dispatchEvent(escape()); expect(clicked).toHaveBeenCalledOnce(); expect(feedBack).not.toHaveBeenCalled();
});
it('collapses the X sidebar, restores it with the toggle and cleans up', () => {
  vi.stubGlobal('location', { hostname: 'x.com' }); const save = vi.fn();
  document.body.innerHTML = '<header role="banner"><h1><a href="/home">Home</a></h1><div><nav><a href="/home">Navigation</a></nav></div></header>';
  layout = new XLayout(DEFAULTS, save);
  expect(document.documentElement.hasAttribute('data-ft-x-sidebar-collapsed')).toBe(true);
  expect(document.querySelector('[data-ft-owned="x-sidebar-brand"] + nav')).not.toBeNull();
  expect(document.querySelector('[data-ft-owned="x-sidebar-toggle"]')?.parentElement).toBe(document.querySelector('[data-ft-owned="x-sidebar-brand"]'));
  expect(document.querySelector('h1 > a')?.hasAttribute('data-ft-x-native-logo')).toBe(true);
  document.querySelector<HTMLButtonElement>('[data-ft-owned="x-sidebar-toggle"]')?.click();
  expect(save).toHaveBeenCalledWith(false);
  expect(document.documentElement.hasAttribute('data-ft-x-sidebar-collapsed')).toBe(false);
  layout.update(DEFAULTS); layout.destroy();
  expect(document.querySelector('[data-ft-owned="x-sidebar-toggle"]')).toBeNull();
  expect(document.querySelector('[data-ft-owned="x-sidebar-brand"]')).toBeNull();
  expect(document.querySelector('header a')?.textContent).toBe('Home');
  expect(document.querySelector('[data-ft-x-native-logo]')).toBeNull();
});
it('never marks a shared logo/navigation container for hiding and only marks text labels', () => {
  vi.stubGlobal('location', { hostname: 'x.com' });
  document.body.innerHTML = '<header role="banner"><h1><a href="/home" aria-label="X"><svg><path /></svg></a><div><nav><a href="/home"><div><div><svg><path /></svg></div><div dir="ltr"><span>Home</span></div></div></a></nav></div></h1></header>';
  layout = new XLayout(DEFAULTS, vi.fn());
  expect(document.querySelector('h1')?.hasAttribute('data-ft-x-native-logo')).toBe(false);
  const marked = document.querySelector('[data-ft-x-native-logo]');
  expect(marked?.tagName).toBe('A'); expect(marked?.querySelector('nav')).toBeNull();
  expect(document.querySelectorAll('[data-ft-x-nav-label]')).toHaveLength(1);
  expect(document.querySelector('[data-ft-x-nav-label]')?.textContent).toBe('Home');
  expect(document.querySelector('nav svg')?.closest('[data-ft-x-nav-label]')).toBeNull();
  expect(document.querySelector('[data-ft-owned="x-sidebar-toggle"]')?.closest('[data-ft-x-native-logo]')).toBeNull();
  layout.destroy(); expect(document.querySelector('[data-ft-x-nav-label]')).toBeNull();
});
it('provides the control without a native logo and reattaches after navigation replacement', async () => {
  vi.useFakeTimers(); vi.stubGlobal('location', { hostname: 'x.com' });
  document.body.innerHTML = '<header role="banner"><h1><div><nav><a href="/home">Home</a></nav></div></h1></header>';
  layout = new XLayout(DEFAULTS, vi.fn());
  const toggle = document.querySelector('[data-ft-owned="x-sidebar-toggle"]');
  const brand = document.querySelector('[data-ft-owned="x-sidebar-brand"]');
  expect(brand?.querySelector('.ft-x-brand')).not.toBeNull();
  expect(brand?.hasAttribute('data-ft-x-native-logo')).toBe(false);
  expect(toggle?.getAttribute('aria-expanded')).toBe('false');
  const header = document.querySelector('header'); if (!header) throw new Error('Missing header');
  header.innerHTML = '<div><nav><a href="/home">Home</a></nav></div>';
  await Promise.resolve(); await vi.advanceTimersByTimeAsync(220);
  expect(document.querySelector('[data-ft-owned="x-sidebar-brand"] + nav')?.previousElementSibling).toBe(brand);
  expect(document.querySelector('[data-ft-owned="x-sidebar-toggle"]')).toBe(toggle);
  layout.destroy(); vi.useRealTimers();
});
it('hides only compact fixed X launchers and restores the original nodes', () => {
  vi.stubGlobal('location', { hostname: 'x.com' });
  document.body.innerHTML = '<header role="banner"><a href="/i/grok">Grok</a></header><div id="launcher" style="position:fixed"><button aria-label="Grok">G</button></div><div id="other" style="position:fixed">History</div><article><button aria-label="Grok">Post action</button></article>';
  const launcher = document.querySelector<HTMLElement>('#launcher'); if (!launcher) throw new Error('Missing fixture');
  launcher.getBoundingClientRect = () => ({ left: 900, top: 650, width: 60, height: 60, right: 960, bottom: 710, x: 900, y: 650, toJSON: () => ({}) });
  layout = new XLayout(DEFAULTS, vi.fn());
  expect(launcher.hasAttribute('data-ft-x-hidden-icon')).toBe(true);
  expect(document.querySelectorAll('[data-ft-x-hidden-icon]')).toHaveLength(1);
  layout.update({ ...DEFAULTS, xHideFloatingIcons: false });
  expect(launcher.hasAttribute('data-ft-x-hidden-icon')).toBe(false);
  expect(document.querySelector('#launcher')).toBe(launcher);
});
it('does nothing on Reddit and retains explicit restoration preferences', () => {
  vi.stubGlobal('location', { hostname: 'www.reddit.com' });
  const settings = normalizeSettings({ xCollapseSidebar: false, xHideFloatingIcons: false });
  expect(settings.xCollapseSidebar).toBe(false); expect(settings.xHideFloatingIcons).toBe(false);
  layout = new XLayout(settings, vi.fn());
  expect(document.querySelector('[data-ft-owned="x-sidebar-toggle"]')).toBeNull();
});
it('targets the actual relative-positioned host drawers and restores all layout preferences', () => {
  vi.stubGlobal('location', { hostname: 'x.com' });
  document.body.innerHTML = '<div data-testid="GrokDrawer" style="position:relative;width:400px"></div><div data-testid="chat-drawer-root" style="position:relative;width:400px"></div><div data-testid="sidebarColumn">News</div>';
  layout = new XLayout(DEFAULTS, vi.fn());
  expect(document.querySelectorAll('[data-ft-x-hidden-icon]')).toHaveLength(2);
  expect(document.documentElement.hasAttribute('data-ft-x-right-hidden')).toBe(true);
  layout.update({ xCollapseSidebar: false, xHideFloatingIcons: false, xHideRightSidebar: false, xHideAds: false });
  expect(document.querySelectorAll('[data-ft-x-hidden-icon]')).toHaveLength(0);
  expect(document.documentElement.hasAttribute('data-ft-x-right-hidden')).toBe(false);
  expect(document.documentElement.hasAttribute('data-ft-x-hide-icons')).toBe(false);
});
