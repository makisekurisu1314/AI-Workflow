import { ProfileAvatar } from '../components/ProfileAvatar'
import React from 'react'
import { Icon } from '../components/Icon'
import { Pagination } from '../components/Pagination'
import WorkspaceRoleManager from '../components/WorkspaceRoleManager'

export default function WorkspaceMembersPage({
  roles,
  permissions,
  canManageRoles,
  rolesLoading,
  onSaveRole,
  onDeleteRole,
  onAssignRole,
  canInvite,
  inviteEmail,
  onInviteEmailChange,
  onInvite,
  visibleMembers,
  memberRows,
  currentUserId,
  openMemberMenuId,
  setOpenMemberMenuId,
  onEditRole,
  onRemoveMember,
  page,
  pageCount,
  pageSize,
  onPageChange,
}) {
  return (
    <section className="reference-section member-layout">
      <WorkspaceRoleManager
        roles={roles}
        permissions={permissions}
        canManage={canManageRoles}
        loading={rolesLoading}
        onSave={onSaveRole}
        onDelete={onDeleteRole}
        onAssignRole={onAssignRole}
      />
      <div className="reference-card members-card">
        <div className="section-heading">
          <h2>Members</h2>
          {canInvite && (
            <form className="invite-form" onSubmit={onInvite}>
              <input
                className="form-control form-control-compact"
                type="email"
                required
                value={inviteEmail}
                onChange={(event) => onInviteEmailChange(event.target.value)}
                placeholder="Enter email address"
              />
              <button className="button button-primary button-compact">
                Invite
              </button>
            </form>
          )}
        </div>
        {visibleMembers.map((member) => {
          const canEditRole =
            roles.length > 0 &&
            permissions.includes('members.assign_role') &&
            member.user_id !== currentUserId &&
            member.role_id !== 'owner'
          const canRemoveMember =
            permissions.includes('members.remove') &&
            member.user_id !== currentUserId &&
            !['owner', 'admin'].includes(member.role_id)
          const canOpenMemberMenu = canEditRole || canRemoveMember

          return (
            <div className="member-row" key={member.user_id}>
              <ProfileAvatar className="member-avatar" name={member.name} avatar={member.avatar} fallback="U" />
              <div>
                <strong>{member.name}</strong>
                <small>{member.email}</small>
              </div>
              <span
                className={`role-badge ${member.role_id === 'owner' ? 'owner-badge' : ''}`}
              >
                {member.role}
              </span>
              {canOpenMemberMenu && (
                <div className="member-actions-menu">
                  <button
                    className="icon-button member-actions-trigger"
                    type="button"
                    aria-label={`Actions for ${member.name || member.email}`}
                    aria-haspopup="menu"
                    aria-expanded={openMemberMenuId === member.user_id}
                    onClick={() =>
                      setOpenMemberMenuId((current) =>
                        current === member.user_id ? '' : member.user_id,
                      )
                    }
                  >
                    <Icon name="dotsVertical" size={17} />
                  </button>
                  {openMemberMenuId === member.user_id && (
                    <div className="member-actions-popover" role="menu">
                      {canEditRole && (
                        <button
                          className="menu-item"
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            onEditRole(member)
                            setOpenMemberMenuId('')
                          }}
                        >
                          <Icon name="edit" size={14} /> Edit role
                        </button>
                      )}
                      {canRemoveMember && (
                        <button
                          className="danger-action menu-item menu-item-danger"
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            onRemoveMember(member)
                            setOpenMemberMenuId('')
                          }}
                        >
                          <Icon name="trash" size={14} /> Delete member
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )
        })}
        {!memberRows.length && <p className="muted">No members to show.</p>}
        {memberRows.length > pageSize && (
          <Pagination
            page={page}
            pageCount={pageCount}
            onPageChange={onPageChange}
            ariaLabel="Member pages"
            className="members-pagination"
            caption={`Showing ${(page - 1) * pageSize + 1} to ${Math.min(page * pageSize, memberRows.length)} of ${memberRows.length} members`}
          />
        )}
      </div>
    </section>
  )
}
