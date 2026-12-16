// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { normalizeSettings } from '../src/settings';
import { XInterface } from '../src/x-interface';
import { localTime } from '../src/x-dates';
import { mountControls } from '../src/ui';

const ui = new XInterface();
afterEach(() => { ui.update(false); document.body.replaceChildren(); });

it('localizes X timestamps and native hover tips without changing post content or links', async () => {
  document.body.innerHTML = '<article><a href="/a/status/1" aria-current="page">9:11 AM · Dec 15, 2026</a> · 20 Views<div class="x-middot-group"><a id="a-time">Nov 21</a><span>May 12</span></div><div class="whitespace-pre-wrap">Dec 15, 2026</div><time>19h</time></article>';
  const link = document.querySelector('a')!;
  ui.update(true);
  expect(link.textContent).toBe('2026年12月15日 上午9:11');
  expect(document.querySelector('#a-time')?.textContent).toBe('11月21日');
  expect(document.querySelector('span')?.textContent).toBe('May 12');
  expect(document.querySelector('.whitespace-pre-wrap')?.textContent).toBe('Dec 15, 2026');
  expect(document.querySelector('time')?.textContent).toBe('19h');
  const tip = document.createElement('div');
  tip.className = 'bg-(--x-tooltip-bg)';
  tip.dataset.side = 'top';
  tip.textContent = '3:20 PM · Dec 15, 2026';
  document.body.append(tip);
  await Promise.resolve();
  expect(tip.textContent).toMatch(/^本地(?:（.+?）)? 2026-12-15 15:20$/);
  expect(tip.hasAttribute('data-ft-zone-times')).toBe(true);
  ui.update(false);
  expect(link.textContent).toBe('9:11 AM · Dec 15, 2026');
  expect(link.getAttribute('href')).toBe('/a/status/1');
  expect(tip.textContent).toBe('3:20 PM · Dec 15, 2026');
  expect(tip.hasAttribute('data-ft-zone-times')).toBe(false);
});

it('shows only local time synchronously on hover and removes the popup on leave or disable', () => {
  document.body.innerHTML = '<article><a id="x-time" href="/pitw174420/status/2132737656035447268">19h</a></article>';
  const link = document.querySelector('a')!;
  ui.update(true);
  link.dispatchEvent(new Event('pointerover', { bubbles: true }));
  expect(document.querySelector('[data-ft-zone-times]')?.textContent).toBe(localTime(new Date('2026-12-15T07:20:56Z')));
  link.dispatchEvent(new Event('pointerout', { bubbles: true }));
  expect(document.querySelector('[data-ft-zone-times]')).toBeNull();
  link.dispatchEvent(new Event('pointerover', { bubbles: true }));
  ui.update(false);
  expect(document.querySelector('[data-ft-zone-times]')).toBeNull();
});

it('saves the X interface switch and edited width without changing post translation or the other width', () => {
  vi.stubGlobal('location', new URL('https://x.com/home'));
  vi.stubGlobal('GM_getValue', (_key: string, fallback: unknown) => fallback);
  vi.stubGlobal('GM_registerMenuCommand', vi.fn(() => 1));
  vi.stubGlobal('GM_unregisterMenuCommand', vi.fn());
  const save = vi.fn();
  const video = { savedWidth: 285, saveWidth: vi.fn() };
  const image = { savedWidth: 367.06, saveWidth: vi.fn() };
  const destroy = mountControls(() => ({ ...normalizeSettings({}) }), save, vi.fn(), undefined, kind => kind === 'video' ? video : image);
  try {
    const shadow = document.querySelector('[data-ft-owned="controls"]')?.shadowRoot;
    const dialog = shadow?.querySelector('dialog');
    if (!dialog) throw new Error('Missing settings dialog');
    dialog.showModal = () => { dialog.open = true; };
    dialog.close = () => { dialog.open = false; };
    vi.mocked(GM_registerMenuCommand).mock.calls[0]?.[1]();
    const field = dialog.querySelector<HTMLInputElement>('[name="xTranslateUI"]');
    expect(field?.checked).toBe(true);
    field?.click();
    const width = dialog.querySelector<HTMLInputElement>('[name="videoWidth"]');
    if (!width) throw new Error('Missing video width');
    expect(width.value).toBe('285');
    expect(dialog.querySelector<HTMLInputElement>('[name="imageWidth"]')?.value).toBe('367');
    width.value = '530';
    dialog.querySelector('form')?.dispatchEvent(new Event('submit', { cancelable: true }));
    expect(video.saveWidth).toHaveBeenCalledWith(530);
    expect(image.saveWidth).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ xTranslateUI: false, enabled: true, body: true }));
  } finally {
    destroy();
    vi.unstubAllGlobals();
  }
});

it('defaults to Chinese and restores existing labels and attributes when disabled', () => {
  document.body.innerHTML = '<nav><a>Home</a></nav><input placeholder="Search"><button aria-label="More">More</button>';
  ui.update(normalizeSettings({}).xTranslateUI);
  expect(document.body.textContent).toBe('首页更多');
  expect(document.querySelector('input')?.placeholder).toBe('搜索');
  expect(document.querySelector('button')?.ariaLabel).toBe('更多');
  ui.update(normalizeSettings({ xTranslateUI: false }).xTranslateUI);
  expect(document.body.textContent).toBe('HomeMore');
  expect(document.querySelector('input')?.placeholder).toBe('Search');
  expect(document.querySelector('button')?.ariaLabel).toBe('More');
});

it('handles late menus and reused text without replacing controls or undoing newer X changes', async () => {
  ui.update(true);
  const button = document.createElement('button');
  const clicked = vi.fn();
  button.onclick = clicked;
  button.innerHTML = '<svg></svg><span>Mute @MinPres</span>';
  document.body.append(button);
  await Promise.resolve();
  expect(button.textContent).toBe('隐藏 @MinPres');
  button.click();
  expect(clicked).toHaveBeenCalledOnce();
  const text = button.querySelector('span')?.firstChild as Text;
  text.data = 'Block @Another';
  await Promise.resolve();
  expect(text.data).toBe('屏蔽 @Another');
  text.data = 'Updated';
  ui.update(false);
  expect(text.data).toBe('Updated');
});

it('translates a late automatic translation dialog without rebuilding its link or language switch', async () => {
  ui.update(true);
  const dialog = document.createElement('div');
  dialog.setAttribute('role', 'dialog');
  dialog.innerHTML = `<h2>Automatic Translation</h2>
    <p>Grok will automatically translate based on your X usage and <a href="/settings/languages">language settings</a>. You can also switch the automatic translation settings below.</p>
    <span>Automatically translate Japanese</span><button role="switch" aria-checked="true"></button>
    <div>Changes will take effect for newly loaded content.</div>`;
  const original = dialog.innerHTML;
  const link = dialog.querySelector('a');
  const toggle = dialog.querySelector('button');
  const clicked = vi.fn();
  toggle?.addEventListener('click', clicked);
  document.body.append(dialog);
  await Promise.resolve();
  expect(dialog.querySelector('h2')?.textContent).toBe('自动翻译');
  expect(dialog.querySelector('p')?.textContent).toBe('Grok 会根据你在 X 上的使用情况和语言设置自动翻译。你也可以在下方调整自动翻译设置。');
  expect(dialog.querySelector('a')).toBe(link);
  expect(link?.getAttribute('href')).toBe('/settings/languages');
  expect(dialog.querySelector('span')?.textContent).toBe('自动翻译日语');
  expect(dialog.lastElementChild?.textContent).toBe('更改仅对新加载的内容生效。');
  expect(toggle?.getAttribute('aria-checked')).toBe('true');
  dialog.querySelector('button')?.click();
  expect(clicked).toHaveBeenCalledOnce();
  ui.update(false);
  expect(dialog.innerHTML).toBe(original);
});

it('leaves user content untouched and distinguishes media, menu and post controls', () => {
  document.body.innerHTML = `
    <article><div class="x-middot-group">Home</div><div lang="en" class="whitespace-pre-wrap">Follow<button>Show more</button></div></article>
    <div contenteditable="true">Profile</div><div data-ft-owned="translation">Like</div><div data-testid="messageEntry">More</div>
    <div data-testid="videoPlayer"><button>Mute</button></div><div role="menuitem">Mute</div>
    <h2>Post</h2><button>Post</button><span>Translated from Japanese</span><span>Show original</span>`;
  ui.update(true);
  expect(document.body.textContent?.replace(/\s/g, '')).toBe('HomeFollow显示更多ProfileLikeMore静音隐藏帖子发帖译自日语查看原文');
});
