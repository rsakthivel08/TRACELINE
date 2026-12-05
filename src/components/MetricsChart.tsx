import { useState } from 'react';
import type { MetricSeriesPoint } from '../types/incident';

interface MetricsChartProps {
  fileName: string;
  metricKeys: string[];
  points: MetricSeriesPoint[];
}

const SERIES_COLORS = ['#dc2626', '#2563eb', '#d97706', '#16a34a'];

export function MetricsChart({
  fileName,
  metricKeys,
  points,
}: MetricsChartProps) {
  const [selectedKey, setSelectedKey] = useState<string>(metricKeys[0] || '');
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const activeKey = metricKeys.includes(selectedKey)
    ? selectedKey
    : metricKeys[0] || '';

  if (!activeKey || points.length === 0) {
    return null;
  }

  const values = points.map((p) => p.values[activeKey] ?? 0);
  const maxVal = Math.max(...values, 1);
  const minVal = Math.min(...values, 0);
  const range = maxVal - minVal || 1;

  const width = 680;
  const height = 190;
  const padLeft = 52;
  const padRight = 20;
  const padTop = 18;
  const padBottom = 28;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const coords = points.map((p, idx) => {
    const val = p.values[activeKey] ?? 0;
    const x =
      points.length === 1
        ? padLeft + plotW / 2
        : padLeft + (idx / (points.length - 1)) * plotW;
    const y = padTop + plotH - ((val - minVal) / range) * plotH;
    return { x, y, val, label: p.label };
  });

  const polylinePoints = coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
  const areaPoints = `${coords[0].x.toFixed(1)},${padTop + plotH} ${polylinePoints} ${coords[coords.length - 1].x.toFixed(1)},${padTop + plotH}`;

  const peakCoord = coords.reduce(
    (best, curr) => (curr.val > best.val ? curr : best),
    coords[0]
  );
  const colorIdx = Math.max(0, metricKeys.indexOf(activeKey)) % SERIES_COLORS.length;
  const strokeColor = SERIES_COLORS[colorIdx];
  const activeHover = hoveredIdx !== null ? coords[hoveredIdx] : peakCoord;

  return (
    <div className="bg-white border border-slate-200 rounded-lg p-4">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 mb-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">
            Parsed Telemetry Series
          </h3>
          <p className="text-xs text-slate-500 tabular-nums">
            {fileName} · {points.length} samples · Peak {activeKey}:{' '}
            <span className="font-mono font-semibold text-slate-900">
              {peakCoord.val.toLocaleString()}
            </span>{' '}
            at {peakCoord.label}
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md overflow-x-auto">
          {metricKeys.map((key) => (
            <button
              key={key}
              type="button"
              onClick={() => setSelectedKey(key)}
              className={`px-2.5 py-1 text-xs font-mono rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeKey === key
                  ? 'bg-white text-slate-900 font-medium shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {key}
            </button>
          ))}
        </div>
      </div>

      <div className="relative">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="w-full h-48 overflow-visible select-none"
          role="img"
          aria-label={`Time-series chart for ${activeKey}`}
        >
          {[0, 0.5, 1].map((t) => {
            const y = padTop + plotH * (1 - t);
            const labelVal = minVal + range * t;
            return (
              <g key={t}>
                <line
                  x1={padLeft}
                  y1={y}
                  x2={width - padRight}
                  y2={y}
                  stroke="#e2e8f0"
                  strokeDasharray="3 3"
                />
                <text
                  x={padLeft - 8}
                  y={y + 4}
                  textAnchor="end"
                  className="fill-slate-400 text-[10px] font-mono tabular-nums"
                >
                  {labelVal >= 100 ? Math.round(labelVal) : labelVal.toFixed(1)}
                </text>
              </g>
            );
          })}

          <polygon points={areaPoints} fill={strokeColor} fillOpacity={0.08} />
          <polyline
            fill="none"
            stroke={strokeColor}
            strokeWidth={2.2}
            strokeLinejoin="round"
            strokeLinecap="round"
            points={polylinePoints}
          />

          {coords.map((c, idx) => {
            const isSelected = activeHover.label === c.label && activeHover.val === c.val;
            return (
              <g
                key={`${c.label}-${idx}`}
                onMouseEnter={() => setHoveredIdx(idx)}
                onMouseLeave={() => setHoveredIdx(null)}
                className="cursor-crosshair"
              >
                <circle cx={c.x} cy={c.y} r={10} fill="transparent" />
                <circle
                  cx={c.x}
                  cy={c.y}
                  r={isSelected ? 4.5 : 3}
                  fill={isSelected ? strokeColor : '#ffffff'}
                  stroke={strokeColor}
                  strokeWidth={2}
                />
                <text
                  x={c.x}
                  y={height - 6}
                  textAnchor="middle"
                  className="fill-slate-500 text-[10px] font-mono tabular-nums"
                >
                  {c.label}
                </text>
              </g>
            );
          })}
        </svg>

        <div className="mt-2 pt-2 border-t border-slate-100 flex items-center justify-between text-xs text-slate-600 tabular-nums">
          <span>
            Sample: <span className="font-mono text-slate-900">{activeHover.label}</span>
          </span>
          <span>
            {activeKey}:{' '}
            <span className="font-mono font-semibold text-slate-900">
              {activeHover.val}
            </span>
          </span>
        </div>
      </div>
    </div>
  );
}
