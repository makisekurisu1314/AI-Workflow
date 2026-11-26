const cronRanges = [
  [0, 59],
  [0, 23],
  [1, 31],
  [1, 12],
  [1, 7],
]

function parseCronField(value, [minimum, maximum]) {
  const allowed = new Set()
  for (const part of value.split(',')) {
    const slashParts = part.split('/')
    if (slashParts.length > 2) return null
    const [rangePart, stepPart] = slashParts
    const step = stepPart === undefined ? 1 : Number(stepPart)
    if (!Number.isInteger(step) || step < 1 || step > maximum) return null
    let start = minimum
    let end = maximum
    if (rangePart !== '*') {
      const range = rangePart.split('-').map(Number)
      if (
        range.length > 2 ||
        range.some((number) => !Number.isInteger(number))
      )
        return null
      start = range[0]
      end = range[1] ?? (stepPart === undefined ? start : maximum)
    }
    if (start < minimum || end > maximum || start > end) return null
    for (let current = start; current <= end; current += step)
      allowed.add(current)
  }
  return allowed.size ? allowed : null
}

function cronDescription(fields, allowed) {
  const minute = fields[0]
  const hour = fields[1]
  const day = fields[2]
  const month = fields[3]
  const weekday = fields[4]
  const everyDay = day === '*' && month === '*' && weekday === '*'
  const weekdays = weekday === '*' ? [] : [...allowed[4]]
  const timeLabel =
    minute.size === 1 && hour.size === 1
      ? new Intl.DateTimeFormat(undefined, {
          hour: 'numeric',
          minute: '2-digit',
          hour12: true,
          timeZone: 'UTC',
        }).format(new Date(Date.UTC(2020, 0, 1, [...hour][0], [...minute][0])))
      : null

  if (
    minute.size === 1 &&
    hour.size === 24 &&
    day === '*' &&
    month === '*' &&
    weekday === '*'
  )
    return 'Runs every minute.'
  if (minute.size === 1 && hour.size === 24 && everyDay)
    return `Runs every hour at minute ${String([...minute][0]).padStart(2, '0')}.`
  if (timeLabel && everyDay) return `Runs every day at ${timeLabel}.`
  if (timeLabel && day === '*' && month === '*' && weekdays.length) {
    const labels = weekdays.map((number) =>
      new Intl.DateTimeFormat(undefined, {
        weekday: 'long',
        timeZone: 'UTC',
      }).format(new Date(Date.UTC(2020, 0, number + 4))),
    )
    return `Runs every ${labels.join(', ')} at ${timeLabel}.`
  }
  return 'Runs when the selected minute, hour, date, month, and weekday fields match.'
}

export function getSchedulePreview(expression, timezone, now = new Date()) {
  const fields = String(expression || '').trim().split(/\s+/)
  if (fields.length !== 5)
    return { error: 'Enter all five schedule fields to preview run times.' }
  const allowed = fields.map((field, index) =>
    parseCronField(field, cronRanges[index]),
  )
  if (allowed.some((field) => field === null))
    return { error: 'This schedule is invalid or uses unsupported field values.' }

  let formatter
  let outputFormatter
  try {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      hourCycle: 'h23',
    })
    outputFormatter = new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })
  } catch {
    return { error: 'Enter a valid IANA time zone to preview run times.' }
  }

  const start = new Date(now)
  start.setUTCSeconds(0, 0)
  start.setUTCMinutes(start.getUTCMinutes() + 1)
  const end = start.getTime() + 366 * 24 * 60 * 60 * 1000
  const nextRuns = []
  const allWeekdays = fields[4] === '*'

  for (let timestamp = start.getTime(); timestamp <= end; timestamp += 60000) {
    const instant = new Date(timestamp)
    const local = Object.fromEntries(
      formatter
        .formatToParts(instant)
        .filter((part) => part.type !== 'literal')
        .map((part) => [part.type, Number(part.value)]),
    )
    const weekday =
      new Date(Date.UTC(local.year, local.month - 1, local.day)).getUTCDay() + 1
    if (
      allowed[0].has(local.minute) &&
      allowed[1].has(local.hour) &&
      allowed[2].has(local.day) &&
      allowed[3].has(local.month) &&
      (allWeekdays || allowed[4].has(weekday))
    ) {
      nextRuns.push(outputFormatter.format(instant))
      if (nextRuns.length === 5) break
    }
  }

  return {
    description: cronDescription(fields, allowed),
    nextRuns,
    error: nextRuns.length ? '' : 'No run time found in the next 12 months.',
  }
}
