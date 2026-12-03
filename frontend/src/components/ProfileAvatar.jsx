import React from 'react'

export function ProfileAvatar({ name, avatar, className = '', letters = 1, fallback = '?', ...props }) {
  const initials = (name || '').trim().split(/\s+/u).slice(0, letters)
    .map((part) => Array.from(part)[0]).join('').toLocaleUpperCase()

  return (
    <span {...props} className={`account-avatar ${className}`} aria-hidden="true">
      {avatar ? <img src={avatar} alt="" /> : initials || fallback}
    </span>
  )
}
