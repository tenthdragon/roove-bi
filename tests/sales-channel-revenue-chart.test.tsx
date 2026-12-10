import React from 'react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { ComposedChart, XAxis, YAxis } from 'recharts';
import { renderRevenueChartSeries, type RevenueChartMode } from '../app/dashboard/sales-channel-analysis/revenue-chart-series';

const seriesOptions = {
  monthLabel: 'December',
  previousMonthLabel: 'November',
  currentMonthShort: 'Des',
  previousMonthShort: 'Nov',
  revenueTarget: 80,
  currentOperationalAverage: 70,
  previousOperationalAverage: 65,
  historicalAverageTotal: 30,
  eventLabels: ['H−1', 'Hari H', 'H+1'],
};

function renderChart(
  mode: RevenueChartMode,
  data: Array<Record<string, number | string>>,
  options = seriesOptions,
) {
  return renderToStaticMarkup(
    <ComposedChart width={640} height={300} data={data}>
      <XAxis dataKey="day" />
      <YAxis />
      {renderRevenueChartSeries(mode, options)}
    </ComposedChart>,
  );
}

function pathColors(html: string, className: string, attribute: 'fill' | 'stroke') {
  const colors = new Set<string>();
  for (const [path] of html.matchAll(/<path\b[^>]*>/g)) {
    if (!path.match(/\bclass="([^"]*)"/)?.[1].split(' ').includes(className)) continue;
    const color = path.match(new RegExp(`\\b${attribute}="([^"]+)"`))?.[1];
    if (color) colors.add(color);
  }
  return [...colors].sort();
}

test('cumulative chart renders actual, projected and previous revenue', () => {
  const html = renderChart('cumulative', [
    { day: 1, actual: 30, projection: 45, previous: 25 },
    { day: 2, actual: 60, projection: 85, previous: 55 },
  ]);

  assert.deepEqual(pathColors(html, 'recharts-area-curve', 'stroke'), ['#3b82f6']);
  assert.deepEqual(pathColors(html, 'recharts-line-curve', 'stroke'), ['#06b6d4', '#8b5cf6']);
  assert.match(html, />Target</);
});

test('operational chart renders bars for both months and their average labels', () => {
  const html = renderChart('operational', [
    { day: 1, operationalCurrent: 70, operationalPrevious: 65 },
    { day: 2, operationalCurrent: 80, operationalPrevious: 75 },
  ]);

  assert.deepEqual(pathColors(html, 'recharts-rectangle', 'fill'), ['#3b82f6', '#8b5cf6']);
  assert.match(html, /Avg Des/);
  assert.match(html, /Avg Nov/);
});

test('commercial chart renders each event day and its spillover for Twin Date and Payday', () => {
  const data = [
    { day: 'Nov', eventDay0: 8, eventDay1: 9, eventDay2: 10, eventDay3: 11, eventDay4: 12 },
    { day: 'Des', eventDay0: 9, eventDay1: 10, eventDay2: 11, eventDay3: 12, eventDay4: 13 },
  ];

  const twin = renderChart('commercial', data);
  assert.deepEqual(pathColors(twin, 'recharts-rectangle', 'fill'), ['#06b6d4', '#2563eb', '#8b5cf6', '#f97316']);
  assert.match(twin, /Avg 6 event/);

  const payday = renderChart('commercial', data, { ...seriesOptions, eventLabels: ['D1', 'D2', 'D3', 'D4'] });
  assert.deepEqual(pathColors(payday, 'recharts-rectangle', 'fill'), ['#06b6d4', '#2563eb', '#8b5cf6', '#f59e0b', '#f97316']);
  assert.match(payday, /Avg 6 event/);
});
