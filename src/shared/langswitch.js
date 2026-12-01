// A menu of languages, not a native select. The open list is drawn by this page.
import { h } from './dom.js';
import { LOCALES, S, currentLocale, localeMode } from '../i18n.js';

let wired = false;

function closeMenus() {
  if (typeof document === 'undefined') return;
  for (const menu of document.querySelectorAll('.lang-menu')) {
    menu.hidden = true;
    const button = menu.parentElement && menu.parentElement.querySelector('.lang-current');
    if (button) button.setAttribute('aria-expanded', 'false');
  }
}

function wire() {
  if (wired || typeof document === 'undefined') return;
  wired = true;
  document.addEventListener('click', (ev) => {
    if (ev.target.closest && ev.target.closest('.lang')) return;
    closeMenus();
  });
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') closeMenus();
  });
}

export function langSwitch(onPick) {
  wire();
  const cur = currentLocale();
  const picked = localeMode();
  const choices = ['auto', ...LOCALES];
  const selected = (id) => (id === 'auto' ? picked === 'auto' : picked === id);
  const menu = h('div', { class: 'lang-menu', role: 'listbox', hidden: true },
    ...choices.map((id) => h('button', {
      type: 'button',
      role: 'option',
      'aria-selected': selected(id) ? 'true' : 'false',
      onClick: () => {
        closeMenus();
        if (!selected(id)) onPick(id);
      },
    }, id === 'auto' ? S.lang.auto : S.lang[id])));
  const button = h('button', {
    type: 'button',
    class: 'lang-current',
    'aria-haspopup': 'listbox',
    'aria-expanded': 'false',
    'aria-label': S.lang.label,
    onClick: (ev) => {
      ev.stopPropagation();
      const open = menu.hidden;
      closeMenus();
      menu.hidden = !open;
      button.setAttribute('aria-expanded', open ? 'true' : 'false');
    },
  }, picked === 'auto' ? S.lang.auto : S.lang[cur]);
  return h('div', { class: 'lang' }, button, menu);
}
