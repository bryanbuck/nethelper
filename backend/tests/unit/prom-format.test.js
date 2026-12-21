/**
 * The Prometheus text exposition writer (utils/prom-format.js).
 */
const { formatFamilies, escapeLabelValue, toSeconds, MAX_LABEL_LENGTH } = require('../../src/utils/prom-format');

describe('formatFamilies', () => {
  test('writes HELP, TYPE and one line per sample', () => {
    const text = formatFamilies([
      { name: 'x_up', help: 'Up.', type: 'gauge', samples: [{ labels: { id: 'a' }, value: 1 }, { labels: { id: 'b' }, value: false }] },
      { name: 'x_total', help: 'Count.', type: 'counter', samples: [{ value: 3.5 }] },
    ]);
    expect(text).toBe([
      '# HELP x_up Up.',
      '# TYPE x_up gauge',
      'x_up{id="a"} 1',
      'x_up{id="b"} 0',
      '# HELP x_total Count.',
      '# TYPE x_total counter',
      'x_total 3.5',
      '',
    ].join('\n'));
  });

  test('leaves out missing values and families with no samples, never inventing a 0', () => {
    const text = formatFamilies([
      { name: 'a', help: 'A', samples: [{ value: null }, { value: undefined }, { value: NaN }, { value: Infinity }] },
      { name: 'b', help: 'B', samples: [{ labels: { k: 'v' }, value: null }, { labels: { k: 'w' }, value: 2 }] },
    ]);
    expect(text).not.toMatch(/^# HELP a /m);
    expect(text).toMatch(/^b\{k="w"\} 2$/m);
    expect(text).not.toMatch(/k="v"/);
    expect(formatFamilies([])).toBe('');
  });

  test('escapes label values from devices and drops null labels', () => {
    const text = formatFamilies([{ name: 'n', help: 'line\nbreak \\ ok', samples: [{ labels: { name: 'a"b\\c\nd', skip: null }, value: 1 }] }]);
    expect(text).toContain('# HELP n line\\nbreak \\\\ ok');
    expect(text).toContain('n{name="a\\"b\\\\c\\nd"} 1');
    expect(text).not.toContain('skip');
  });

  test('caps long label values', () => {
    const escaped = escapeLabelValue('x'.repeat(MAX_LABEL_LENGTH + 50));
    expect(escaped).toHaveLength(MAX_LABEL_LENGTH);
    expect(escaped.endsWith('…')).toBe(true);
  });

  test('refuses invalid metric and label names', () => {
    expect(() => formatFamilies([{ name: 'bad-name', help: '', samples: [{ value: 1 }] }])).toThrow(/metric name/);
    expect(() => formatFamilies([{ name: 'ok', help: '', samples: [{ labels: { 'bad-label': 'x' }, value: 1 }] }])).toThrow(/label name/);
  });
});

test('toSeconds', () => {
  expect(toSeconds(new Date('2026-12-19T00:00:00Z'))).toBe(1797638400);
  expect(toSeconds('2026-12-19T00:00:01.500Z')).toBe(1797638401.5);
  expect(toSeconds(null)).toBeNull();
  expect(toSeconds('not a date')).toBeNull();
});
