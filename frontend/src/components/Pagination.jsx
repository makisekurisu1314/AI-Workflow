import React, { useEffect, useRef, useState } from 'react'
import { Icon } from './Icon'

function visiblePages(page, pageCount) {
  const windowSize = Math.min(3, pageCount)
  const start = Math.max(
    1,
    Math.min(page - Math.floor(windowSize / 2), pageCount - windowSize + 1),
  )
  const windowPages = Array.from(
    { length: windowSize },
    (_, index) => start + index,
  )
  return [...new Set([1, ...windowPages, pageCount])].sort(
    (left, right) => left - right,
  )
}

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
  const pages = visiblePages(currentPage, totalPages)
  const [jumpPosition, setJumpPosition] = useState('')
  const [jumpValue, setJumpValue] = useState('')
  const jumpInputRef = useRef(null)

  useEffect(() => {
    if (jumpPosition) jumpInputRef.current?.focus()
  }, [jumpPosition])

  function submitPageJump(event) {
    event.preventDefault()
    const requestedPage = Number.parseInt(jumpValue, 10)
    if (!Number.isFinite(requestedPage)) return
    onPageChange(Math.min(totalPages, Math.max(1, requestedPage)))
    setJumpPosition('')
    setJumpValue('')
  }

  function pageGap(position) {
    if (jumpPosition === position) {
      return (
        <form
          className="pagination-gap-form"
          onSubmit={submitPageJump}
          key={`jump-${position}`}
        >
          <input
            className="form-control form-control-compact"
            ref={jumpInputRef}
            type="number"
            min="1"
            max={totalPages}
            step="1"
            value={jumpValue}
            placeholder="Page"
            aria-label={`Jump to page, 1 to ${totalPages}`}
            onChange={(event) => setJumpValue(event.target.value)}
          />
          <button className="button button-outline" type="submit">
            Go
          </button>
          <button
            className="pagination-gap-cancel"
            type="button"
            aria-label="Cancel page jump"
            onClick={() => setJumpPosition('')}
          >
            ×
          </button>
        </form>
      )
    }
    return (
      <button
        className="pagination-ellipsis"
        type="button"
        aria-label="Jump to a page"
        title="Enter a page number"
        key={`ellipsis-${position}`}
        onClick={() => {
          setJumpValue('')
          setJumpPosition(position)
        }}
      >
        …
      </button>
    )
  }

  return (
    <div className={`pagination-control ${className}`.trim()}>
      <nav className="workspace-pagination" aria-label={ariaLabel}>
        <button
          className="button button-outline"
          type="button"
          aria-label="Previous page"
          disabled={currentPage <= 1}
          onClick={() => onPageChange(Math.max(1, currentPage - 1))}
        >
          <Icon name="chevron" />
        </button>
        {pages.map((pageNumber, index) => (
          <React.Fragment key={pageNumber}>
            {index > 0 &&
              pageNumber - pages[index - 1] > 1 &&
              pageGap(`between-${index}`)}
            <button
              className={`button ${currentPage === pageNumber ? 'button-primary' : 'button-outline'}`}
              type="button"
              aria-current={currentPage === pageNumber ? 'page' : undefined}
              aria-label={`Page ${pageNumber}`}
              onClick={() => onPageChange(pageNumber)}
            >
              {pageNumber}
            </button>
          </React.Fragment>
        ))}
        <button
          className="button button-outline"
          type="button"
          aria-label="Next page"
          disabled={currentPage >= totalPages}
          onClick={() => onPageChange(Math.min(totalPages, currentPage + 1))}
        >
          <Icon name="chevron" />
        </button>
      </nav>
      {caption && <small className="pagination-caption">{caption}</small>}
    </div>
  )
}
