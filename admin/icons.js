const paths = {
  pages: 'M6 3h8l5 5v13H6z M14 3v6h5 M10 13h5m-5 4h4',
  post: 'M4 20l5-1L21 7l-4-4L5 15z M14 6l4 4 M14 20h6',
  media: 'M3 4h18v16H3z M3 17l6-6 4 4 3-3 5 5 M16 8a1 1 0 1 1 0 .1',
  inbox: 'M3 13l4-9h10l4 9v7H3z M3 13h5l1 3h6l1-3h5',
  menu: 'M8 6h13M8 12h13M8 18h13 M3 6h.5 M3 12h.5 M3 18h.5',
  settings: 'M3 7h3m5 0h10M3 17h10m5 0h3 M11 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0 M18 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0',
  users: 'M2 20v-1a6 5 0 0 1 12 0v1 M12 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0 M16 4a3.5 3.5 0 0 1 0 7m1 3q5 1 5 6',
  layers: 'M2 8l10-5 10 5-10 5z M2 12l10 5 10-5 M2 16l10 5 10-5',
  form: 'M5 5h14v16H5z M9 3h6v4H9z M9 12h6m-6 4h4',
  tag: 'M3 3h9l9 9-9 9-9-9z M8 8h.1',
  redirect: 'M4 19v-5q0-6 6-6h10m-5-5 5 5-5 5',
  trash: 'M3 6h18 M9 6V3h6v3 M6 6l1 15h10l1-15 M10 10v7m4-7v7',
  account: 'M4 21a8 7 0 0 1 16 0M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
  panel: 'M3 4h18v16H3z M9 4v16',
  eye: 'M2 12Q12 -3 22 12Q12 27 2 12 M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  desktop: 'M2 4h20v13H2z M12 17v4 M8 21h8',
  mobile: 'M6 3q0-1 1-1h10q1 0 1 1v18q0 1-1 1H7q-1 0-1-1zM11 18h2',
  undo: 'M9 5L3 11l6 6 M3 11h11a6 6 0 0 1 6 6v1',
  redo: 'M15 5l6 6-6 6 M21 11H10a6 6 0 0 0-6 6v1',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6',
  check: 'M4 12l5 5L20 6',
  tool: 'M4 4h7v7H4z M13 4h7v7h-7z M4 13h7v7H4z M16.5 13v7M13 16.5h7',
  help: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M9 9a3 3 0 1 1 5 2.3Q12 12.5 12 14 M12 17h.01',
};

// A name there is no drawing for (a theme's tool may name one) gets the general sign of a tool.
export function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 've-symbol');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', Object.hasOwn(paths, name) ? paths[name] : paths.tool);
  svg.append(path);
  return svg;
}
