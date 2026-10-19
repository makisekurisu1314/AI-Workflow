import React from 'react'
import { Icon } from './Icon'

export function Pagination({
  page,
  pageCount,
  onPageChange,
  ariaLabel = 'Pages',
  caption,
  className = '',
}) {
  return (
    <div className={`pagination-control ${className}`.trim()}>
      <nav className="workspace-pagination" aria-label={ariaLabel}>
        <button
          className="button button-outline"
          aria-label="Previous page"
          disabled={page <= 1}
          onClick={() => onPageChange(Math.max(1, page - 1))}
        >
          <Icon name="chevron" />
        </button>
        {Array.from({ length: pageCount }, (_, index) => index + 1).map(
          (pageNumber) => (
            <button
              key={pageNumber}
              className={`button ${page === pageNumber ? 'button-primary' : 'button-outline'}`}
              aria-current={page === pageNumber ? 'page' : undefined}
              onClick={() => onPageChange(pageNumber)}
            >
              {pageNumber}
            </button>
          ),
        )}
        <button
          className="button button-outline"
          aria-label="Next page"
          disabled={page >= pageCount}
          onClick={() => onPageChange(Math.min(pageCount, page + 1))}
        >
          <Icon name="chevron" />
        </button>
      </nav>
      {caption && <small className="pagination-caption">{caption}</small>}
    </div>
  )
}
