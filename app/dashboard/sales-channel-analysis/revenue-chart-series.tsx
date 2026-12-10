import React from 'react';
import { Area, Bar, Line, ReferenceLine } from 'recharts';
import { fmtCompact } from '@/lib/utils';

export type RevenueChartMode = 'cumulative' | 'operational' | 'commercial';

type RevenueChartSeriesOptions = {
  monthLabel: string;
  previousMonthLabel: string;
  currentMonthShort: string;
  previousMonthShort: string;
  revenueTarget: number;
  currentOperationalAverage: number;
  previousOperationalAverage: number;
  historicalAverageTotal: number;
  eventLabels: readonly string[];
};

function AverageLineLabel({ viewBox, label, value, color }: {
  viewBox?: { x?: number; y?: number; width?: number };
  label: string;
  value: number;
  color: string;
}) {
  const width = 150;
  const height = 18;
  const x = Math.max(Number(viewBox?.x || 0) + 4, Number(viewBox?.x || 0) + Number(viewBox?.width || 0) - width - 4);
  const y = Number(viewBox?.y || 0) - height / 2;
  return (
    <g>
      <rect x={x} y={y} width={width} height={height} rx={3} fill="rgba(3,7,18,0.62)" />
      <line x1={x + 7} y1={y + 9} x2={x + 19} y2={y + 9} stroke={color} strokeWidth={2} strokeDasharray="4 3" />
      <text x={x + 25} y={y + 12.5} fill="#d1d5db" fontSize={8.5} fontWeight={650}>
        {label} · Rp {fmtCompact(value)}
      </text>
    </g>
  );
}

export function renderRevenueChartSeries(mode: RevenueChartMode, options: RevenueChartSeriesOptions) {
  const { monthLabel, previousMonthLabel } = options;
  // Recharts discovers series from the chart's JSX children. Return the
  // elements directly so it can walk each Fragment and find its series.
  switch (mode) {
    case 'cumulative':
      return (
        <>
          {options.revenueTarget > 0 && (
            <ReferenceLine y={options.revenueTarget} stroke="#f59e0b" strokeDasharray="4 4" label={{ value:'Target', fill:'var(--tone-amber)', fontSize:9, position:'insideTopRight' }} />
          )}
          <Area type="monotone" dataKey="actual" name={monthLabel + ' aktual'} stroke="#3b82f6" strokeWidth={2.5} fill="url(#actualRevenueFill)" connectNulls={false} />
          <Line type="monotone" dataKey="projection" name={monthLabel + ' prediksi'} stroke="#06b6d4" strokeWidth={2.2} strokeDasharray="7 5" dot={false} connectNulls={false} />
          <Line type="monotone" dataKey="previous" name={previousMonthLabel} stroke="#8b5cf6" strokeWidth={2} dot={false} />
        </>
      );
    case 'operational':
      return (
        <>
          <Bar dataKey="operationalCurrent" name={monthLabel} fill="#3b82f6" radius={[4, 4, 0, 0]} maxBarSize={24} />
          <Bar dataKey="operationalPrevious" name={previousMonthLabel} fill="#8b5cf6" radius={[4, 4, 0, 0]} maxBarSize={24} />
          <ReferenceLine
            y={options.currentOperationalAverage}
            stroke="#3b82f6"
            strokeWidth={1.25}
            strokeDasharray="6 4"
            label={<AverageLineLabel label={`Avg ${options.currentMonthShort}`} value={options.currentOperationalAverage} color="#3b82f6" />}
          />
          <ReferenceLine
            y={options.previousOperationalAverage}
            stroke="#8b5cf6"
            strokeWidth={1.25}
            strokeDasharray="6 4"
            label={<AverageLineLabel label={`Avg ${options.previousMonthShort}`} value={options.previousOperationalAverage} color="#8b5cf6" />}
          />
        </>
      );
    case 'commercial':
      return (
        <>
          <ReferenceLine
            y={options.historicalAverageTotal}
            stroke="#f59e0b"
            strokeWidth={2}
            strokeDasharray="6 4"
            label={{ value:`Avg 6 event · Rp ${fmtCompact(options.historicalAverageTotal)}`, fill:'var(--tone-amber)', fontSize:9, position:'insideTopRight' }}
          />
          {[...options.eventLabels, 'Spillover ≤12'].map((label, index) => (
            <Bar
              key={label}
              dataKey={`eventDay${index}`}
              name={label}
              stackId="commercial-event"
              fill={['#2563eb', '#06b6d4', '#8b5cf6', '#f97316', '#f59e0b'][index]}
              radius={index === options.eventLabels.length ? [4, 4, 0, 0] : [0, 0, 0, 0]}
              maxBarSize={62}
            />
          ))}
        </>
      );
  }
}
