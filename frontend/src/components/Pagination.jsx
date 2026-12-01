import React, { useEffect, useRef, useState } from 'react'
import { Icon } from './Icon'

export function Pagination({
  page,
  pageCount,
  onPageChange,
  ariaLabel = 'Pages',
  caption,
  className = '',
}) {
  const totalPages = Math.max(1, pageCount)
  const currentPage = Math.min(totalPages, Math.max(1, page))
  const [jumpOpen, setJumpOpen] = useState(false)
  const [jumpValue, setJumpValue] = useState('')
  const jumpInputRef = useRef(null)

  useEffect(() => {
    if (jumpOpen) jumpInputRef.current?.focus()
  }, [jumpOpen])

  function changePage(nextPage) {
    setJumpOpen(false)
    onPageChange(Math.min(totalPages, Math.max(1, nextPage)))
  }

  function finishPageJump() {
    if (jumpValue) changePage(Number(jumpValue))
    else setJumpOpen(false)
  }

  function keepJumpFocused(event) {
    if (jumpOpen) event.preventDefault()
  }

  return (
    <div className={`pagination-control ${className}`.trim()}>
      <nav className="workspace-pagination" aria-label={ariaLabel}>
        <button
          className="button button-outline"
          type="button"
          aria-label="Previous page"
          disabled={currentPage <= 1}
          onPointerDown={keepJumpFocused}
          onClick={() => jumpOpen ? finishPageJump() : changePage(currentPage - 1)}
        >
          <Icon name="chevron" />
        </button>
        <div className="pagination-current-page">
          {jumpOpen ? (
              <input
                className="form-control form-control-compact pagination-jump-input"
                ref={jumpInputRef}
                type="text"
                inputMode="numeric"
                value={jumpValue}
                placeholder="Page"
                aria-label={`Jump to page, 1 to ${totalPages}`}
                onBlur={finishPageJump}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                    event.preventDefault()
                    event.currentTarget.blur()
                  }
                }}
                onChange={(event) => {
                  const value = event.target.value
                  if (!/^\d*$/.test(value)) return
                  setJumpValue(Number(value) > totalPages ? String(totalPages) : value)
                }}
              />
          ) : (
            <button
              className="button button-outline"
              type="button"
              aria-label={`Page ${currentPage} of ${totalPages}. Jump to a page`}
              onClick={() => {
                setJumpValue('')
                setJumpOpen(true)
              }}
            >
              Page {currentPage} of {totalPages}
            </button>
          )}
        </div>
        <button
          className="button button-outline"
          type="button"
          aria-label="Next page"
          disabled={currentPage >= totalPages}
          onPointerDown={keepJumpFocused}
          onClick={() => jumpOpen ? finishPageJump() : changePage(currentPage + 1)}
        >
          <Icon name="chevron" />
        </button>
      </nav>
      {caption && <small className="pagination-caption">{caption}</small>}
    </div>
  )
}
