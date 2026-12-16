// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { normalizeSettings } from '../src/settings';
import { XInterface } from '../src/x-interface';
import { mountControls } from '../src/ui';

const ui = new XInterface();
afterEach(() => { ui.update(false); document.body.replaceChildren(); });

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
