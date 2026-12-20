// Small DOM helpers. Text always goes in as text nodes, so names from other peers cannot inject HTML.

/** h('button', { class: 'primary', onclick }, 'Roll') */
export function h(tag, props = {}, ...children) {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue;
    if (key.startsWith('on')) element.addEventListener(key.slice(2), value);
    else if (key === 'style') for (const [name, v] of Object.entries(value)) element.style.setProperty(name, v);
    else element.setAttribute(key, value === true ? '' : value);
  }
  element.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
  return element;
}

const TOAST_MS = 4000;

export function toast(message) {
  const item = h('div', { class: 'toast' }, message);
  document.querySelector('#toasts').append(item);
  setTimeout(() => item.remove(), TOAST_MS);
}
