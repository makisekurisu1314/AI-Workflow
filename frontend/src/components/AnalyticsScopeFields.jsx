import React from 'react'

export function AnalyticsScopeFields({ period, mode, onPeriodChange, onModeChange }) {
  return <>
    <label className="form-field">
      Period
      <select className="form-control form-control-compact" value={period} onChange={(event) => onPeriodChange(event.target.value)}>
        <option value="day">Last day</option>
        <option value="week">Last 7 days</option>
        <option value="month">Last 30 days</option>
        <option value="year">Last 365 days</option>
      </select>
    </label>
    <label className="form-field">
      Mode
      <select className="form-control form-control-compact" value={mode} onChange={(event) => onModeChange(event.target.value)}>
        <option value="published">Published runs</option>
        <option value="draft">Draft test runs</option>
      </select>
    </label>
  </>
}
