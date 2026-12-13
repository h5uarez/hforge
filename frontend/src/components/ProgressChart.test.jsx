import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import ProgressChart, { sanitizeChartPoints } from './ProgressChart.jsx'

describe('ProgressChart point sanitization', () => {
  it('keeps finite chart points and removes invalid geometry before rendering', () => {
    const valid = { t: 1000, y: 80, m: 0.5 }

    expect(sanitizeChartPoints([
      valid,
      { t: undefined, y: 90 },
      { t: 2000, y: NaN },
      { t: 3000, y: 100, m: Infinity },
      null,
    ])).toEqual([
      valid,
      { t: 3000, y: 100, m: null },
    ])
    expect(sanitizeChartPoints(undefined)).toEqual([])
  })

  it('keeps the most recent measurement and delta outside the plot', () => {
    const markup = renderToStaticMarkup(<ProgressChart unit="kg" points={[
      { t: 20, y: 120, d: '2026-01-03' },
      { t: 10, y: 115, d: '2026-01-01' },
    ]} />)
    expect(markup).toContain('120 kg')
    expect(markup).toContain('+5 kg')
    expect(markup).toContain('aria-valuenow="2"')
    expect(markup).toContain('aria-valuetext="2026-01-03, 120 kg"')
  })

  it('shows one point without drawing an artificial trend', () => {
    const markup = renderToStaticMarkup(<ProgressChart points={[{ t: 0, y: 100 }]} />)
    expect(markup).not.toContain('polyline')
    expect(markup).not.toContain('polygon')
    expect(markup).toContain('circle')
  })

  it('does not render invalid SVG coordinates when a caller supplies a bad point', () => {
    const markup = renderToStaticMarkup(<ProgressChart points={[{ t: undefined, y: 90 }, { t: 1000, y: 80 }]} />)

    expect(markup).not.toMatch(/NaN|undefined/)
  })
})
