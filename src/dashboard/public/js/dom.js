// DOM helpers. Page data reaches the document only as text nodes, textContent, and a few plain attributes (href for https
// addresses, title, aria-*, data-*), and sizes are set through the CSSOM. Nothing here parses markup, so nothing in the data can
// become markup.

import { ICONS } from './icons.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

// Set as properties, not attributes: an attribute only gives the initial value of these, or does not track their state.
const PROPERTIES = new Set(['value', 'checked', 'selected', 'disabled', 'hidden', 'open', 'readOnly', 'indeterminate', 'multiple', 'required']);

function classNameOf(value) {
  if (Array.isArray(value)) return value.filter(Boolean).join(' ');
  return value === undefined || value === null || value === false ? '' : String(value);
}

function applyStyle(node, style) {
  for (const [name, value] of Object.entries(style)) {
    if (value === undefined || value === null) continue;
    if (name.startsWith('--')) node.style.setProperty(name, String(value));
    else node.style[name] = value;
  }
}

function appendChildren(node, children) {
  for (const child of children) {
    if (child === undefined || child === null || child === false || child === true) continue;
    if (Array.isArray(child)) appendChildren(node, child);
    else if (child instanceof Node) node.append(child);
    else node.append(document.createTextNode(String(child)));
  }
}

function decorate(node, attrs, children) {
  for (const [name, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (name === 'class' || name === 'className') {
      const className = classNameOf(value);
      if (className) node.setAttribute('class', className);
    } else if (name === 'text') {
      node.textContent = String(value);
    } else if (name === 'dataset') {
      for (const [key, datum] of Object.entries(value)) if (datum !== undefined && datum !== null) node.dataset[key] = String(datum);
    } else if (name === 'style') {
      applyStyle(node, value);
    } else if (name === 'on') {
      for (const [type, handler] of Object.entries(value)) node.addEventListener(type, handler);
    } else if (PROPERTIES.has(name)) {
      node[name] = value;
    } else if (value === true) {
      node.setAttribute(name, '');
    } else {
      node.setAttribute(name, String(value));
    }
  }
  appendChildren(node, children);
  return node;
}

function isAttrs(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Node);
}

/**
 * Makes an element. `attrs` takes `class` (a string or a list), `text`, `dataset`, `style` (an object, set through the CSSOM),
 * `on` (an object of event listeners), and plain attributes. Children may be nodes, strings, numbers, or lists of them; null,
 * undefined, and false are skipped.
 */
export function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  if (isAttrs(attrs)) return decorate(node, attrs, children);
  return decorate(node, {}, [attrs, ...children]);
}

/** Makes an SVG element in the SVG namespace; the arguments are those of `el`. */
export function svg(tag, attrs, ...children) {
  const node = document.createElementNS(SVG_NS, tag);
  if (isAttrs(attrs)) return decorate(node, attrs, children);
  return decorate(node, {}, [attrs, ...children]);
}

/** A 16px inline icon in the current text colour, hidden from assistive technology. */
export function icon(name, { size = 16, className } = {}) {
  const paths = ICONS[name] ?? ICONS.info;
  return svg(
    'svg',
    {
      class: ['icon', `icon--${name}`, className],
      viewBox: '0 0 16 16',
      width: size,
      height: size,
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': 1.5,
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'aria-hidden': 'true',
      focusable: 'false',
    },
    paths.map((d) => svg('path', { d })),
  );
}

/** Empties a node. */
export function clear(node) {
  node.replaceChildren();
  return node;
}

/** Text that only assistive technology reads. */
export function srOnly(text) {
  return el('span', { class: 'sr-only', text });
}

let counter = 0;
/** A fresh id for pairing a label with a control. */
export function uid(prefix = 'id') {
  counter += 1;
  return `${prefix}-${counter}`;
}

/** True for an https address, the only kind of address the page links to. */
export function isHttps(url) {
  if (typeof url !== 'string' || !/^https:\/\//i.test(url)) return false;
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
}

/** A link that opens an https address in a new tab, or the children as plain text when the address is not https. */
export function externalLink(url, children, attrs = {}) {
  if (!isHttps(url)) return el('span', { class: attrs.class }, children);
  return el('a', { ...attrs, href: url, target: '_blank', rel: 'noopener noreferrer' }, children);
}

/** True when a keyboard event comes from a place the person is typing in. */
export function isTypingTarget(target) {
  if (!(target instanceof Element)) return false;
  return target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]') !== null;
}

const FOCUSABLE =
  'a[href], button:not(:disabled), input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

/** The elements inside a container that Tab can reach, in order. */
export function focusableIn(container) {
  return [...container.querySelectorAll(FOCUSABLE)].filter((node) => !node.hidden && node.getClientRects().length > 0);
}

/** Replaces the contents of a container with `content`: a node, a string, or a list of them (null and false are skipped). */
export function fill(container, content) {
  container.replaceChildren();
  appendChildren(container, [content]);
  return container;
}

/**
 * Runs `render`, which rebuilds what is inside `container`, and puts keyboard focus back on the element in the same place, so a page
 * that brings itself up to date does not drop a keyboard user onto the page body.
 */
export function keepFocus(container, render, { fallback } = {}) {
  const active = document.activeElement;
  const index = active instanceof HTMLElement && container.contains(active) ? focusableIn(container).indexOf(active) : -1;
  render();
  if (index < 0) return;
  const stops = focusableIn(container);
  // The same place, or the last one when there are fewer now (a Next button that is disabled on the last page); `fallback` when none are left.
  if (stops.length > 0) stops[Math.min(index, stops.length - 1)].focus({ preventScroll: true });
  else fallback?.();
}
