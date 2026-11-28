import React from 'react'

export function FilterCheckbox({ className = '', ...props }) {
  return (
    <input
      {...props}
      type="checkbox"
      className={`filter-checkbox ${className}`.trim()}
    />
  )
}
