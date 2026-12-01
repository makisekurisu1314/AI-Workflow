import React, { useMemo, useState } from 'react'
import { Icon } from '../components/Icon'
import { Pagination } from '../components/Pagination'
import { WorkspaceCard } from '../components/WorkspaceCard'
import { JoinWorkspaceModal } from '../components/JoinWorkspaceModal'
import { PageHeader } from '../components/PageHeader'

const PAGE_SIZE = 9

export default function MyWorkspacesPage({
  workspaces,
  invitations = [],
  respondingInvitationId = '',
  workspaceStats,
  onCreate,
  onOpen,
  onEdit,
  onDelete,
  onLeave,
  onRespondToInvitation,
  onJoinByCode,
}) {
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const [joinDialogOpen, setJoinDialogOpen] = useState(false)

  const filteredWorkspaces = useMemo(
    () =>
      workspaces.filter((workspace) =>
        `${workspace.name} ${workspace.description || ''}`
          .toLowerCase()
          .includes(query.trim().toLowerCase()),
      ),
    [workspaces, query],
  )
  const pageCount = Math.max(
    1,
    Math.ceil(filteredWorkspaces.length / PAGE_SIZE),
  )
  const visibleWorkspaces = filteredWorkspaces.slice(
    (page - 1) * PAGE_SIZE,
    page * PAGE_SIZE,
  )

  function updateQuery(value) {
    setQuery(value)
    setPage(1)
  }

  return (
    <section className="my-workspaces-page">
      <PageHeader
        className="app-page-header"
        eyebrow="YOUR TEAM SPACES"
        title="My workspaces"
        description="Keep your teams, workflows, and activity organized in one place."
      />

      <div className="my-workspaces-actions">
        <label className="my-workspaces-search">
          <Icon name="search" />
          <input
            className="search-control"
            type="search"
            value={query}
            onChange={(event) => updateQuery(event.target.value)}
            placeholder="Search by name"
            aria-label="Search workspaces by name"
          />
        </label>
        <div className="my-workspaces-action-buttons">
          <button
            className="button button-outline"
            type="button"
            onClick={() => setJoinDialogOpen(true)}
          >
            Join with code
          </button>
          <button className="button button-primary" onClick={onCreate}>
            <Icon name="plus" /> Create Workspace
          </button>
        </div>
      </div>

      {invitations.length > 0 && (
        <section
          className="workspace-invitations"
          aria-labelledby="workspace-invitations-title"
        >
          <div className="workspace-invitations-heading">
            <h2 id="workspace-invitations-title">Invitations</h2>
            <span>{invitations.length} pending</span>
          </div>
          <div className="workspace-invitations-list">
            {invitations.map((invitation) => {
              const busy = respondingInvitationId === invitation.id
              return (
                <article
                  className="workspace-invitation-card"
                  key={invitation.id}
                >
                  <span className="workspace-invitation-icon">
                    <Icon name="layers" size={20} />
                  </span>
                  <div className="workspace-invitation-copy">
                    <strong>{invitation.workspace_name}</strong>
                    <small>
                      Invited by{' '}
                      {invitation.invited_by_name || 'a workspace owner'}
                      {invitation.role_id ? ` · ${invitation.role_id}` : ''}
                    </small>
                  </div>
                  <div className="workspace-invitation-actions">
                    <button
                      className="button button-outline button-compact"
                      type="button"
                      disabled={Boolean(respondingInvitationId)}
                      onClick={() =>
                        onRespondToInvitation(invitation, 'decline')
                      }
                    >
                      {busy ? 'Please wait…' : 'Decline'}
                    </button>
                    <button
                      className="button button-primary button-compact"
                      type="button"
                      disabled={Boolean(respondingInvitationId)}
                      onClick={() =>
                        onRespondToInvitation(invitation, 'accept')
                      }
                    >
                      {busy ? 'Please wait…' : 'Accept'}
                    </button>
                  </div>
                </article>
              )
            })}
          </div>
        </section>
      )}

      {visibleWorkspaces.length ? (
        <>
          <div className="my-workspaces-grid">
            {visibleWorkspaces.map((workspace, index) => (
              <WorkspaceCard
                key={workspace.id}
                workspace={workspace}
                stats={workspaceStats[workspace.id]}
                index={index}
                onOpen={onOpen}
                onEdit={onEdit}
                onDelete={onDelete}
                onLeave={onLeave}
              />
            ))}
          </div>

          <Pagination
            page={page}
            pageCount={pageCount}
            onPageChange={setPage}
            ariaLabel="Workspace pages"
          />
        </>
      ) : query || invitations.length === 0 ? (
        <div className="my-workspaces-empty">
          <span className="workspace-card-icon">
            <Icon name={query ? 'search' : 'layers'} size={24} />
          </span>
          <h2>{query ? 'No workspaces found' : 'No workspaces yet'}</h2>
          <p>
            {query
              ? 'Try another name or clear your search.'
              : 'Create a workspace to bring your team and workflows together.'}
          </p>
          {!query && (
            <div className="my-workspaces-empty-actions">
              <button
                className="button button-outline"
                type="button"
                onClick={() => setJoinDialogOpen(true)}
              >
                Join with code
              </button>
              <button className="button button-primary" onClick={onCreate}>
                <Icon name="plus" /> Create Workspace
              </button>
            </div>
          )}
        </div>
      ) : null}
      {joinDialogOpen && (
        <JoinWorkspaceModal
          onClose={() => setJoinDialogOpen(false)}
          onJoin={onJoinByCode}
        />
      )}
    </section>
  )
}
