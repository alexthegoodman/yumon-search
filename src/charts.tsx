import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { fmt } from './api.ts'
import { GROUPS, type Bucket } from './chart-data.ts'

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [w, setW] = useState(600)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setW(Math.max(200, Math.floor(e.contentRect.width))))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, w] as const
}

function niceMax(v: number) {
  if (v <= 4) return 4
  const p = 10 ** Math.floor(Math.log10(v))
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p
  return 10 * p
}

function Tooltip({ x, y, w, children }: { x: number; y: number; w: number; children: ReactNode }) {
  const left = Math.min(Math.max(8, x + 14), w - 190)
  return (
    <div className="tooltip" style={{ left, top: Math.max(0, y - 10) }}>
      {children}
    </div>
  )
}

const PAD = { l: 40, r: 12, t: 10, b: 24 }

export function ThroughputChart({ buckets, height = 200 }: { buckets: Bucket[]; height?: number }) {
  const [ref, w] = useWidth<HTMLDivElement>()
  const [hover, setHover] = useState<number | null>(null)
  const max = niceMax(Math.max(1, ...buckets.map((b) => b.total)))
  const iw = w - PAD.l - PAD.r
  const ih = height - PAD.t - PAD.b
  const slot = buckets.length ? iw / buckets.length : iw
  const bw = Math.max(1, Math.min(18, slot - 2))
  const y = (v: number) => PAD.t + ih - (v / max) * ih
  const ticks = [0, max / 2, max]
  const labelEvery = Math.max(1, Math.ceil(buckets.length / Math.max(2, Math.floor(iw / 80))))
  const hb = hover != null ? buckets[hover] : null

  return (
    <div ref={ref} className="chart" onPointerLeave={() => setHover(null)}>
      <div className="legend">
        {GROUPS.map((g) => (
          <span key={g.key}>
            <i className="key-rect" style={{ background: g.color }} />
            {g.label}
          </span>
        ))}
      </div>
      <svg width={w} height={height} role="img" aria-label="Requests per interval by outcome">
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.l} x2={w - PAD.r} y1={y(t)} y2={y(t)} className={t === 0 ? 'baseline' : 'grid'} />
            <text x={PAD.l - 6} y={y(t) + 4} className="tick" textAnchor="end">
              {fmt.n(t)}
            </text>
          </g>
        ))}
        {buckets.map((b, i) => {
          const x = PAD.l + i * slot + (slot - bw) / 2
          let acc = 0
          const segs = GROUPS.filter((g) => b.counts[g.key]).map((g) => {
            const v = b.counts[g.key]
            const y0 = y(acc)
            acc += v
            const y1 = y(acc)
            return { g, y: y1, h: Math.max(0, y0 - y1) }
          })
          return (
            <g key={b.t} opacity={hover == null || hover === i ? 1 : 0.55}>
              {segs.map((s, j) => (
                <rect
                  key={s.g.key}
                  x={x}
                  y={s.y}
                  width={bw}
                  height={Math.max(0, s.h - (j > 0 ? 2 : 0)) /* 2px surface gap under each upper segment */}
                  rx={j === segs.length - 1 ? Math.min(3, bw / 2) : 0}
                  fill={s.g.color}
                />
              ))}
              {i % labelEvery === 0 && (
                <text x={x + bw / 2} y={height - 6} className="tick" textAnchor="middle">
                  {new Date(b.t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })}
                </text>
              )}
              <rect
                x={PAD.l + i * slot}
                y={PAD.t}
                width={slot}
                height={ih}
                fill="transparent"
                tabIndex={-1}
                onPointerMove={() => setHover(i)}
              />
            </g>
          )
        })}
      </svg>
      {hb && (
        <Tooltip x={PAD.l + (hover! + 0.5) * slot} y={PAD.t} w={w}>
          <div className="tt-title">{fmt.time(hb.t)}</div>
          {GROUPS.map((g) => (
            <div key={g.key} className="tt-row">
              <i className="key-line" style={{ background: g.color }} />
              <b>{fmt.n(hb.counts[g.key] ?? 0)}</b> {g.label}
            </div>
          ))}
        </Tooltip>
      )}
    </div>
  )
}

export function LatencyChart({ buckets, height = 160 }: { buckets: Bucket[]; height?: number }) {
  const [ref, w] = useWidth<HTMLDivElement>()
  const [hover, setHover] = useState<number | null>(null)
  const pts = buckets.map((b, i) => ({ i, ms: b.ms }))
  const max = niceMax(Math.max(100, ...pts.map((p) => p.ms ?? 0)))
  const iw = w - PAD.l - PAD.r
  const ih = height - PAD.t - PAD.b
  const x = (i: number) => PAD.l + (buckets.length <= 1 ? iw / 2 : (i / (buckets.length - 1)) * iw)
  const y = (v: number) => PAD.t + ih - (v / max) * ih
  // Break the line where a bucket had no timed requests.
  const path = useMemo(() => {
    let d = ''
    let pen = false
    for (const p of pts) {
      if (p.ms == null) {
        pen = false
        continue
      }
      d += `${pen ? 'L' : 'M'}${x(p.i).toFixed(1)},${y(p.ms).toFixed(1)}`
      pen = true
    }
    return d
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [buckets, w, max])
  const hb = hover != null ? buckets[hover] : null

  return (
    <div
      ref={ref}
      className="chart"
      onPointerLeave={() => setHover(null)}
      onPointerMove={(e) => {
        const r = (e.currentTarget as HTMLDivElement).getBoundingClientRect()
        const rel = (e.clientX - r.left - PAD.l) / iw
        setHover(Math.min(buckets.length - 1, Math.max(0, Math.round(rel * (buckets.length - 1)))))
      }}
    >
      <svg width={w} height={height} role="img" aria-label="Average response time">
        {[0, max / 2, max].map((t) => (
          <g key={t}>
            <line x1={PAD.l} x2={w - PAD.r} y1={y(t)} y2={y(t)} className={t === 0 ? 'baseline' : 'grid'} />
            <text x={PAD.l - 6} y={y(t) + 4} className="tick" textAnchor="end">
              {fmt.ms(t)}
            </text>
          </g>
        ))}
        <path d={path} fill="none" stroke="var(--series-1)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        {pts.map(
          (p) =>
            p.ms != null &&
            // Dots on short ranges, on hover, and wherever a point has no neighbour to draw a line to.
            (buckets.length < 40 || hover === p.i || (pts[p.i - 1]?.ms == null && pts[p.i + 1]?.ms == null)) && (
              <circle key={p.i} cx={x(p.i)} cy={y(p.ms)} r={hover === p.i ? 4.5 : 3} fill="var(--series-1)" stroke="var(--surface-1)" strokeWidth={2} />
            ),
        )}
        {hb && <line x1={x(hover!)} x2={x(hover!)} y1={PAD.t} y2={PAD.t + ih} className="crosshair" />}
      </svg>
      {hb && (
        <Tooltip x={x(hover!)} y={PAD.t} w={w}>
          <div className="tt-title">{fmt.time(hb.t)}</div>
          <div className="tt-row">
            <i className="key-line" style={{ background: 'var(--series-1)' }} />
            <b>{hb.ms == null ? 'no requests' : fmt.ms(hb.ms)}</b> avg response
          </div>
        </Tooltip>
      )}
    </div>
  )
}

/** Single-series horizontal bars with direct value labels. */
export function HBars({ rows, unit = '' }: { rows: { label: string; value: number }[]; unit?: string }) {
  const max = Math.max(1, ...rows.map((r) => r.value))
  if (!rows.length) return <p className="muted small">No requests in this window.</p>
  return (
    <div className="hbars" role="table">
      {rows.map((r) => (
        <div key={r.label} className="hbar" role="row" title={`${r.label}: ${fmt.n(r.value)}${unit}`}>
          <span className="hbar-label" role="cell">
            {r.label}
          </span>
          <span className="hbar-track" role="cell">
            <span className="hbar-fill" style={{ width: `${(r.value / max) * 100}%` }} />
          </span>
          <span className="hbar-value" role="cell">
            {fmt.n(r.value)}
            {unit}
          </span>
        </div>
      ))}
    </div>
  )
}
