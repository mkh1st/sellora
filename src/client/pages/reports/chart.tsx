import type { ReportSummaryRow } from '../../../shared/reports'
import { formatDecimalPaisa } from '../../../shared/reports'

export function SummaryBarChart({
  rows,
  title,
  salesLabel,
  expensesLabel,
}: {
  rows: ReportSummaryRow[]
  title: string
  salesLabel: string
  expensesLabel: string
}) {
  const shown = rows.slice(-12)
  if (!shown.length) return null

  const maxVal = Math.max(1, ...shown.flatMap(r => [r.salesTotal, r.expensesTotal]))
  const chartHeight = 148
  const topPad = 14
  const bottomPad = 28
  const plotHeight = chartHeight - topPad - bottomPad
  const groupWidth = Math.max(44, Math.floor(600 / shown.length))
  const width = Math.max(320, shown.length * groupWidth)
  const barWidth = Math.max(10, Math.min(20, Math.floor(groupWidth * 0.3)))

  return <figure class="rep-chart-box">
    <figcaption class="rep-chart-legend">
      <span><i class="rep-dot rep-dot-sales" aria-hidden="true" />{salesLabel}</span>
      <span><i class="rep-dot rep-dot-exp" aria-hidden="true" />{expensesLabel}</span>
    </figcaption>
    <svg
      class="rep-chart-svg"
      role="img"
      aria-label={title}
      viewBox={`0 0 ${width} ${chartHeight}`}
      preserveAspectRatio="xMidYMid meet"
    >
      <line x1="0" y1={topPad + plotHeight} x2={width} y2={topPad + plotHeight} class="rep-axis" />
      {shown.map((row, index) => {
        const xCenter = index * groupWidth + groupWidth / 2
        const salesH = Math.max(row.salesTotal > 0 ? 3 : 0, Math.round((row.salesTotal / maxVal) * plotHeight))
        const expH = Math.max(row.expensesTotal > 0 ? 3 : 0, Math.round((row.expensesTotal / maxVal) * plotHeight))
        const label = row.bucket.length === 10 ? row.bucket.slice(5) : row.bucket
        return <g key={row.bucket}>
          <rect
            x={xCenter - barWidth - 2}
            y={topPad + plotHeight - salesH}
            width={barWidth}
            height={salesH}
            rx="3"
            class="rep-bar-sales"
          >
            <title>{`${row.bucket} ${salesLabel}: ৳${formatDecimalPaisa(row.salesTotal)}`}</title>
          </rect>
          <rect
            x={xCenter + 2}
            y={topPad + plotHeight - expH}
            width={barWidth}
            height={expH}
            rx="3"
            class="rep-bar-exp"
          >
            <title>{`${row.bucket} ${expensesLabel}: ৳${formatDecimalPaisa(row.expensesTotal)}`}</title>
          </rect>
          <text x={xCenter} y={chartHeight - 8} text-anchor="middle" class="rep-chart-label">{label}</text>
        </g>
      })}
    </svg>
  </figure>
}
