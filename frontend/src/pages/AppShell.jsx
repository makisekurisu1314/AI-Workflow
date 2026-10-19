import React, { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api'
import { useAuth } from '../auth/AuthContext'
import { CreateModal } from '../components/CreateModal'
import { Icon } from '../components/Icon'
import { Pagination } from '../components/Pagination'
import { WorkflowActions } from '../components/WorkflowActions'
import {
  MemberRemoveDialog,
  MemberRoleDialog,
  WorkspaceDeleteDialog,
  WorkspaceRenameDialog,
} from '../components/WorkspaceActionDialogs'
import { WorkspaceCard } from '../components/WorkspaceCard'
import { WorkspaceInvitationCode } from '../components/WorkspaceInvitationCode'
import WorkspaceRoleManager from '../components/WorkspaceRoleManager'
import ProfilePage from './ProfilePage'
import {
  ActivityPage,
  NotificationsPage,
  WorkspaceDashboard,
} from './WorkspaceViews'
import WorkflowBuilder from './WorkflowBuilder'
import MyWorkspacesPage from './MyWorkspacesPage'
import { useWorkspaceStats } from '../hooks/useWorkspaceStats'
import { formatDate, humanizeKind } from '../utils/format'

const workspaceTabs = [
  'dashboard',
  'workflows',
  'notifications',
  'activity',
  'members',
  'settings',
]

function routeFromLocation() {
  const parts = window.location.pathname
    .split('/')
    .filter(Boolean)
    .map((part) => decodeURIComponent(part))

  if (parts[0] !== 'workspaces') {
    return {
      page: ['settings', 'profile'].includes(parts[0]) ? parts[0] : 'home',
    }
  }
  if (parts[1] === 'new') return { page: 'create' }
  if (!parts[1]) return { page: 'workspaces' }
  if (parts[2] === 'workflows' && parts[3]) {
    return { page: 'editor', workspaceId: parts[1], workflowId: parts[3] }
  }
  return {
    page: 'workspace',
    workspaceId: parts[1],
    tab: workspaceTabs.includes(parts[2]) ? parts[2] : 'dashboard',
  }
}

function routePath(page, workspaceId, tab = 'dashboard', workflowId = '') {
  if (page === 'workspaces') return '/workspaces'
  if (page === 'create') return '/workspaces/new'
  if (page === 'settings') return '/settings'
  if (page === 'profile') return '/profile'
  if (page === 'workspace' && workspaceId) {
    return `/workspaces/${encodeURIComponent(workspaceId)}/${tab}`
  }
  if (page === 'editor' && workspaceId && workflowId) {
    return `/workspaces/${encodeURIComponent(workspaceId)}/workflows/${encodeURIComponent(workflowId)}`
  }
  return '/'
}

export default function AppShell({ session }) {
  const { signOut, updateProfile, changePassword } = useAuth()
  const user = session?.user || {}
  const [initialRoute] = useState(routeFromLocation)
  const [page, setPageState] = useState(initialRoute.page)
  const [tab, setTabState] = useState(initialRoute.tab || 'dashboard')
  const [workspaces, setWorkspaces] = useState([])
  const [receivedInvitations, setReceivedInvitations] = useState([])
  const [respondingInvitationId, setRespondingInvitationId] = useState('')
  const [workspaceId, setWorkspaceId] = useState(
    initialRoute.workspaceId ||
      localStorage.getItem('ai-workflow-workspace') ||
      '',
  )
  const [routeWorkflowId, setRouteWorkflowId] = useState(
    initialRoute.workflowId || '',
  )
  const routeStateRef = useRef({
    page: initialRoute.page,
    tab: initialRoute.tab || 'dashboard',
    workspaceId: initialRoute.workspaceId || '',
    workflowId: initialRoute.workflowId || '',
  })
  const [workflows, setWorkflows] = useState([])
  const [workflowOrganization, setWorkflowOrganization] = useState({
    folders: [],
    assignments: {},
  })
  const [workflowFolderFilter, setWorkflowFolderFilter] = useState('all')
  const [workflowPage, setWorkflowPage] = useState(1)
  const [membersPage, setMembersPage] = useState(1)
  const [workflowColumns, setWorkflowColumns] = useState(1)
  const workflowGridRef = useRef(null)
  const [createFolderOpen, setCreateFolderOpen] = useState(false)
  const [newFolderName, setNewFolderName] = useState('')
  const [notifications, setNotifications] = useState([])
  const [workspaceActivity, setWorkspaceActivity] = useState([])
  const [workspaceAuditActivity, setWorkspaceAuditActivity] = useState([])
  const [members, setMembers] = useState([])
  const [workspaceRoles, setWorkspaceRoles] = useState([])
  const [workspacePermissions, setWorkspacePermissions] = useState([])
  const [workspaceMembership, setWorkspaceMembership] = useState(null)
  const [rolesLoading, setRolesLoading] = useState(false)
  const [trend, setTrend] = useState(null)
  const [selectedWorkflow, setSelectedWorkflow] = useState(null)
  const [canvas, setCanvas] = useState(null)
  const workflowBuilderRef = useRef(null)
  const workflowDirtyRef = useRef(false)
  const pendingWorkflowNavigationRef = useRef(null)
  const [workflowDirty, setWorkflowDirty] = useState(false)
  const [showUnsavedPrompt, setShowUnsavedPrompt] = useState(false)
  const [search, setSearch] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [workspaceForm, setWorkspaceForm] = useState({
    name: '',
    description: '',
  })
  const [workspaceIcon, setWorkspaceIcon] = useState('layers')
  const [workspaceColor, setWorkspaceColor] = useState('#3293d1')
  const [workflowModal, setWorkflowModal] = useState(false)
  const [editingWorkspace, setEditingWorkspace] = useState(null)
  const [deletingWorkspace, setDeletingWorkspace] = useState(null)
  const [removingMember, setRemovingMember] = useState(null)
  const [editingMemberRole, setEditingMemberRole] = useState(null)
  const [openMemberMenuId, setOpenMemberMenuId] = useState('')
  const memberActionsRef = useRef(null)
  const [workspaceActionBusy, setWorkspaceActionBusy] = useState(false)
  const [inviteEmail, setInviteEmail] = useState('')
  const [sidebarCollapsed, setSidebarCollapsed] = useState(
    () => localStorage.getItem('ai-workflow-sidebar-collapsed') === 'true',
  )
  const [profileMenuOpen, setProfileMenuOpen] = useState(false)
  const [profileAvatar, setProfileAvatar] = useState(
    () => localStorage.getItem('ai-workflow-profile-avatar') || '',
  )

  const workspace =
    workspaces.find((item) => item.id === workspaceId) || workspaces[0]
  const workspacePrefs = workspace
    ? JSON.parse(
        localStorage.getItem(`ai-workflow-workspace-style:${workspace.id}`) ||
          'null',
      ) || {}
    : {}
  const workspacesForStats = useMemo(
    () =>
      page === 'workspaces'
        ? workspaces
        : workspaces
            .filter((item) =>
              `${item.name} ${item.description || ''}`
                .toLowerCase()
                .includes(search.toLowerCase()),
            )
            .slice(0, 3),
    [page, workspaces, search],
  )
  const workspaceStats = useWorkspaceStats(workspacesForStats)
  const firstName = user.name?.split(' ')[0] || 'there'
  const unreadCount = notifications.filter((item) => !item.read_at).length
  routeStateRef.current = { page, tab, workspaceId, workflowId: routeWorkflowId }

  useEffect(() => {
    function warnBeforeUnload(event) {
      if (!workflowDirtyRef.current) return
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', warnBeforeUnload)
    return () => window.removeEventListener('beforeunload', warnBeforeUnload)
  }, [])

  async function saveAndContinueNavigation() {
    const pending = pendingWorkflowNavigationRef.current
    if (!pending) return
    const saved = await workflowBuilderRef.current?.saveChanges()
    if (!saved) return
    pendingWorkflowNavigationRef.current = null
    setShowUnsavedPrompt(false)
    navigate(pending.page, pending.tab, pending.workspaceId, pending.workflowId, true)
  }

  function leaveWithoutSaving() {
    const pending = pendingWorkflowNavigationRef.current
    if (!pending) return
    workflowBuilderRef.current?.discardChanges()
    pendingWorkflowNavigationRef.current = null
    setShowUnsavedPrompt(false)
    navigate(pending.page, pending.tab, pending.workspaceId, pending.workflowId, true)
  }

  function cancelPendingNavigation() {
    pendingWorkflowNavigationRef.current = null
    setShowUnsavedPrompt(false)
  }

  function navigate(
    nextPage,
    nextTab = tab,
    nextWorkspaceId = workspaceId,
    workflowId = '',
    force = false,
  ) {
    const path = routePath(nextPage, nextWorkspaceId, nextTab, workflowId)
    if (pendingWorkflowNavigationRef.current && !force) return
    if (!force && page === 'editor' && workflowDirtyRef.current && path !== window.location.pathname) {
      pendingWorkflowNavigationRef.current = {
        page: nextPage,
        tab: nextTab,
        workspaceId: nextWorkspaceId,
        workflowId,
      }
      setShowUnsavedPrompt(true)
      return
    }
    if (force) {
      workflowDirtyRef.current = false
      setWorkflowDirty(false)
    }
    if (window.location.pathname !== path)
      window.history.pushState({}, '', path)
    setPageState(nextPage)
    setTabState(nextTab)
    setRouteWorkflowId(workflowId)
  }

  function setPage(nextPage) {
    navigate(nextPage)
  }

  function setTab(nextTab) {
    navigate('workspace', nextTab)
  }

  useEffect(() => {
    function syncRoute() {
      const route = routeFromLocation()
      if (workflowDirtyRef.current) {
        const current = routeStateRef.current
        const currentPath = routePath(current.page, current.workspaceId, current.tab, current.workflowId)
        window.history.pushState({}, '', currentPath)
        pendingWorkflowNavigationRef.current = {
          page: route.page,
          tab: route.tab || 'dashboard',
          workspaceId: route.workspaceId || workspaceId,
          workflowId: route.workflowId || '',
        }
        setShowUnsavedPrompt(true)
        return
      }
      setPageState(route.page)
      setTabState(route.tab || 'dashboard')
      setRouteWorkflowId(route.workflowId || '')
      if (route.workspaceId) {
        setWorkspaceId(route.workspaceId)
        localStorage.setItem('ai-workflow-workspace', route.workspaceId)
      }
      setSelectedWorkflow(null)
      setCanvas(null)
    }
    window.addEventListener('popstate', syncRoute)
    return () => window.removeEventListener('popstate', syncRoute)
  }, [])

  async function loadWorkspaces() {
    const items = await api('/api/workspaces?limit=100')
    setWorkspaces(items || [])
    setWorkspaceId((current) => {
      const selected = items?.find((item) => item.id === current) || items?.[0]
      if (selected) localStorage.setItem('ai-workflow-workspace', selected.id)
      return selected?.id || ''
    })
  }

  async function loadReceivedInvitations() {
    const items = await api('/api/users/me/invitations?limit=100')
    setReceivedInvitations((items || []).filter((item) => item.status === 'pending'))
  }

  async function loadWorkflows(id) {
    if (!id) {
      setWorkflows([])
      return
    }
    setWorkflows(
      (await api(
        `/api/workspaces/${encodeURIComponent(id)}/workflows?limit=100`,
      )) || [],
    )
  }

  async function loadNotifications() {
    setNotifications((await api('/api/notifications?limit=100')) || [])
  }

  async function loadWorkspaceRoleData(id = workspaceId) {
    if (!id) return
    setRolesLoading(true)
    try {
      const [roles, permissions, membership] = await Promise.all([
        api(`/api/workspaces/${encodeURIComponent(id)}/roles`),
        api(`/api/workspaces/${encodeURIComponent(id)}/permissions`),
        api(`/api/workspaces/${encodeURIComponent(id)}/members/me`),
      ])
      setWorkspaceRoles(roles || [])
      setWorkspacePermissions(permissions || [])
      setWorkspaceMembership(membership || null)
    } finally {
      setRolesLoading(false)
    }
  }

  async function saveWorkspaceRole({ role, name, permissions }) {
    const path = `/api/workspaces/${encodeURIComponent(workspaceId)}/roles${role?.id ? `/${encodeURIComponent(role.id)}` : ''}`
    await api(path, {
      method: role?.id ? 'PUT' : 'POST',
      body: JSON.stringify({ name, permissions }),
    })
    await loadWorkspaceRoleData()
    setNotice(role?.id ? 'Role updated.' : 'Role created.')
  }

  async function assignWorkspaceRole(memberId, roleId) {
    await api(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(memberId)}/role`,
      { method: 'PUT', body: JSON.stringify({ role_id: roleId }) },
    )
    const updatedMembers = await api(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/members?limit=100`,
    )
    setMembers(updatedMembers || [])
    await loadWorkspaceRoleData()
    setNotice('Member role updated.')
  }

  async function removeWorkspaceMember(member) {
    setWorkspaceActionBusy(true)
    try {
      await api(
        `/api/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(member.user_id)}`,
        { method: 'DELETE' },
      )
      const updatedMembers = await api(
        `/api/workspaces/${encodeURIComponent(workspaceId)}/members?limit=100`,
      )
      setMembers(updatedMembers || [])
      await loadWorkspaceRoleData()
      setNotice(`${member.name || member.email} removed from the workspace.`)
    } finally {
      setWorkspaceActionBusy(false)
    }
  }

  useEffect(() => {
    loadWorkspaces().catch((err) => setError(err.message))
  }, [])

  useEffect(() => {
    if (page === 'workspaces') {
      loadReceivedInvitations().catch((err) => setError(err.message))
    }
  }, [page])

  useEffect(() => {
    if (!openMemberMenuId) return undefined
    function closeMenu(event) {
      if (event.key === 'Escape' || !memberActionsRef.current?.contains(event.target)) {
        setOpenMemberMenuId('')
      }
    }
    document.addEventListener('pointerdown', closeMenu)
    document.addEventListener('keydown', closeMenu)
    return () => {
      document.removeEventListener('pointerdown', closeMenu)
      document.removeEventListener('keydown', closeMenu)
    }
  }, [openMemberMenuId])

  async function respondToInvitation(invitation, action) {
    if (!invitation?.id || respondingInvitationId) return
    setRespondingInvitationId(invitation.id)
    setError('')
    setNotice('')
    try {
      await api(
        `/api/invitations/${encodeURIComponent(invitation.id)}/${action}`,
        { method: 'POST' },
      )
      await Promise.all([loadWorkspaces(), loadReceivedInvitations()])
      setNotice(
        action === 'accept'
          ? `You joined ${invitation.workspace_name}.`
          : `Invitation to ${invitation.workspace_name} declined.`,
      )
    } catch (err) {
      setError(err.message)
    } finally {
      setRespondingInvitationId('')
    }
  }

  async function joinWorkspaceByCode(code) {
    const joined = await api('/api/workspaces/join', {
      method: 'POST',
      body: JSON.stringify({ workspace_code: code }),
    })
    await loadWorkspaces()
    setNotice(`You joined ${joined.name}.`)
    return joined
  }
  useEffect(() => {
    if (!workspaceId) {
      setWorkflows([])
      setWorkspaceMembership(null)
      return
    }

    localStorage.setItem('ai-workflow-workspace', workspaceId)
    if (page !== 'workspace' && page !== 'editor') {
      setWorkflows([])
      setWorkspaceMembership(null)
      return
    }

    let active = true
    setWorkflows([])
    setWorkspaceMembership(null)
    api(`/api/workspaces/${encodeURIComponent(workspaceId)}/members/me`)
      .then(async (membership) => {
        if (!active) return
        setWorkspaceMembership(membership || null)
        const canReadWorkflows =
          membership?.is_owner ||
          membership?.permissions?.includes('workflows.read')
        if (!canReadWorkflows) {
          setWorkflows([])
          return
        }
        const items = await api(
          `/api/workspaces/${encodeURIComponent(workspaceId)}/workflows?limit=100`,
        )
        if (active) setWorkflows(items || [])
      })
      .catch((err) => {
        if (!active) return
        setWorkflows([])
        setError(err.message)
      })

    return () => {
      active = false
    }
  }, [workspaceId, page])

  useEffect(() => {
    if (!workspaceId) return
    try {
      const saved = JSON.parse(localStorage.getItem(`workflow-organization:${workspaceId}`) || 'null')
      setWorkflowOrganization({
        folders: saved?.folders || [],
        assignments: saved?.assignments || {},
      })
    } catch {
      setWorkflowOrganization({ folders: [], assignments: {} })
    }
    setWorkflowFolderFilter('all')
  }, [workspaceId])
  useEffect(() => {
    if (!workspaceId) {
      setWorkspaceActivity([])
      return
    }
    try {
      setWorkspaceActivity(
        JSON.parse(localStorage.getItem(`workspace-activity:${workspaceId}`) || '[]'),
      )
    } catch {
      setWorkspaceActivity([])
    }
  }, [workspaceId])
  useEffect(() => {
    if (!workspaceId || page !== 'workspace' || tab !== 'activity') {
      setWorkspaceAuditActivity([])
      return undefined
    }
    let active = true
    api(`/api/workspaces/${encodeURIComponent(workspaceId)}/activity?limit=100`)
      .then((items) => {
        if (active) setWorkspaceAuditActivity(items || [])
      })
      .catch((err) => {
        if (!active) return
        setWorkspaceAuditActivity([])
        setError(err.message)
      })
    return () => {
      active = false
    }
  }, [workspaceId, page, tab])
  useEffect(() => {
    loadNotifications().catch((err) => setError(err.message))
  }, [])
  useEffect(() => {
    if (!error && !notice) return undefined
    const timeout = window.setTimeout(() => {
      setError('')
      setNotice('')
    }, 4500)
    return () => window.clearTimeout(timeout)
  }, [error, notice])
  useEffect(() => {
    if (!workspaceId || page !== 'workspace') return
    const membershipReady = workspaceMembership?.workspace_id === workspaceId
    const canReadMembers =
      membershipReady &&
      (workspaceMembership?.is_owner ||
        workspaceMembership?.permissions?.includes('members.read'))
    const canReadWorkflows =
      membershipReady &&
      (workspaceMembership?.is_owner ||
        workspaceMembership?.permissions?.includes('workflows.read'))

    if (
      (tab === 'members' || tab === 'dashboard' || tab === 'activity') &&
      canReadMembers
    )
      api(
        `/api/workspaces/${encodeURIComponent(workspaceId)}/members?limit=100`,
      )
        .then(setMembers)
        .catch((err) => setError(err.message))
    else if (tab === 'members' || tab === 'dashboard' || tab === 'activity')
      setMembers([])

    if (tab === 'dashboard' && canReadWorkflows) {
      const query = new URLSearchParams({
        workspace_id: workspaceId,
        period: 'month',
        interval: 'day',
      })
      api(`/api/analytics/executions/trend?${query}`)
        .then(setTrend)
        .catch(() => setTrend(null))
    } else if (tab === 'dashboard') setTrend(null)
  }, [workspaceId, page, tab, workspaceMembership])

  useEffect(() => {
    if (!workspaceId || page !== 'workspace' || tab !== 'members') return
    loadWorkspaceRoleData().catch((err) => setError(err.message))
  }, [workspaceId, page, tab])

  useEffect(() => {
    if (!routeWorkflowId || !workflows.length) return
    const item = workflows.find((workflow) => workflow.id === routeWorkflowId)
    if (item) setSelectedWorkflow(item)
  }, [routeWorkflowId, workflows])

  useEffect(() => {
    if (page !== 'editor' || !routeWorkflowId) return
    let cancelled = false
    api(`/api/workflows/${encodeURIComponent(routeWorkflowId)}/canvas`)
      .then((result) => {
        if (!cancelled) setCanvas(result)
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err.message)
          setCanvas(null)
        }
      })
    return () => {
      cancelled = true
    }
  }, [page, routeWorkflowId])

  function selectWorkspace(item) {
    setWorkspaceId(item.id)
    localStorage.setItem('ai-workflow-workspace', item.id)
    navigate('workspace', 'dashboard', item.id)
    setSelectedWorkflow(null)
    setError('')
  }

  async function createWorkspace(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const created = await api('/api/workspaces', {
        method: 'POST',
        body: JSON.stringify({
          workspace_name: workspaceForm.name.trim(),
          description: workspaceForm.description.trim() || null,
        }),
      })
      await loadWorkspaces()
      setWorkspaces((items) =>
        items.some((item) => item.id === created.id)
          ? items
          : [...items, created],
      )
      recordWorkspaceActivity('workspace.created', `Created workspace “${created.name}”`, created.id, created.id)
      setWorkspaceId(created.id)
      localStorage.setItem('ai-workflow-workspace', created.id)
      localStorage.setItem(
        `ai-workflow-workspace-style:${created.id}`,
        JSON.stringify({ icon: workspaceIcon, color: workspaceColor }),
      )
      setWorkspaceForm({ name: '', description: '' })
      navigate('workspace', 'dashboard', created.id)
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function createWorkflow(name, description) {
    const created = await api(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/workflows`,
      {
        method: 'POST',
        body: JSON.stringify({ name, description: description || null }),
      },
    )
    setWorkflows((items) => [created, ...items])
    recordWorkspaceActivity('workflow.created', `Created workflow “${created.name || name}”`, created.id)
    if (
      workflowFolderFilter !== 'all' &&
      workflowOrganization.folders.some((folder) => folder.id === workflowFolderFilter)
    ) {
      updateWorkflowOrganization((current) => ({
        ...current,
        assignments: {
          ...current.assignments,
          [created.id]: workflowFolderFilter,
        },
      }))
    }
  }

  async function openWorkflow(item) {
    setSelectedWorkflow(item)
    navigate('editor', 'workflows', workspaceId, item.id)
    setError('')
    setCanvas(null)
  }

  function updateWorkflowOrganization(update) {
    setWorkflowOrganization((current) => {
      const next = typeof update === 'function' ? update(current) : update
      if (workspaceId) {
        localStorage.setItem(`workflow-organization:${workspaceId}`, JSON.stringify(next))
      }
      return next
    })
  }

  function recordWorkspaceActivity(kind, details, resourceId, targetWorkspaceId = workspaceId) {
    if (!targetWorkspaceId) return
    const entry = {
      id: crypto.randomUUID(),
      workspace_id: targetWorkspaceId,
      kind,
      details,
      actor_id: user.id || user.user_id || '',
      actor_name: user.name || user.email || 'You',
      resource_type: kind.startsWith('workflow.') ? 'workflow' : 'workspace',
      resource_id: resourceId || '',
      created_at: new Date().toISOString(),
    }
    const storageKey = `workspace-activity:${targetWorkspaceId}`
    let previous = []
    try {
      previous = JSON.parse(localStorage.getItem(storageKey) || '[]')
    } catch {
      previous = []
    }
    const next = [entry, ...previous].slice(0, 200)
    localStorage.setItem(storageKey, JSON.stringify(next))
    if (targetWorkspaceId === workspaceId) setWorkspaceActivity(next)
  }

  function createWorkflowFolder(name) {
    const trimmed = name.trim()
    if (!trimmed) throw new Error('Enter a folder name.')
    if (workflowOrganization.folders.some((folder) => folder.name.toLowerCase() === trimmed.toLowerCase())) {
      throw new Error('A folder with that name already exists.')
    }
    const folder = { id: crypto.randomUUID(), name: trimmed }
    updateWorkflowOrganization((current) => ({
      ...current,
      folders: [...current.folders, folder],
    }))
    recordWorkspaceActivity('workspace.folder_created', `Created workflow folder “${trimmed}”`, folder.id)
    return folder.id
  }

  function moveWorkflowToFolder(item, folderId) {
    updateWorkflowOrganization((current) => {
      const assignments = { ...current.assignments }
      if (folderId) assignments[item.id] = folderId
      else delete assignments[item.id]
      return { ...current, assignments }
    })
    const folderName = workflowOrganization.folders.find((folder) => folder.id === folderId)?.name
    recordWorkspaceActivity(
      'workflow.folder_changed',
      folderName
        ? `Added “${item.name}” to the “${folderName}” folder`
        : `Removed “${item.name}” from its folder`,
      item.id,
    )
  }

  async function toggleWorkflow(item, enabled) {
    if (!item.published_version) throw new Error('Publish this workflow before enabling its triggers.')
    const path = `/api/workflows/${encodeURIComponent(item.id)}/triggers`
    let activation
    try {
      activation = await api(path)
    } catch (err) {
      if (!err.message.includes('(404)')) throw err
      activation = { revision: 0, version: item.published_version, enabled: false }
    }
    const updated = await api(path, {
      method: 'PUT',
      body: JSON.stringify({
        revision: activation.revision,
        version: item.published_version,
        enabled,
      }),
    })
    recordWorkspaceActivity(
      enabled ? 'workflow.enabled' : 'workflow.disabled',
      `${enabled ? 'Enabled' : 'Disabled'} workflow “${item.name}”`,
      item.id,
    )
    return updated
  }

  async function renameWorkflow(name, description = '') {
    if (workflowDirtyRef.current) {
      throw new Error('Save the pending workflow changes before renaming it.')
    }
    const workflow = canvas?.workflow || selectedWorkflow
    if (!workflow?.id) throw new Error('Workflow details are still loading.')
    const updated = await api(`/api/workflows/${encodeURIComponent(workflow.id)}`, {
      method: 'PUT',
      body: JSON.stringify({ name, description, revision: workflow.revision }),
    })
    setSelectedWorkflow(updated)
    setCanvas((current) => current ? { ...current, workflow: updated } : current)
    setWorkflows((items) => items.map((item) => item.id === updated.id ? updated : item))
    recordWorkspaceActivity('workflow.updated', `Updated workflow details for “${updated.name}”`, updated.id)
  }

  async function updateWorkflowDetails(item, name, description) {
    const updated = await api(`/api/workflows/${encodeURIComponent(item.id)}`, {
      method: 'PUT',
      body: JSON.stringify({ name, description, revision: item.revision }),
    })
    setWorkflows((items) => items.map((entry) => entry.id === updated.id ? updated : entry))
    if (selectedWorkflow?.id === updated.id) setSelectedWorkflow(updated)
    recordWorkspaceActivity('workflow.updated', `Updated workflow details for “${updated.name}”`, updated.id)
  }

  async function deleteWorkflow() {
    if (workflowDirtyRef.current) {
      throw new Error('Save the pending workflow changes before deleting it.')
    }
    const workflow = canvas?.workflow || selectedWorkflow
    if (!workflow?.id) throw new Error('Workflow details are still loading.')
    await api(`/api/workflows/${encodeURIComponent(workflow.id)}`, {
      method: 'DELETE',
      body: JSON.stringify({ confirmation: 'DELETE', revision: workflow.revision }),
    })
    recordWorkspaceActivity('workflow.deleted', `Deleted workflow “${workflow.name}”`, workflow.id)
    setWorkflows((items) => items.filter((item) => item.id !== workflow.id))
    setSelectedWorkflow(null)
    setCanvas(null)
    navigate('workspace', 'workflows', workspaceId)
  }

  async function deleteWorkflowItem(item) {
    await api(`/api/workflows/${encodeURIComponent(item.id)}`, {
      method: 'DELETE',
      body: JSON.stringify({ confirmation: 'DELETE', revision: item.revision }),
    })
    recordWorkspaceActivity('workflow.deleted', `Deleted workflow “${item.name}”`, item.id)
    setWorkflows((items) => items.filter((entry) => entry.id !== item.id))
    updateWorkflowOrganization((current) => {
      const assignments = { ...current.assignments }
      delete assignments[item.id]
      return {
        ...current,
        assignments,
      }
    })
  }

  async function markAllRead() {
    setError('')
    try {
      await api('/api/notifications/read-all', { method: 'PUT' })
      await loadNotifications()
    } catch (err) {
      setError(err.message)
    }
  }

  async function inviteMember(event) {
    event.preventDefault()
    setError('')
    setNotice('')
    try {
      const roles = await api(
        `/api/workspaces/${encodeURIComponent(workspaceId)}/roles`,
      )
      const role =
        roles.find((item) => item.name.toLowerCase() === 'member') || roles[0]
      await api(
        `/api/workspaces/${encodeURIComponent(workspaceId)}/invitations`,
        {
          method: 'POST',
          body: JSON.stringify({ email: inviteEmail.trim(), role_id: role.id }),
        },
      )
      recordWorkspaceActivity('workspace.invitation_created', `Invited ${inviteEmail.trim()}`, workspaceId)
      setNotice('Invitation email queued.')
      setInviteEmail('')
    } catch (err) {
      setError(err.message)
    }
  }

  async function updateWorkspace(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const updated = await api(
        `/api/workspaces/${encodeURIComponent(workspaceId)}`,
        {
          method: 'PUT',
          body: JSON.stringify({
            name: workspaceForm.name.trim(),
            description: workspaceForm.description.trim() || null,
          }),
        },
      )
      setWorkspaces((items) =>
        items.map((item) => (item.id === updated.id ? updated : item)),
      )
      recordWorkspaceActivity('workspace.updated', `Updated workspace “${updated.name}”`, updated.id)
      setNotice('Workspace settings saved.')
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function renameWorkspace(item, name) {
    setWorkspaceActionBusy(true)
    try {
      const updated = await api(
        `/api/workspaces/${encodeURIComponent(item.id)}`,
        {
          method: 'PUT',
          body: JSON.stringify({
            name,
            description: item.description || null,
          }),
        },
      )
      setWorkspaces((items) =>
        items.map((workspaceItem) =>
          workspaceItem.id === updated.id ? updated : workspaceItem,
        ),
      )
      recordWorkspaceActivity('workspace.updated', `Renamed workspace to “${updated.name}”`, updated.id)
      if (workspaceId === item.id) {
        setWorkspaceForm((form) => ({ ...form, name: updated.name }))
      }
      setEditingWorkspace(null)
      setNotice('Workspace name updated.')
    } finally {
      setWorkspaceActionBusy(false)
    }
  }

  async function deleteWorkspace(item) {
    setWorkspaceActionBusy(true)
    try {
      await api(`/api/workspaces/${encodeURIComponent(item.id)}`, {
        method: 'DELETE',
        body: JSON.stringify({ confirmation: 'DELETE' }),
      })
      const remainingWorkspaces = workspaces.filter(
        (workspaceItem) => workspaceItem.id !== item.id,
      )
      setWorkspaces(remainingWorkspaces)
      localStorage.removeItem(`ai-workflow-workspace-style:${item.id}`)
      if (workspaceId === item.id) {
        const nextWorkspaceId = remainingWorkspaces[0]?.id || ''
        setWorkspaceId(nextWorkspaceId)
        if (nextWorkspaceId) {
          localStorage.setItem('ai-workflow-workspace', nextWorkspaceId)
        } else {
          localStorage.removeItem('ai-workflow-workspace')
        }
      }
      setDeletingWorkspace(null)
      setNotice('Workspace deleted.')
    } finally {
      setWorkspaceActionBusy(false)
    }
  }

  const matchedWorkspaces = workspaces.filter((item) =>
    `${item.name} ${item.description || ''}`
      .toLowerCase()
      .includes(search.toLowerCase()),
  )
  const matchedWorkflows = workflows.filter((item) => {
    const matchesSearch = `${item.name} ${item.description || ''}`
      .toLowerCase()
      .includes(search.toLowerCase())
    const matchesFolder = workflowFolderFilter === 'all'
      ? true
      : workflowOrganization.assignments[item.id] === workflowFolderFilter
    return matchesSearch && matchesFolder
  })
  const workflowPageSize = workflowColumns * 3
  const workflowPageCount = Math.max(1, Math.ceil(matchedWorkflows.length / workflowPageSize))
  const visibleWorkflows = matchedWorkflows.slice(
    (workflowPage - 1) * workflowPageSize,
    workflowPage * workflowPageSize,
  )
  const memberRows = members
  const membersPageSize = 10
  const membersPageCount = Math.max(1, Math.ceil(memberRows.length / membersPageSize))
  const visibleMembers = memberRows.slice(
    (membersPage - 1) * membersPageSize,
    membersPage * membersPageSize,
  )

  useEffect(() => {
    if (tab !== 'workflows' || !workflowGridRef.current) return undefined
    const grid = workflowGridRef.current
    const updateColumnCount = () => {
      const styles = window.getComputedStyle(grid)
      const gap = Number.parseFloat(styles.columnGap) || 0
      const minColumnWidth = 155
      const columns = Math.floor(
        (grid.clientWidth + gap) / (minColumnWidth + gap),
      )
      setWorkflowColumns(Math.max(1, columns))
    }
    updateColumnCount()
    const observer = new ResizeObserver(updateColumnCount)
    observer.observe(grid)
    return () => observer.disconnect()
  }, [page, tab, matchedWorkflows.length])

  useEffect(() => {
    setWorkflowPage((current) => Math.min(current, workflowPageCount))
  }, [workflowPageCount])
  useEffect(() => {
    setMembersPage((current) => Math.min(current, membersPageCount))
  }, [membersPageCount])
  useEffect(() => {
    setMembersPage(1)
  }, [workspaceId])
  const published = workflows.filter(
    (item) => item.status === 'published',
  ).length
  const counts = trend?.points?.reduce(
    (sum, point) => {
      sum.total += point.total_executions || 0
      sum.completed += point.completed_executions || 0
      sum.failed += point.failed_executions || 0
      return sum
    },
    { total: 0, completed: 0, failed: 0 },
  ) || { total: 0, completed: 0, failed: 0 }
  const hasWorkspacePermission = (permission) =>
    workspaceMembership?.workspace_id !== workspaceId ||
    workspaceMembership?.is_owner ||
    workspaceMembership?.permissions?.includes(permission)
  const canEditWorkflow =
    workspaceMembership?.workspace_id === workspaceId &&
    (workspaceMembership?.is_owner ||
      workspaceMembership?.permissions?.includes('workflows.update'))
  const canUpdateWorkspace =
    workspaceMembership?.workspace_id === workspaceId &&
    (workspaceMembership?.is_owner ||
      workspaceMembership?.permissions?.includes('workspace.update'))
  const canManageJoinCode =
    workspaceMembership?.workspace_id === workspaceId &&
    (workspaceMembership?.is_owner ||
      workspaceMembership?.permissions?.includes('workspace.manage_join_code'))
  const tabs = workspaceTabs.filter((value) => {
    if (value === 'dashboard' || value === 'workflows')
      return hasWorkspacePermission('workflows.read')
    if (value === 'members') return hasWorkspacePermission('members.read')
    return true
  })
  const canCreateWorkflow =
    hasWorkspacePermission('workflows.read') &&
    hasWorkspacePermission('workflows.create')

  useEffect(() => {
    if (page === 'workspace' && !tabs.includes(tab)) {
      setTab(tabs[0] || 'dashboard')
    }
  }, [workspaceMembership, workspaceId, page, tab])

  return (
    <div className="app-shell reference-shell">
      <aside
        className={`sidebar reference-sidebar ${sidebarCollapsed ? 'collapsed' : ''}`}
      >
        <div className="reference-sidebar-head">
          <a
            className="brand brand-light app-brand"
            href="#home"
            onClick={(event) => {
              event.preventDefault()
              setPage('home')
            }}
          >
            <span className="brand-mark">
              <Icon name="spark" size={19} />
            </span>
            <span>FlowPilot</span>
          </a>
          <button
            className="sidebar-toggle"
            type="button"
            aria-label={
              sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'
            }
            title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            onClick={() =>
              setSidebarCollapsed((current) => {
                const next = !current
                localStorage.setItem(
                  'ai-workflow-sidebar-collapsed',
                  String(next),
                )
                return next
              })
            }
          >
            <Icon name="menu" size={19} />
          </button>
        </div>
        <nav className="reference-nav">
          <button
            className={`nav-item ${page === 'home' ? 'active' : ''}`}
            onClick={() => setPage('home')}
          >
            <Icon name="grid" />
            <span className="nav-item-label">Home</span>
          </button>
          <button
            className={`nav-item ${page === 'workspaces' || page === 'workspace' || page === 'editor' || page === 'create' ? 'active' : ''}`}
            onClick={() => setPage('workspaces')}
          >
            <Icon name="layers" />
            <span className="nav-item-label">Workspaces</span>
            <span className="nav-count">{workspaces.length}</span>
          </button>
          <button
            className={`nav-item ${page === 'settings' ? 'active' : ''}`}
            onClick={() => setPage('settings')}
          >
            <Icon name="settings" />
            <span className="nav-item-label">Settings</span>
          </button>
        </nav>
        <div className="sidebar-bottom reference-side-bottom">
          <button
            className="support-link"
            onClick={() => setNotice('Help and support is coming soon.')}
          >
            <Icon name="help" size={20} />
            <span className="support-label">Help &amp; Support</span>
          </button>
          <div className="sidebar-profile-area">
            <button
              className="profile-button"
              type="button"
              aria-expanded={profileMenuOpen}
              aria-haspopup="dialog"
              onClick={() => setProfileMenuOpen((open) => !open)}
            >
              <span className="profile-avatar">
                {profileAvatar ? <img src={profileAvatar} alt="" /> : (user.name?.slice(0, 1)?.toUpperCase() || 'A')}
              </span>
              <span className="profile-copy">
                <strong>{user.name || 'Account'}</strong>
                <small>{user.email || ''}</small>
              </span>
              <span className="profile-more">
                <Icon name="chevron" size={16} />
              </span>
            </button>
            {profileMenuOpen && (
              <div className="profile-menu reference-profile-menu" role="dialog" aria-label="User profile">
                <div className="reference-profile-summary">
                  <span className="profile-avatar">
                    {profileAvatar ? <img src={profileAvatar} alt="" /> : (user.name?.slice(0, 1)?.toUpperCase() || 'A')}
                  </span>
                  <span>
                    <strong>{user.name || 'Account'}</strong>
                    <small>{user.email || ''}</small>
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setProfileMenuOpen(false)
                    setPage('profile')
                  }}
                >
                  <Icon name="user" size={16} /> Profile
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (window.confirm('Are you sure you want to sign out?')) {
                      signOut()
                    }
                  }}
                >
                  <Icon name="logout" size={16} /> Sign out
                </button>
              </div>
            )}
          </div>
        </div>
      </aside>
      <main className={`main-area reference-main ${page === 'editor' ? 'workflow-editor-mode' : ''}`}>
        <div className="reference-content">
          {(error || notice) && (
            <div
              className={`${error ? 'page-alert' : 'form-notice'} app-toast`}
              role={error ? 'alert' : 'status'}
            >
              {error || notice}
              <button
                onClick={() => {
                  setError('')
                  setNotice('')
                }}
              >
                <Icon name="close" size={14} />
              </button>
            </div>
          )}

          {page === 'home' && (
            <>
              <section className="home-hero">
                <span className="eyebrow">YOUR AUTOMATION SPACE</span>
                <h1>
                  {page === 'home'
                    ? `What would you like to automate today, ${firstName}?`
                    : 'My workspaces'}
                </h1>
                <p>
                  {page === 'home'
                    ? 'Build powerful workflows in minutes with AI.'
                    : 'Manage all the workspaces you belong to.'}
                </p>
                <label className="home-search">
                  <Icon name="search" />
                  <input
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder={
                      page === 'home'
                        ? 'Search your workspace, tasks, or integrations…'
                        : 'Search by name'
                    }
                  />
                </label>
                <div className="home-actions">
                  <button
                    className="button button-primary"
                    onClick={() => setPage('create')}
                  >
                    <Icon name="plus" /> Create Workspace
                  </button>
                  {page === 'home' && (
                    <>
                      <button
                        className="button button-outline"
                        onClick={() => {
                          if (workspace)
                            (setTab('workflows'), setPage('workspace'))
                          else setPage('create')
                        }}
                      >
                        <Icon name="spark" /> Use AI Builder
                      </button>
                      <button
                        className="button button-outline"
                        onClick={() => setPage('workspaces')}
                      >
                        Explore Workspaces
                      </button>
                    </>
                  )}
                </div>
              </section>
              <section className="home-section">
                <div className="section-heading">
                  <h2>
                    {page === 'home' ? 'Recent workspaces' : 'All workspaces'}
                  </h2>
                  <button
                    className="text-button"
                    onClick={() => setPage('workspaces')}
                  >
                    View all <Icon name="chevron" size={15} />
                  </button>
                </div>
                {matchedWorkspaces.length ? (
                  <div className="reference-workspace-grid">
                    {matchedWorkspaces.slice(0, 3).map((item, index) => (
                      <WorkspaceCard
                        key={item.id}
                        workspace={item}
                        stats={workspaceStats[item.id]}
                        index={index}
                        onOpen={selectWorkspace}
                        onEdit={setEditingWorkspace}
                        onDelete={setDeletingWorkspace}
                      />
                    ))}
                  </div>
                ) : (
                  <div className="reference-empty">
                    No workspaces yet. Create one to get started.
                  </div>
                )}
              </section>
              {page === 'home' && (
                <section className="home-bottom-grid">
                  <article className="reference-card">
                    <div className="section-heading">
                      <h2>Recent activity</h2>
                      <button
                        className="text-button"
                        onClick={() => {
                          if (workspace) {
                            setPage('workspace')
                            setTab('activity')
                          } else setPage('workspaces')
                        }}
                      >
                        View all
                      </button>
                    </div>
                    {notifications.slice(0, 4).map((item) => (
                      <div className="activity-item" key={item.id}>
                        <span className="activity-icon">
                          <Icon name="clock" />
                        </span>
                        <div>
                          <strong>{humanizeKind(item.kind)}</strong>
                          <small>
                            {workspaces.find((w) => w.id === item.workspace_id)
                              ?.name || 'Workspace'}{' '}
                            · {formatDate(item.created_at)}
                          </small>
                        </div>
                      </div>
                    ))}
                    {!notifications.length && (
                      <p className="muted">
                        Activity will appear here as your team works.
                      </p>
                    )}
                  </article>
                  <article className="reference-card insights-card">
                    <span className="eyebrow">WORKSPACE OVERVIEW</span>
                    <h2>Your work, in one place</h2>
                    <p>
                      Open a workspace to see workflows, team members,
                      notifications, and recent activity.
                    </p>
                    <button
                      className="button button-outline"
                      onClick={() => setPage('workspaces')}
                    >
                      Browse workspaces <Icon name="chevron" />
                    </button>
                  </article>
                </section>
              )}
            </>
          )}

          {page === 'workspaces' && (
            <MyWorkspacesPage
              workspaces={workspaces}
              invitations={receivedInvitations}
              respondingInvitationId={respondingInvitationId}
              workspaceStats={workspaceStats}
              onCreate={() => setPage('create')}
              onOpen={selectWorkspace}
              onEdit={setEditingWorkspace}
              onDelete={setDeletingWorkspace}
              onRespondToInvitation={respondToInvitation}
              onJoinByCode={joinWorkspaceByCode}
            />
          )}

          {page === 'create' && (
            <section className="create-workspace-page">
              <button
                className="back-link"
                onClick={() => setPage('workspaces')}
              >
                ← &nbsp; Workspaces
              </button>
              <div className="create-title">
                <span
                  className="workspace-card-icon"
                  style={{ borderColor: workspaceColor, color: workspaceColor }}
                >
                  <Icon name={workspaceIcon} size={26} />
                </span>
                <div>
                  <h1>Create New Workspace</h1>
                  <p>
                    Set up your workspace to start building powerful AI
                    workflows.
                  </p>
                </div>
              </div>
              <h2>Workspace Details</h2>
              <form
                className="reference-card create-form"
                onSubmit={createWorkspace}
              >
                <label>
                  Workspace Name <b>*</b>
                  <input
                    required
                    maxLength={100}
                    value={workspaceForm.name}
                    onChange={(e) =>
                      setWorkspaceForm({
                        ...workspaceForm,
                        name: e.target.value,
                      })
                    }
                    placeholder="Enter workspace name"
                  />
                </label>
                <small>
                  Choose a name that represents your team or department.
                </small>
                <label>
                  Description
                  <textarea
                    maxLength={500}
                    rows={4}
                    value={workspaceForm.description}
                    onChange={(e) =>
                      setWorkspaceForm({
                        ...workspaceForm,
                        description: e.target.value,
                      })
                    }
                    placeholder="Enter workspace description (optional)"
                  />
                </label>
                <small>Describe the purpose and goals of this workspace.</small>
                <div className="workspace-style-picker">
                  <strong>Workspace Icon</strong>
                  <div className="icon-options">
                    {['layers', 'grid', 'spark', 'clock', 'arrow', 'dots'].map(
                      (icon) => (
                        <button
                          type="button"
                          key={icon}
                          className={workspaceIcon === icon ? 'chosen' : ''}
                          onClick={() => setWorkspaceIcon(icon)}
                        >
                          <Icon name={icon} size={19} />
                        </button>
                      ),
                    )}
                  </div>
                  <strong>Theme Color</strong>
                  <div className="color-options">
                    {[
                      ['#3293d1', 'Blue'],
                      ['#12b981', 'Green'],
                      ['#ff6868', 'Coral'],
                      ['#f39b45', 'Orange'],
                      ['#c975df', 'Purple'],
                      ['#51bec6', 'Teal'],
                    ].map(([color, label]) => (
                      <button
                        type="button"
                        key={color}
                        title={label}
                        aria-label={`${label} theme`}
                        className={workspaceColor === color ? 'chosen' : ''}
                        style={{ background: color }}
                        onClick={() => setWorkspaceColor(color)}
                      />
                    ))}
                  </div>
                  <small>
                    Icon and color preferences are saved in this browser.
                  </small>
                </div>
                <div className="create-actions">
                  <button
                    type="button"
                    className="button button-subtle"
                    onClick={() => setPage('workspaces')}
                  >
                    Cancel
                  </button>
                  <button className="button button-primary" disabled={busy}>
                    {busy ? 'Creating…' : 'Create Workspace'}{' '}
                    <Icon name="chevron" />
                  </button>
                </div>
              </form>
            </section>
          )}

          {page === 'workspace' && workspace && (
            <>
              <div className="workspace-detail-head">
                <div
                  className="workspace-card-icon"
                  style={
                    workspacePrefs.color
                      ? {
                          borderColor: workspacePrefs.color,
                          color: workspacePrefs.color,
                        }
                      : undefined
                  }
                >
                  <Icon name={workspacePrefs.icon || 'layers'} size={28} />
                </div>
                <div className="workspace-detail-title">
                  <h1>
                    {workspace.name} <span className="status-dot">Active</span>
                  </h1>
                  <p>
                    Created {formatDate(workspace.created_at)} <span>•</span>{' '}
                    Updated {formatDate(workspace.updated_at)} <span>•</span>{' '}
                    Shared with {members.length || 1} members
                  </p>
                </div>
                {canCreateWorkflow && (
                  <button
                    className="button button-primary"
                    onClick={() => setWorkflowModal(true)}
                  >
                    <Icon name="plus" /> New Workflow
                  </button>
                )}
              </div>
              <nav className="workspace-tabs">
                {tabs.map((value) => (
                  <button
                    key={value}
                    className={tab === value ? 'selected' : ''}
                    onClick={() => {
                      setTab(value)
                      setError('')
                      if (value === 'settings')
                        setWorkspaceForm({
                          name: workspace.name,
                          description: workspace.description || '',
                        })
                    }}
                  >
                    {value[0].toUpperCase() + value.slice(1)}
                  </button>
                ))}
              </nav>
              {tab === 'dashboard' && (
                <WorkspaceDashboard
                  workspace={workspace}
                  workflows={workflows}
                  trend={trend}
                  counts={counts}
                  notifications={notifications.filter(
                    (item) => item.workspace_id === workspace.id,
                  )}
                  members={members}
                  onNavigate={setTab}
                  onCreate={canCreateWorkflow ? () => setWorkflowModal(true) : undefined}
                />
              )}
              {tab === 'workflows' && (
                <section className="reference-section workflow-list-section">
                  <div className="workflow-folders-row">
                    <button type="button" className={`workflow-folder-card ${workflowFolderFilter === 'all' ? 'selected' : ''}`} onClick={() => { setWorkflowFolderFilter('all'); setWorkflowPage(1) }}>
                      <Icon name="grid" size={20} />
                      <span><strong>All workflows</strong><small>{workflows.length} workflows</small></span>
                    </button>
                    {workflowOrganization.folders.map((folder) => (
                      <button type="button" className={`workflow-folder-card ${workflowFolderFilter === folder.id ? 'selected' : ''}`} key={folder.id} onClick={() => { setWorkflowFolderFilter(folder.id); setWorkflowPage(1) }}>
                        <Icon name="grid" size={20} />
                        <span><strong>{folder.name}</strong><small>{workflows.filter((item) => workflowOrganization.assignments[item.id] === folder.id).length} workflows</small></span>
                      </button>
                    ))}
                    <button type="button" className="workflow-folder-card add-folder-card" onClick={() => { setNewFolderName(''); setCreateFolderOpen(true) }}>
                      <Icon name="plus" size={20} />
                      <span><strong>Add New Folder</strong><small>Organize workflows</small></span>
                    </button>
                  </div>
                  <div className="section-heading workflow-list-heading">
                    <h2>{workflowFolderFilter === 'all' ? 'Workflows' : workflowOrganization.folders.find((folder) => folder.id === workflowFolderFilter)?.name || 'Folder'}</h2>
                    <label className="small-search">
                      <Icon name="search" />
                      <input
                        value={search}
                        onChange={(e) => { setSearch(e.target.value); setWorkflowPage(1) }}
                        placeholder="Search workflow…"
                      />
                    </label>
                    {canCreateWorkflow && (
                      <button
                        className="button button-outline"
                        onClick={() => setWorkflowModal(true)}
                      >
                        <Icon name="plus" /> Add New Workflow
                      </button>
                    )}
                  </div>
                  {matchedWorkflows.length ? (
                    <>
                    <div className="workflow-card-grid" ref={workflowGridRef}>
                      {visibleWorkflows.map((item, index) => (
                        <article className="reference-workflow-card" key={item.id}>
                          <button className="workflow-card-open" type="button" onClick={() => openWorkflow(item)}>
                          <span className={`workflow-glyph glyph-${index % 4}`}>
                            <Icon name="spark" />
                          </span>
                          <strong>{item.name}</strong>
                          <small>
                            {item.description ||
                              `Draft · revision ${item.revision}`}
                          </small>
                          <span
                            className={`status-badge ${item.status === 'published' ? 'status-live' : 'status-draft'}`}
                          >
                            <i />
                            {item.status === 'published' ? 'Active' : 'Draft'}
                          </span>
                          </button>
                          <WorkflowActions
                            workflow={item}
                            onRename={(name, description) => updateWorkflowDetails(item, name, description)}
                            onDelete={deleteWorkflowItem}
                            onToggle={toggleWorkflow}
                            onFolder={moveWorkflowToFolder}
                            onCreateFolder={createWorkflowFolder}
                            folders={workflowOrganization.folders}
                            folderId={workflowOrganization.assignments[item.id] || ''}
                            activity={notifications.filter((entry) => entry.resource_id === item.id).map((entry) => ({
                              id: entry.id,
                              title: humanizeKind(entry.kind),
                              detail: entry.resource_type,
                              created_at: entry.created_at,
                            }))}
                          />
                        </article>
                      ))}
                    </div>
                    <div className="workflow-pagination-wrap">
                      <Pagination
                        page={workflowPage}
                        pageCount={workflowPageCount}
                        onPageChange={setWorkflowPage}
                        ariaLabel="Workflow pages"
                        caption={`Showing ${(workflowPage - 1) * workflowPageSize + 1} to ${Math.min(workflowPage * workflowPageSize, matchedWorkflows.length)} of ${matchedWorkflows.length} workflows`}
                      />
                    </div>
                    </>
                  ) : (
                    <div className="reference-empty">
                      <h3>No workflows yet</h3>
                      <p>Create your first workflow to get started.</p>
                      {canCreateWorkflow && (
                        <button
                          className="button button-primary"
                          onClick={() => setWorkflowModal(true)}
                        >
                          <Icon name="plus" /> New Workflow
                        </button>
                      )}
                    </div>
                  )}
                </section>
              )}
              {tab === 'notifications' && (
                <NotificationsPage
                  notifications={notifications.filter(
                    (item) => item.workspace_id === workspace.id,
                  )}
                  reload={loadNotifications}
                  onReadAll={markAllRead}
                />
              )}
              {tab === 'activity' && (
                <ActivityPage
                  notifications={notifications.filter(
                    (item) => item.workspace_id === workspace.id,
                  )}
                  activity={[
                    ...workspaceAuditActivity,
                    ...workspaceActivity.filter((item) =>
                      ['workspace.folder_created', 'workflow.folder_changed'].includes(item.kind),
                    ),
                  ]}
                  workflows={workflows}
                  workspace={workspace}
                  members={members}
                  currentUser={user}
                />
              )}
              {tab === 'members' && (
                <section className="reference-section member-layout">
                  <WorkspaceRoleManager
                    roles={workspaceRoles}
                    permissions={workspacePermissions}
                    canManage={Boolean(workspaceMembership?.can_manage_roles)}
                    loading={rolesLoading}
                    onSave={saveWorkspaceRole}
                  />
                  <div className="reference-card members-card">
                    <div className="section-heading">
                      <h2>Members</h2>
                      {workspaceMembership?.permissions?.includes('members.invite') && (
                        <form className="invite-form" onSubmit={inviteMember}>
                          <input
                            type="email"
                            required
                            value={inviteEmail}
                            onChange={(e) => setInviteEmail(e.target.value)}
                            placeholder="Enter email address"
                          />
                          <button className="button button-primary">
                            Invite
                          </button>
                        </form>
                      )}
                    </div>
                    {visibleMembers.map((member) => {
                      const canEditRole =
                        workspaceRoles.length > 0 &&
                        workspaceMembership?.permissions?.includes('members.assign_role') &&
                        member.user_id !== user.id &&
                        member.role_id !== 'owner'
                      const canRemoveMember =
                        workspaceMembership?.permissions?.includes('members.remove') &&
                        member.user_id !== user.id &&
                        !['owner', 'admin'].includes(member.role_id)
                      const canOpenMemberMenu = canEditRole || canRemoveMember

                      return (
                        <div className="member-row" key={member.user_id}>
                        <span className="member-avatar">
                          {member.name?.slice(0, 1)?.toUpperCase() || 'U'}
                        </span>
                        <div>
                          <strong>{member.name}</strong>
                          <small>{member.email}</small>
                        </div>
                        <span className={`role-badge ${member.role_id === 'owner' ? 'owner-badge' : ''}`}>
                          {member.role}
                        </span>
                        {canOpenMemberMenu && (
                          <div className="member-actions-menu" ref={memberActionsRef}>
                            <button
                              className="icon-button member-actions-trigger"
                              type="button"
                              aria-label={`Actions for ${member.name || member.email}`}
                              aria-haspopup="menu"
                              aria-expanded={openMemberMenuId === member.user_id}
                              onClick={() => setOpenMemberMenuId((current) => current === member.user_id ? '' : member.user_id)}
                            >
                              <Icon name="dotsVertical" size={17} />
                            </button>
                            {openMemberMenuId === member.user_id && (
                              <div className="member-actions-popover" role="menu">
                                {canEditRole && (
                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => {
                                      setEditingMemberRole(member)
                                      setOpenMemberMenuId('')
                                    }}
                                  >
                                    <Icon name="edit" size={14} /> Edit role
                                  </button>
                                )}
                                {canRemoveMember && (
                                  <button
                                    className="danger-action"
                                    type="button"
                                    role="menuitem"
                                    onClick={() => {
                                      setRemovingMember(member)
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
                    {!memberRows.length && (
                      <p className="muted">No members to show.</p>
                    )}
                    {memberRows.length > membersPageSize && (
                      <Pagination
                        page={membersPage}
                        pageCount={membersPageCount}
                        onPageChange={setMembersPage}
                        ariaLabel="Member pages"
                        className="members-pagination"
                        caption={`Showing ${(membersPage - 1) * membersPageSize + 1} to ${Math.min(membersPage * membersPageSize, memberRows.length)} of ${memberRows.length} members`}
                      />
                    )}
                  </div>
                </section>
              )}
              {tab === 'settings' && (
                <section className="reference-section">
                  <h2>Workspace Settings</h2>
                  <div className="workspace-settings-layout">
                    {canUpdateWorkspace && (
                      <form
                        className="reference-card create-form settings-form"
                        onSubmit={updateWorkspace}
                      >
                        <h3>Workspace details</h3>
                        <label>
                          Workspace Name
                          <input
                            required
                            maxLength={100}
                            value={workspaceForm.name}
                            onChange={(e) =>
                              setWorkspaceForm({
                                ...workspaceForm,
                                name: e.target.value,
                              })
                            }
                          />
                        </label>
                        <label>
                          Description
                          <textarea
                            rows={4}
                            value={workspaceForm.description}
                            onChange={(e) =>
                              setWorkspaceForm({
                                ...workspaceForm,
                                description: e.target.value,
                              })
                            }
                          />
                        </label>
                        <button className="button button-primary" disabled={busy}>
                          {busy ? 'Saving…' : 'Save changes'}
                        </button>
                      </form>
                    )}
                    {canManageJoinCode && (
                      <WorkspaceInvitationCode workspaceId={workspaceId} />
                    )}
                    {workspaceMembership?.workspace_id === workspaceId &&
                      !canUpdateWorkspace &&
                      !canManageJoinCode && (
                      <p className="muted">You don’t have permission to manage workspace settings.</p>
                      )}
                  </div>
                </section>
              )}
            </>
          )}

          {page === 'editor' && (
            <section className="editor-page">
              <button
                className="back-link"
                onClick={() => {
                  setPage('workspace')
                  setTab('workflows')
                }}
              >
                ← &nbsp; Workflows
              </button>
              <div className="editor-heading">
                <div className="workspace-card-icon">
                  <Icon name="spark" />
                </div>
                <div>
                  <h1>
                    {canvas?.workflow?.name ||
                      selectedWorkflow?.name ||
                      'Workflow'}
                  </h1>
                  <p>
                    Draft revision{' '}
                    {canvas?.workflow?.revision ||
                      selectedWorkflow?.revision ||
                      1}
                  </p>
                </div>
                {canEditWorkflow && <div className="editor-actions">
                  <button
                    className="button button-outline"
                    onClick={() =>
                      api(`/api/workflows/${selectedWorkflow.id}/validate`, {
                        method: 'POST',
                      })
                        .then(() => setNotice('Workflow validation completed.'))
                        .catch((err) => setError(err.message))
                    }
                  >
                    Test Workflow
                  </button>
                  <button
                    className="button button-outline"
                    onClick={() => workflowBuilderRef.current?.saveChanges()}
                    disabled={!workflowDirty || !canvas}
                  >
                    Save
                  </button>
                  <button
                    className="button button-primary"
                    onClick={() =>
                      setNotice(
                        'Publishing is available from the workflow API after the workflow is configured.',
                      )
                    }
                  >
                    Publish
                  </button>
                  <WorkflowActions
                    workflow={canvas?.workflow || selectedWorkflow}
                    onRename={renameWorkflow}
                    onDelete={deleteWorkflow}
                    onToggle={toggleWorkflow}
                    onFolder={moveWorkflowToFolder}
                    onCreateFolder={createWorkflowFolder}
                    folders={workflowOrganization.folders}
                    folderId={workflowOrganization.assignments[(canvas?.workflow || selectedWorkflow)?.id] || ''}
                    activity={notifications.filter((entry) => entry.resource_id === (canvas?.workflow || selectedWorkflow)?.id).map((entry) => ({
                      id: entry.id,
                      title: humanizeKind(entry.kind),
                      detail: entry.resource_type,
                      created_at: entry.created_at,
                    }))}
                  />
                </div>}
              </div>
              <WorkflowBuilder
                ref={workflowBuilderRef}
                workflowId={routeWorkflowId || selectedWorkflow?.id}
                canvas={canvas}
                onCanvasChange={setCanvas}
                readOnly={!canEditWorkflow}
                onDirtyChange={(dirty) => {
                  workflowDirtyRef.current = dirty
                  setWorkflowDirty(dirty)
                }}
                onSaved={(savedCanvas) => {
                  const workflowName = savedCanvas.workflow?.name || selectedWorkflow?.name || 'Workflow'
                  recordWorkspaceActivity(
                    'workflow.canvas_saved',
                    `Saved changes to “${workflowName}”`,
                    savedCanvas.workflow?.id || routeWorkflowId,
                  )
                }}
              />
            </section>
          )}

          {page === 'settings' && (
            <section className="reference-section">
              <h1>Settings</h1>
              <article className="reference-card account-settings">
                <h2>Account</h2>
                <p>{user.name}</p>
                <small>{user.email}</small>
                <button
                  className="button button-outline"
                  type="button"
                  onClick={() => {
                    if (window.confirm('Are you sure you want to sign out?')) {
                      signOut()
                    }
                  }}
                >
                  Sign out
                </button>
              </article>
            </section>
          )}

          {page === 'profile' && (
            <ProfilePage
              user={user}
              avatar={profileAvatar}
              onAvatarChange={(value) => {
                localStorage.setItem('ai-workflow-profile-avatar', value)
                setProfileAvatar(value)
              }}
              onUpdateProfile={updateProfile}
              onChangePassword={changePassword}
              onSignOut={signOut}
            />
          )}
        </div>
      </main>
      {workflowModal && (
        <CreateModal
          kind="workflow"
          onClose={() => setWorkflowModal(false)}
          onCreate={createWorkflow}
        />
      )}
      {createFolderOpen && (
        <div className="modal-backdrop workflow-dialog-backdrop" onMouseDown={(event) => event.target === event.currentTarget && setCreateFolderOpen(false)}>
          <section className="modal workspace-action-dialog workflow-action-dialog" role="dialog" aria-modal="true" aria-labelledby="create-workflow-folder-title">
            <div className="modal-head">
              <h2 id="create-workflow-folder-title">Create workflow folder</h2>
              <button className="icon-button close-button" type="button" onClick={() => setCreateFolderOpen(false)} aria-label="Close">
                <Icon name="close" size={16} />
              </button>
            </div>
            <form className="modal-form workspace-action-form" onSubmit={(event) => {
              event.preventDefault()
              try {
                createWorkflowFolder(newFolderName)
                setNewFolderName('')
                setCreateFolderOpen(false)
                setNotice('Folder created.')
              } catch (err) {
                setError(err.message)
              }
            }}>
              <label>
                Folder name
                <input autoFocus required maxLength={80} value={newFolderName} onChange={(event) => setNewFolderName(event.target.value)} />
              </label>
              <div className="modal-actions">
                <button className="button button-subtle" type="button" onClick={() => setCreateFolderOpen(false)}>Cancel</button>
                <button className="button button-primary">Create folder</button>
              </div>
            </form>
          </section>
        </div>
      )}
      {editingWorkspace && (
        <WorkspaceRenameDialog
          workspace={editingWorkspace}
          busy={workspaceActionBusy}
          onClose={() => setEditingWorkspace(null)}
          onSave={renameWorkspace}
        />
      )}
      {deletingWorkspace && (
        <WorkspaceDeleteDialog
          workspace={deletingWorkspace}
          busy={workspaceActionBusy}
          onClose={() => setDeletingWorkspace(null)}
          onConfirm={deleteWorkspace}
        />
      )}
      {removingMember && (
        <MemberRemoveDialog
          member={removingMember}
          busy={workspaceActionBusy}
          onClose={() => setRemovingMember(null)}
          onConfirm={removeWorkspaceMember}
        />
      )}
      {editingMemberRole && (
        <MemberRoleDialog
          member={editingMemberRole}
          roles={workspaceRoles.filter((role) => role.id !== 'owner')}
          busy={workspaceActionBusy}
          onClose={() => setEditingMemberRole(null)}
          onSave={async (member, roleId) => {
            setWorkspaceActionBusy(true)
            try {
              await assignWorkspaceRole(member.user_id, roleId)
            } finally {
              setWorkspaceActionBusy(false)
            }
          }}
        />
      )}
      {showUnsavedPrompt && (
        <div className="modal-backdrop workspace-action-backdrop">
          <section className="modal workspace-action-dialog" role="dialog" aria-modal="true" aria-labelledby="unsaved-workflow-title">
            <div className="modal-head">
              <h2 id="unsaved-workflow-title">Unsaved workflow changes</h2>
            </div>
            <div className="modal-form workspace-action-form">
              <p>Save your changes before leaving this workflow?</p>
              <div className="modal-actions">
                <button type="button" className="button button-subtle" onClick={cancelPendingNavigation}>Cancel</button>
                <button type="button" className="button button-danger" onClick={leaveWithoutSaving}>Leave without saving</button>
                <button type="button" className="button button-primary" onClick={saveAndContinueNavigation}>Save and leave</button>
              </div>
            </div>
          </section>
        </div>
      )}
    </div>
  )
}
