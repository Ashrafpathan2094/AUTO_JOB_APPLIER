// A 64 by 20 polyline of a series, with its last point marked. It stands for numbers the card already states, so its label is a
// short sentence about the shape.

import { svg } from '../dom.js';
import { number } from '../format.js';

export function sparkline(values, { width = 64, height = 20, label = 'Trend' } = {}) {
  const points = values.length > 0 ? values : [0];
  const low = Math.min(...points);
  const high = Math.max(...points);
  const pad = 2;
  const x = (index) => (points.length === 1 ? width - pad : pad + (index / (points.length - 1)) * (width - pad * 2));
  const y = (value) => {
    if (high === low) return high === 0 ? height - pad : height / 2;
    return height - pad - ((value - low) / (high - low)) * (height - pad * 2);
  };
  const path = points.length === 1 ? [`${pad},${y(points[0])}`, `${width - pad},${y(points[0])}`] : points.map((value, index) => `${x(index).toFixed(1)},${y(value).toFixed(1)}`);
  const last = points.length - 1;
  const sentence = high === 0 ? `${label}: nothing in the period` : `${label}: from ${number(points[0])} to ${number(points[last])}, peak ${number(high)}`;
  return svg(
    'svg',
    { class: 'spark', viewBox: `0 0 ${width} ${height}`, width, height, role: 'img', 'aria-label': sentence },
    [svg('polyline', { class: 'spark__line', points: path.join(' ') }), svg('circle', { class: 'spark__dot', cx: x(last), cy: y(points[last]), r: 2 })],
  );
}
