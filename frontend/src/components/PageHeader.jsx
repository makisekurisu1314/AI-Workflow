import React from 'react'

export function PageHeader({
  eyebrow,
  title,
  description,
  className = '',
  children,
}) {
  return (
    <header className={`my-workspaces-heading ${className}`.trim()}>
      {eyebrow && <span className="eyebrow">{eyebrow}</span>}
      <h1>{title}</h1>
      {description && <p>{description}</p>}
      {children}
    </header>
  )
}
