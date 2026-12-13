import { useId, useRef, useState } from 'react'
import { fmtNum, fmtDate, isoOf } from '../lib/format.js'
import { t, dateLocale } from '../lib/i18n.js'

const W = 340

export function sanitizeChartPoints(points) {
  return (Array.isArray(points) ? points : [])
    .filter(p => p && Number.isFinite(p.t) && Number.isFinite(p.y))
    .map(p => ({ ...p, m: Number.isFinite(p.m) ? p.m : null }))
    .sort((a, b) => a.t - b.t)
}

export default function LineChart({ points, h = 150, unit = '', color = 'var(--chart-series)', axes = true, goal = null, invert = false, compact = false }) {
  const svgRef = useRef(null)
  const gid = useId()
  const [index, setIndex] = useState(null)
  const pts = sanitizeChartPoints(points)
  if (!pts.length) return <div className="empty small">{t('No data yet')}</div>
  const left = axes ? 42 : 8, right = W - 12, bottom = h - (axes ? 24 : 8)
  const last = pts.at(-1), start = pts[0].t, end = last.t
  const ys = pts.map(p => p.y)
  if (Number.isFinite(goal)) ys.push(goal)
  const low = Math.min(...ys), high = Math.max(...ys)
  // Give small changes some context, especially with rounded load estimates.
  const pad = Math.max(0.5, (high - low) * 0.12, Math.abs(high) * 0.015 - (high - low) / 2)
  const min = low >= 0 ? Math.max(0, low - pad) : low - pad, max = high + pad
  const X = time => left + (end === start ? 0.5 : (time - start) / (end - start)) * (right - left)
  const Y = y => 12 + (invert ? y - min : max - y) / (max - min) * (bottom - 12)
  const grid = []
  if (axes) {
    const raw = (max - min) / 4
    const base = 10 ** Math.floor(Math.log10(raw))
    const step = Math.max(0.1, ((raw < 1 ? [1, 2, 5, 10] : [1, 2, 2.5, 5, 10]).find(m => raw <= m * base) || 10) * base)
    for (let i = 0; i < 6; i++) {
      const v = (Math.ceil(min / step) + i) * step
      if (v > max + 1e-9) break
      grid.push(<g key={i}>
        <line x1={left} y1={Y(v)} x2={right} y2={Y(v)} stroke="var(--sep-op)" strokeDasharray="2 4" />
        <text x={left - 6} y={Y(v) + 4} textAnchor="end" fontSize="11" fill="var(--label-2)">{fmtNum(v)}</text>
      </g>)
    }
    const dated = time => new Date(time).toLocaleDateString(dateLocale(),
      end - start >= 300 * 86400000 ? { month: 'short', year: '2-digit' } : { day: 'numeric', month: 'short' })
    const labels = [...new Set([dated(start), dated((start + end) / 2), dated(end)])]
    labels.forEach((label, i) => {
      const f = labels.length === 1 ? 0.5 : i / (labels.length - 1)
      grid.push(<text key={label} x={left + f * (right - left)} y={h - 6}
        textAnchor={f === 0 ? 'start' : f === 1 ? 'end' : 'middle'}
        fontSize="11" fill="var(--label-2)">{label}</text>)
    })
  }
  const poly = pts.map(p => X(p.t).toFixed(1) + ',' + Y(p.y).toFixed(1)).join(' ')
  const active = Math.min(index ?? pts.length - 1, pts.length - 1)
  const point = pts[active]
  const day = point.d || isoOf(new Date(point.t))
  const value = fmtNum(point.y) + (unit ? ' ' + unit : '')
  const delta = active > 0 ? Math.round((point.y - pts[active - 1].y) * 10) / 10 : null
  const onMove = e => {
    const c = e.touches ? e.touches[0] : e
    if (!c || !svgRef.current) return
    const r = svgRef.current.getBoundingClientRect()
    const vx = (c.clientX - r.left) / (r.width || W) * W
    const vy = (c.clientY - r.top) / (r.height || h) * h
    let best = 0
    pts.forEach((p, i) => {
      const dx = Math.abs(X(p.t) - vx), prev = Math.abs(X(pts[best].t) - vx)
      if (dx < prev || (dx === prev && Math.abs(Y(p.y) - vy) < Math.abs(Y(pts[best].y) - vy))) best = i
    })
    setIndex(best)
  }
  const onKey = e => {
    const next = { ArrowLeft: active - 1, ArrowRight: active + 1, Home: 0, End: pts.length - 1 }
    if (e.key === 'Escape') setIndex(null)
    if (!Object.hasOwn(next, e.key)) return
    e.preventDefault()
    setIndex(Math.max(0, Math.min(pts.length - 1, next[e.key])))
  }
  return <div className="chart-i">
    {compact && index != null && <span className="chart-chip small tnum">{fmtDate(day)} · {value}</span>}
    {axes && !compact && <div className="chart-reading tnum">
      <div><b>{value}</b><span>{fmtDate(day)} · {day.slice(0, 4)}</span></div>
      <div>{delta != null && <span>{delta > 0 ? '+' : ''}{fmtNum(delta)} {unit} {t('vs previous')}</span>}
        {point.note && <span>{point.note}</span>}</div>
    </div>}
    <svg ref={svgRef} role="slider" aria-label={t('Session on chart')} tabIndex={0}
      aria-valuemin={1} aria-valuemax={pts.length} aria-valuenow={active + 1}
      aria-valuetext={[day, value, point.note].filter(Boolean).join(', ')}
      onBlur={() => setIndex(null)} onKeyDown={onKey} onMouseMove={onMove} onMouseDown={onMove} onMouseLeave={() => setIndex(null)}
      onTouchStart={onMove} onTouchMove={onMove} onTouchCancel={() => setIndex(null)}
      viewBox={'0 0 ' + W + ' ' + h} preserveAspectRatio="none" style={{ aspectRatio: W / h }}>
      <defs><linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor={color} stopOpacity=".16" />
        <stop offset="1" stopColor={color} stopOpacity="0" />
      </linearGradient></defs>
      {grid}
      {Number.isFinite(goal) && <>
        <line x1={left} y1={Y(goal)} x2={right} y2={Y(goal)} stroke="var(--yellow)" strokeWidth="1.6" strokeDasharray="7 4" />
        <text x={right - 2} y={Y(goal) - 5} textAnchor="end" fontSize="11" fill="var(--yellow)">{fmtNum(goal)}</text>
      </>}
      {pts.length > 1 && <>
        <polygon points={left + ',' + bottom + ' ' + poly + ' ' + right + ',' + bottom} fill={'url(#' + gid + ')'} />
        <polyline points={poly} fill="none" stroke={color} strokeWidth="2.2" strokeLinejoin="round" strokeLinecap="round" />
      </>}
      {pts.length <= 18 && pts.map((p, i) => i !== active &&
        <circle key={i} cx={X(p.t)} cy={Y(p.y)} r="3" fill={color} stroke="var(--bg)" strokeWidth="1" />)}
      {index != null && <line x1={X(point.t)} x2={X(point.t)} y1={12} y2={bottom} stroke="var(--label-3)" strokeDasharray="3 3" />}
      <circle cx={X(point.t)} cy={Y(point.y)} r="5" fill={color} stroke="var(--bg)" strokeWidth="2" />
    </svg>
  </div>
}
