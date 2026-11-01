export function ExecutionTrendChart({ points }) {
  const width = 600
  const height = 190
  const left = 28
  const right = 590
  const top = 14
  const baseline = 148
  const max = Math.max(1, ...points.map((point) => point.total_executions || 0))
  const xAt = (index) =>
    left +
    (points.length < 2 ? 0 : (index / (points.length - 1)) * (right - left))
  const yAt = (value) => baseline - ((value || 0) / max) * (baseline - top)
  const completedPoints = points.map(
    (point, index) => `${xAt(index)},${yAt(point.completed_executions)}`,
  )
  const failedPoints = points.map(
    (point, index) => `${xAt(index)},${yAt(point.failed_executions)}`,
  )
  const area = `M ${left},${baseline} L ${completedPoints.join(' L ')} L ${right},${baseline} Z`

  return (
    <div className="execution-chart">
      <div className="execution-chart-legend">
        <span>
          <i className="legend-failed" /> Failed
        </span>
        <span>
          <i className="legend-success" /> Success
        </span>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label="Daily successful and failed workflow executions"
      >
        {[0, 1, 2, 3].map((line) => {
          const y = top + ((baseline - top) / 3) * line
          return (
            <line
              key={line}
              x1={left}
              x2={right}
              y1={y}
              y2={y}
              className="chart-grid-line"
            />
          )
        })}
        <path d={area} className="chart-success-area" />
        <polyline
          points={completedPoints.join(' ')}
          className="chart-success-line"
        />
        <polyline
          points={failedPoints.join(' ')}
          className="chart-failed-line"
        />
        {points.map(
          (point, index) =>
            index % Math.max(1, Math.ceil(points.length / 7)) === 0 && (
              <text
                key={point.bucket_start}
                x={xAt(index)}
                y={height - 10}
                className="chart-date-label"
                textAnchor="middle"
              >
                {new Date(point.bucket_start).toLocaleDateString(undefined, {
                  month: 'short',
                  day: 'numeric',
                })}
              </text>
            ),
        )}
      </svg>
    </div>
  )
}
