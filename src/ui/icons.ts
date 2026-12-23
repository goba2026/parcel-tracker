// Small, decorative line icons. Labels live in the surrounding HTML, including in the offline shell.
const paths = {
  parcel: 'M3 7 12 2l9 5v10l-9 5-9-5z M3 7l9 5 9-5 M12 12v10 M7.5 4.5l9 5v4',
  settings: 'M9.5 3.8 10 2h4l.5 1.8 2.1 1.3 1.9-.5 2 3.5-1.4 1.4v2.6l1.4 1.4-2 3.5-1.9-.5-2.1 1.3L14 20h-4l-.5-2.2-2.1-1.3-1.9.5-2-3.5 1.4-1.4V9.5L3.5 8.1l2-3.5 1.9.5z M15 11a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  paste: 'M8 5H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2 M9 3h6a1 1 0 0 1 1 1v2a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1 M8.5 12h7m-7 4h5',
  number: 'M5 9h16M3 15h16M10 3 7 21M17 3l-3 18',
  tag: 'M3 4.5A1.5 1.5 0 0 1 4.5 3H12l9 9a1.5 1.5 0 0 1 0 2l-7 7a1.5 1.5 0 0 1-2 0l-9-9z M7.5 7.5h.3v.3h-.3z',
  truck: 'M4 17H2V5h12v12H9m5-9h4l4 5v4h-2m-6 0h1 M9 17.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0 M20 17.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0',
  plus: 'M12 4v16M4 12h16',
  down: 'm6 9 6 6 6-6',
  refresh: 'M20 10a8.25 8.25 0 1 0-.8 6 M20 4v6h-6',
  external: 'M6 18 18 6M7 6h11v11',
  clock: 'M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 1 1 19 0 M12 6.5V12l3.5 2',
  calendar: 'M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2 M7.5 3v4m9-4v4M3 10.5h18',
  pin: 'M19.5 10c0 5.5-7.5 12-7.5 12S4.5 15.5 4.5 10a7.5 7.5 0 0 1 15 0 M14.5 10a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0',
  arrow: 'M21 3 3 11l7.5 2.5L13 21z',
  returned: 'M9 4 3 10l6 6M3 10h11a6 6 0 0 1 6 6v3',
  alert: 'M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 1 1 19 0 M12 7v5.5m0 4v.2',
  delivered: 'M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 1 1 19 0 M7.5 12l3 3 6-6',
  history: 'M3.5 10a8.75 8.75 0 1 1 1.4 7M3.5 4.5V10H9 M12 7v5l3 2',
  lock: 'M6 10h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2 M8 10V7a4 4 0 0 1 8 0v3 M12 14.5v2',
};

export type IconName = keyof typeof paths;

export function icon(name: IconName): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', `icon icon-${name}`);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', paths[name]);
  svg.append(path);
  return svg;
}
