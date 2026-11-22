import React, {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { api, apiStream, refreshAccessToken } from '../api'
import { workflowErrorMessage } from '../components/WorkflowConfigurationError'
import { useAuth } from '../auth/AuthContext'
import { CreateModal } from '../components/CreateModal'
import { DialogShell } from '../components/DialogShell'
import { WorkspaceActivityDialog } from '../components/WorkspaceActivityDialog'
import WorkflowAiBuilderDialog from '../components/WorkflowAiBuilderDialog'
import WorkflowAiEditDialog from '../components/WorkflowAiEditDialog'
import WorkflowAnalyticsPanel from '../components/WorkflowAnalyticsPanel'
import {
  LogoColorPicker,
  logoColorPresets,
} from '../components/LogoColorPicker'
import { Icon } from '../components/Icon'
import { WorkflowActions } from '../components/WorkflowActions'
import { WorkflowLogoDialog } from '../components/WorkflowLogoDialog'
import {
  MemberRemoveDialog,
  MemberRoleDialog,
  WorkspaceDeleteDialog,
  WorkspaceRenameDialog,
} from '../components/WorkspaceActionDialogs'
import { WorkspaceCard } from '../components/WorkspaceCard'
import { WorkspaceInvitationCode } from '../components/WorkspaceInvitationCode'
import WorkspaceCredentials from '../components/WorkspaceCredentials'
import WorkspaceMembersPage from './WorkspaceMembersPage'
import WorkspaceWorkflowsPage from './WorkspaceWorkflowsPage'
import WorkspaceTasksPage from './WorkspaceTasksPage'
import ProfilePage from './ProfilePage'
import { NotificationsPage } from './NotificationsPage'
import { WorkspaceActivityPage } from './WorkspaceActivityPage'
import { WorkspaceDashboardPage } from './WorkspaceDashboardPage'
import WorkflowBuilder from './WorkflowBuilder'
import { TaskWorkflowExecution } from '../components/TaskWorkflowExecution'
import MyWorkspacesPage from './MyWorkspacesPage'
import HelpCenterPage from './HelpCenterPage'
import SettingsPage from './SettingsPage'
import { useWorkspaceStats } from '../hooks/useWorkspaceStats'
import { formatDate, humanizeKind } from '../utils/format'
import {
  orderNodesByFlow,
  workflowNodeOrder,
} from '../utils/workflowNodeOrder'

const defaultSiteAppearance = {
  accentColor: '#6956d8',
  darkMode: false,
}

function readSiteAppearance() {
  try {
    return {
      ...defaultSiteAppearance,
      ...JSON.parse(
        localStorage.getItem('ai-workflow-site-appearance') || '{}',
      ),
    }
  } catch {
    return defaultSiteAppearance
  }
}

const workspaceTabs = [
  'dashboard',
  'workflows',
  'tasks',
  'notifications',
  'activity',
  'members',
  'credentials',
  'settings',
]

function routeFromLocation() {
  const parts = window.location.pathname
    .split('/')
    .filter(Boolean)
    .map((part) => decodeURIComponent(part))

  if (parts[0] !== 'workspaces') {
    return {
      page: ['settings', 'profile', 'help', 'notifications'].includes(parts[0])
        ? parts[0]
        : 'home',
    }
  }
  if (parts[1] === 'new') return { page: 'create' }
  if (!parts[1]) return { page: 'workspaces' }
  if (parts[2] === 'workflows' && parts[3]) {
    const version = Number.parseInt(
      new URLSearchParams(window.location.search).get('version'),
      10,
    )
    return {
      page: 'editor',
      workspaceId: parts[1],
      workflowId: parts[3],
      workflowVersion:
        Number.isInteger(version) && version > 0 ? version : null,
    }
  }
  return {
    page: 'workspace',
    workspaceId: parts[1],
    tab: workspaceTabs.includes(parts[2]) ? parts[2] : 'dashboard',
  }
}

function routePath(
  page,
  workspaceId,
  tab = 'dashboard',
  workflowId = '',
  workflowVersion = null,
) {
  if (page === 'workspaces') return '/workspaces'
  if (page === 'create') return '/workspaces/new'
  if (page === 'settings') return '/settings'
  if (page === 'profile') return '/profile'
  if (page === 'help') return '/help'
  if (page === 'notifications') return '/notifications'
  if (page === 'workspace' && workspaceId) {
    return `/workspaces/${encodeURIComponent(workspaceId)}/${tab}`
  }
  if (page === 'editor' && workspaceId && workflowId) {
    const path = `/workspaces/${encodeURIComponent(workspaceId)}/workflows/${encodeURIComponent(workflowId)}`
    return workflowVersion
      ? `${path}?version=${encodeURIComponent(workflowVersion)}`
      : path
  }
  return '/'
}

export default function AppShell({ session }) {
  const { signOut, signOutAll, updateProfile, changePassword } = useAuth()
  const user = session?.user || {}
  const [initialRoute] = useState(routeFromLocation)
  const [siteAppearance, setSiteAppearance] = useState(readSiteAppearance)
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
  const [routeWorkflowVersion, setRouteWorkflowVersion] = useState(
    initialRoute.workflowVersion || null,
  )
  const routeStateRef = useRef({
    page: initialRoute.page,
    tab: initialRoute.tab || 'dashboard',
    workspaceId: initialRoute.workspaceId || '',
    workflowId: initialRoute.workflowId || '',
  })
  const [workflows, setWorkflows] = useState([])
  const [, setWorkflowLogoRevision] = useState(0)
  const [workflowLogoDialogOpen, setWorkflowLogoDialogOpen] = useState(false)
  const [workflowTriggerStatuses, setWorkflowTriggerStatuses] = useState({})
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
  const [unreadNotificationCount, setUnreadNotificationCount] = useState(0)
  const [homeActivity, setHomeActivity] = useState([])
  const [homeActivityLoading, setHomeActivityLoading] = useState(false)
  const [homeActivityError, setHomeActivityError] = useState(false)
  const [homeActivityOpen, setHomeActivityOpen] = useState(false)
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
  const [canvasLoading, setCanvasLoading] = useState(false)
  const [canvasLoadError, setCanvasLoadError] = useState('')
  const [canvasLoadAttempt, setCanvasLoadAttempt] = useState(0)
  const workflowBuilderRef = useRef(null)
  const workflowDirtyRef = useRef(false)
  const pendingWorkflowNavigationRef = useRef(null)
  const [workflowDirty, setWorkflowDirty] = useState(false)
  const [showUnsavedPrompt, setShowUnsavedPrompt] = useState(false)
  const [search, setSearch] = useState('')
  const [busy, setBusy] = useState(false)
  const [publishing, setPublishing] = useState(false)
  const [taskViewer, setTaskViewer] = useState(
    () => window.history.state?.taskViewer || null,
  )
  useEffect(() => {
    window.history.replaceState(
      { ...window.history.state, taskViewer },
      '',
      window.location.href,
    )
  }, [taskViewer])
  const [restoringVersion, setRestoringVersion] = useState(false)
  const [confirmRestoreVersion, setConfirmRestoreVersion] = useState(false)
  const [testingWorkflow, setTestingWorkflow] = useState(false)
  const [testRun, setTestRun] = useState(null)
  const [workflowAnalyticsOpen, setWorkflowAnalyticsOpen] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [workspaceForm, setWorkspaceForm] = useState({
    name: '',
    description: '',
  })
  const [workspaceIcon, setWorkspaceIcon] = useState('layers')
  const [workspaceBorderColor, setWorkspaceBorderColor] = useState(
    logoColorPresets[0].border,
  )
  const [workspaceBackgroundColor, setWorkspaceBackgroundColor] = useState(
    logoColorPresets[0].background,
  )
  const [workspaceSettingsBorderColor, setWorkspaceSettingsBorderColor] =
    useState(logoColorPresets[0].border)
  const [
    workspaceSettingsBackgroundColor,
    setWorkspaceSettingsBackgroundColor,
  ] = useState(logoColorPresets[0].background)
  const [workflowModal, setWorkflowModal] = useState(false)
  const [workflowAiBuilderOpen, setWorkflowAiBuilderOpen] = useState(false)
  const [workflowAiEditOpen, setWorkflowAiEditOpen] = useState(false)
  const [editingWorkspace, setEditingWorkspace] = useState(null)
  const [deletingWorkspace, setDeletingWorkspace] = useState(null)
  const [removingMember, setRemovingMember] = useState(null)
  const [editingMemberRole, setEditingMemberRole] = useState(null)
  const [openMemberMenuId, setOpenMemberMenuId] = useState('')
  const [workspaceActionBusy, setWorkspaceActionBusy] = useState(false)
  const [inviteEmail, setInviteEmail] = useState('')
  const [sidebarCollapsed, setSidebarCollapsed] = useState(
    () => localStorage.getItem('ai-workflow-sidebar-collapsed') === 'true',
  )
  const [profileMenuOpen, setProfileMenuOpen] = useState(false)
  const [profileAvatar, setProfileAvatar] = useState(
    () => localStorage.getItem('ai-workflow-profile-avatar') || '',
  )

  useEffect(() => {
    localStorage.setItem(
      'ai-workflow-site-appearance',
      JSON.stringify(siteAppearance),
    )
    document.documentElement.classList.toggle(
      'site-dark-mode',
      siteAppearance.darkMode,
    )
    document.documentElement.style.setProperty(
      '--site-accent',
      siteAppearance.accentColor,
    )
  }, [siteAppearance])

  const workspace =
    workspaces.find((item) => item.id === workspaceId) || workspaces[0]
  const workspacePrefs = workspace
    ? JSON.parse(
        localStorage.getItem(`ai-workflow-workspace-style:${workspace.id}`) ||
          'null',
      ) || {}
    : {}
  const activeWorkflowForHeader = canvas?.workflow || selectedWorkflow
  let workflowLogoPrefs = {}
  if (activeWorkflowForHeader?.id) {
    try {
      workflowLogoPrefs =
        JSON.parse(
          localStorage.getItem(
            `ai-workflow-workflow-style:${activeWorkflowForHeader.id}`,
          ) || '{}',
        ) || {}
    } catch {
      workflowLogoPrefs = {}
    }
  }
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
  function saveWorkflowLogo(workflow, style) {
    localStorage.setItem(
      `ai-workflow-workflow-style:${workflow.id}`,
      JSON.stringify(style),
    )
    setWorkflowLogoRevision((revision) => revision + 1)
  }
  const workspaceStats = useWorkspaceStats(workspacesForStats)
  const firstName = user.name?.split(' ')[0] || 'there'
  const unreadCount = unreadNotificationCount
  routeStateRef.current = {
    page,
    tab,
    workspaceId,
    workflowId: routeWorkflowId,
    workflowVersion: routeWorkflowVersion,
  }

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
    navigate(
      pending.page,
      pending.tab,
      pending.workspaceId,
      pending.workflowId,
      true,
      pending.workflowVersion,
    )
  }

  function leaveWithoutSaving() {
    const pending = pendingWorkflowNavigationRef.current
    if (!pending) return
    workflowBuilderRef.current?.discardChanges()
    pendingWorkflowNavigationRef.current = null
    setShowUnsavedPrompt(false)
    navigate(
      pending.page,
      pending.tab,
      pending.workspaceId,
      pending.workflowId,
      true,
      pending.workflowVersion,
    )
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
    workflowVersion = null,
  ) {
    const path = routePath(
      nextPage,
      nextWorkspaceId,
      nextTab,
      workflowId,
      workflowVersion,
    )
    if (pendingWorkflowNavigationRef.current && !force) return
    const currentLocation = `${window.location.pathname}${window.location.search}`
    if (
      !force &&
      page === 'editor' &&
      workflowDirtyRef.current &&
      path !== currentLocation
    ) {
      pendingWorkflowNavigationRef.current = {
        page: nextPage,
        tab: nextTab,
        workspaceId: nextWorkspaceId,
        workflowId,
        workflowVersion,
      }
      setShowUnsavedPrompt(true)
      return
    }
    if (force) {
      workflowDirtyRef.current = false
      setWorkflowDirty(false)
    }
    if (currentLocation !== path) window.history.pushState({}, '', path)
    setPageState(nextPage)
    setTaskViewer(null)
    setTabState(nextTab)
    setRouteWorkflowId(workflowId)
    setRouteWorkflowVersion(workflowVersion)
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
        const currentPath = routePath(
          current.page,
          current.workspaceId,
          current.tab,
          current.workflowId,
          current.workflowVersion,
        )
        window.history.pushState({}, '', currentPath)
        pendingWorkflowNavigationRef.current = {
          page: route.page,
          tab: route.tab || 'dashboard',
          workspaceId: route.workspaceId || workspaceId,
          workflowId: route.workflowId || '',
          workflowVersion: route.workflowVersion || null,
        }
        setShowUnsavedPrompt(true)
        return
      }
      setPageState(route.page)
      setTaskViewer(window.history.state?.taskViewer || null)
      setTabState(route.tab || 'dashboard')
      setRouteWorkflowId(route.workflowId || '')
      setRouteWorkflowVersion(route.workflowVersion || null)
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
    setReceivedInvitations(
      (items || []).filter((item) => item.status === 'pending'),
    )
  }

  async function loadWorkflows(id) {
    if (!id) {
      setWorkflows([])
      return []
    }
    const items =
      (await api(
        `/api/workspaces/${encodeURIComponent(id)}/workflows?limit=100`,
      )) || []
    setWorkflows(items)
    return items
  }

  async function loadNotifications() {
    const [items, count] = await Promise.all([
      api('/api/notifications?limit=100'),
      api('/api/notifications/unread-count'),
    ])
    setNotifications(items || [])
    setUnreadNotificationCount(count?.unread_count ?? 0)
  }

  useEffect(() => {
    if (!user?.id && !user?.user_id) return undefined
    const controller = new AbortController()
    let active = true
    let reconnectTimer
    async function connect() {
      try {
        const response = await apiStream('/api/notifications/stream', {
          signal: controller.signal,
        })
        const reader = response.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        while (active) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          const events = buffer.split(/\r?\n\r?\n/)
          buffer = events.pop() || ''
          for (const eventText of events) {
            const eventName = eventText.match(/^event:\s*(.+)$/m)?.[1]?.trim()
            const dataLine = eventText.match(/^data:\s*(.+)$/m)?.[1]
            if (eventName === 'reauthenticate') {
              await refreshAccessToken().catch(() => {})
              continue
            }
            if (!dataLine) continue
            try {
              const data = JSON.parse(dataLine)
              if (Number.isFinite(data.unread_count))
                setUnreadNotificationCount(data.unread_count)
              if (
                data.refresh &&
                (page === 'notifications' || tab === 'notifications')
              ) {
                loadNotifications().catch(() => {})
              }
            } catch {
              // Ignore malformed stream hints and keep the connection alive.
            }
          }
        }
      } catch (error) {
        if (error.name === 'AbortError') return
      }
      if (active) reconnectTimer = window.setTimeout(connect, 1500)
    }
    void connect()
    return () => {
      active = false
      controller.abort()
      window.clearTimeout(reconnectTimer)
    }
  }, [user?.id, user?.user_id, page, tab])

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
      if (
        event.key === 'Escape' ||
        !event.target.closest?.('.member-actions-menu')
      ) {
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

  useEffect(() => {
    if (!profileMenuOpen) return undefined
    function closeProfileMenu(event) {
      if (
        event.key === 'Escape' ||
        !event.target.closest?.('.sidebar-profile-area')
      ) {
        setProfileMenuOpen(false)
      }
    }
    document.addEventListener('pointerdown', closeProfileMenu)
    document.addEventListener('keydown', closeProfileMenu)
    return () => {
      document.removeEventListener('pointerdown', closeProfileMenu)
      document.removeEventListener('keydown', closeProfileMenu)
    }
  }, [profileMenuOpen])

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
      const saved = JSON.parse(
        localStorage.getItem(`workflow-organization:${workspaceId}`) || 'null',
      )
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
        JSON.parse(
          localStorage.getItem(`workspace-activity:${workspaceId}`) || '[]',
        ),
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
    if (page !== 'home') return undefined
    if (!workspaces.length) {
      setHomeActivity([])
      setHomeActivityLoading(false)
      setHomeActivityError(false)
      return undefined
    }

    let active = true
    setHomeActivityLoading(true)
    setHomeActivityError(false)
    Promise.allSettled(
      workspaces.map(async (item) => {
        const events = await api(
          `/api/workspaces/${encodeURIComponent(item.id)}/activity?limit=100`,
        )
        return (events || []).map((event) => ({
          ...event,
          workspace_id: item.id,
          workspace_name: item.name,
        }))
      }),
    ).then((results) => {
      if (!active) return
      setHomeActivity(
        results
          .filter((result) => result.status === 'fulfilled')
          .flatMap((result) => result.value)
          .sort(
            (left, right) =>
              new Date(right.created_at) - new Date(left.created_at),
          ),
      )
      setHomeActivityError(
        results.some((result) => result.status === 'rejected'),
      )
      setHomeActivityLoading(false)
    })

    return () => {
      active = false
    }
  }, [page, workspaces])
  useEffect(() => {
    if (!error && !notice) return undefined
    if (React.isValidElement(error)) return undefined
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
      (tab === 'members' ||
        tab === 'dashboard' ||
        tab === 'activity' ||
        tab === 'tasks') &&
      canReadMembers
    )
      api(
        `/api/workspaces/${encodeURIComponent(workspaceId)}/members?limit=100`,
      )
        .then(setMembers)
        .catch((err) => setError(err.message))
    else if (
      tab === 'members' ||
      tab === 'dashboard' ||
      tab === 'activity' ||
      tab === 'tasks'
    )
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
    setTestRun(null)
  }, [routeWorkflowId, routeWorkflowVersion])

  useEffect(() => {
    if (page !== 'editor' || !routeWorkflowId) return
    let cancelled = false
    setCanvasLoading(true)
    setCanvasLoadError('')
    const canvasUrl = routeWorkflowVersion
      ? `/api/workflows/${encodeURIComponent(routeWorkflowId)}/versions/${encodeURIComponent(routeWorkflowVersion)}`
      : `/api/workflows/${encodeURIComponent(routeWorkflowId)}/canvas`
    api(canvasUrl)
      .then((result) => {
        if (!cancelled) {
          setCanvas(
            routeWorkflowVersion
              ? {
                  workflow: {
                    id: result.workflow_id,
                    workspace_id: result.workspace_id,
                    name: result.name,
                    description: result.description,
                    status: 'active',
                    revision: result.published_revision,
                    published_version: result.version,
                  },
                  nodes: result.nodes || [],
                  edges: result.edges || [],
                  variables: result.variables || {},
                  node_definitions: result.node_definitions || [],
                }
              : result,
          )
          setCanvasLoading(false)
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err.message)
          setCanvas(null)
          setCanvasLoadError(err.message)
          setCanvasLoading(false)
        }
      })
    return () => {
      cancelled = true
    }
  }, [page, routeWorkflowId, routeWorkflowVersion, canvasLoadAttempt])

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
      recordWorkspaceActivity(
        'workspace.created',
        `Created workspace "${created.name}"`,
        created.id,
        created.id,
      )
      setWorkspaceId(created.id)
      localStorage.setItem('ai-workflow-workspace', created.id)
      localStorage.setItem(
        `ai-workflow-workspace-style:${created.id}`,
        JSON.stringify({
          icon: workspaceIcon,
          borderColor: workspaceBorderColor,
          backgroundColor: workspaceBackgroundColor,
        }),
      )
      setWorkspaceForm({ name: '', description: '' })
      navigate('workspace', 'dashboard', created.id)
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function createWorkflow(
    name,
    description,
    logoColors = logoColorPresets[0],
  ) {
    const created = await api(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/workflows`,
      {
        method: 'POST',
        body: JSON.stringify({ name, description: description || null }),
      },
    )
    setWorkflows((items) => [created, ...items])
    localStorage.setItem(
      `ai-workflow-workflow-style:${created.id}`,
      JSON.stringify(logoColors),
    )
    recordWorkspaceActivity(
      'workflow.created',
      `Created workflow "${created.name || name}"`,
      created.id,
    )
    if (
      workflowFolderFilter !== 'all' &&
      workflowOrganization.folders.some(
        (folder) => folder.id === workflowFolderFilter,
      )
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

  function handleAiWorkflowCreated(workflow) {
    setWorkflows((items) => [
      workflow,
      ...items.filter((item) => item.id !== workflow.id),
    ])
    setWorkflowAiBuilderOpen(false)
    navigate('editor', 'workflows', workspaceId, workflow.id, true)
  }

  async function openWorkflow(item) {
    setSelectedWorkflow(item)
    navigate('editor', 'workflows', workspaceId, item.id)
    setError('')
    setCanvas(null)
  }

  async function openWorkflowVersion(activityItem) {
    const workflowId = activityItem.workflow_id || activityItem.resource_id
    if (!workflowId) return
    let version = Number(activityItem.workflow_version)
    if (!Number.isInteger(version) || version < 1) {
      try {
        const versions = await api(
          `/api/workflows/${encodeURIComponent(workflowId)}/versions?limit=100`,
        )
        if (!versions?.length)
          throw new Error(
            'No published versions are available for this workflow.',
          )
        const eventTime = new Date(activityItem.created_at).getTime()
        const closest = versions.reduce((best, candidate) => {
          const distance = Math.abs(
            new Date(candidate.published_at).getTime() - eventTime,
          )
          return !best || distance < best.distance
            ? { version: candidate.version, distance }
            : best
        }, null)
        version = Number(closest?.version)
      } catch (err) {
        setError(
          err.message || 'Could not load the published workflow version.',
        )
        return
      }
    }
    if (!Number.isInteger(version) || version < 1) return
    const item = workflows.find((workflow) => workflow.id === workflowId)
    if (item) setSelectedWorkflow(item)
    setError('')
    setCanvas(null)
    navigate('editor', 'activity', workspaceId, workflowId, false, version)
  }

  async function restoreWorkflowVersion() {
    const workflow = workflows.find((item) => item.id === routeWorkflowId)
    if (
      !routeWorkflowId ||
      !routeWorkflowVersion ||
      !workflow ||
      restoringVersion
    )
      return
    setRestoringVersion(true)
    setError('')
    try {
      const restored = await api(
        `/api/workflows/${encodeURIComponent(routeWorkflowId)}/versions/${encodeURIComponent(routeWorkflowVersion)}/restore`,
        {
          method: 'POST',
          body: JSON.stringify({ revision: workflow.revision }),
        },
      )
      const updated = await loadWorkflows(workspaceId)
      const draft = updated.find((item) => item.id === routeWorkflowId)
      if (draft) setSelectedWorkflow(draft)
      setCanvas(restored)
      setNotice(
        `Version ${routeWorkflowVersion} restored to the workflow draft.`,
      )
      setConfirmRestoreVersion(false)
      navigate('editor', 'workflows', workspaceId, routeWorkflowId, false)
    } catch (err) {
      setError(err.message)
    } finally {
      setRestoringVersion(false)
    }
  }

  async function publishCurrentWorkflow() {
    const draft = canvas?.workflow || selectedWorkflow
    if (!draft?.id || publishing) return
    setPublishing(true)
    setError('')
    setNotice('')
    try {
      const saved = await workflowBuilderRef.current?.saveChanges()
      if (!saved)
        throw new Error(
          'Could not save the workflow changes. Fix the save error and try again.',
        )
      const currentCanvas = await api(
        `/api/workflows/${encodeURIComponent(draft.id)}/canvas`,
      )
      setCanvas(currentCanvas)
      const version = await api(
        `/api/workflows/${encodeURIComponent(draft.id)}/publish`,
        {
          method: 'POST',
          body: JSON.stringify({ revision: currentCanvas.workflow.revision }),
        },
      )
      const updatedWorkflows = await loadWorkflows(workspaceId)
      setSelectedWorkflow(
        updatedWorkflows.find((item) => item.id === draft.id) ||
          currentCanvas.workflow,
      )
      let notice = `Published version ${version.version}.`
      try {
        const activation = await api(
          `/api/workflows/${encodeURIComponent(draft.id)}/triggers`,
        )
        notice =
          activation.version === version.version
            ? `${notice} Active triggers now use version ${version.version}.`
            : `${notice} Triggers still use version ${activation.version}; check trigger permissions and API logs.`
      } catch (activationError) {
        if (activationError.status !== 404)
          notice = `${notice} Could not verify trigger version.`
      }
      setNotice(notice)
    } catch (err) {
      setError(workflowErrorMessage(err, canvas))
    } finally {
      setPublishing(false)
    }
  }

  async function runWorkflowTest() {
    const draft = canvas?.workflow || selectedWorkflow
    if (!draft?.id || testingWorkflow) return
    setTestingWorkflow(true)
    setTestRun(null)
    setError('')
    setNotice('')
    try {
      const saved = await workflowBuilderRef.current?.saveChanges()
      if (!saved)
        throw new Error(
          'Could not save the workflow changes. Fix the save error and try again.',
        )
      const currentCanvas = await api(
        `/api/workflows/${encodeURIComponent(draft.id)}/canvas`,
      )
      setCanvas(currentCanvas)
      const run = await api(
        `/api/workflows/${encodeURIComponent(draft.id)}/test-runs`,
        {
          method: 'POST',
          body: JSON.stringify({
            revision: currentCanvas.workflow.revision,
            request_key: crypto.randomUUID(),
            input: {},
          }),
        },
      )
      setTestRun(run)
      setNotice(`Test run ${run.status}.`)

      let latestRun = run
      for (
        let attempt = 0;
        attempt < 30 &&
        !['completed', 'failed', 'cancelled'].includes(latestRun.status);
        attempt += 1
      ) {
        await new Promise((resolve) => window.setTimeout(resolve, 1000))
        latestRun = await api(`/api/executions/${encodeURIComponent(run.id)}`)
        setTestRun(latestRun)
      }
      setNotice(
        ['completed', 'failed', 'cancelled'].includes(latestRun.status)
          ? `Test run ${latestRun.status}.`
          : `Test run is still ${latestRun.status}.`,
      )
    } catch (err) {
      setError(workflowErrorMessage(err, canvas))
    } finally {
      setTestingWorkflow(false)
    }
  }

  function updateWorkflowOrganization(update) {
    setWorkflowOrganization((current) => {
      const next = typeof update === 'function' ? update(current) : update
      if (workspaceId) {
        localStorage.setItem(
          `workflow-organization:${workspaceId}`,
          JSON.stringify(next),
        )
      }
      return next
    })
  }

  function recordWorkspaceActivity(
    kind,
    details,
    resourceId,
    targetWorkspaceId = workspaceId,
  ) {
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
    if (
      workflowOrganization.folders.some(
        (folder) => folder.name.toLowerCase() === trimmed.toLowerCase(),
      )
    ) {
      throw new Error('A folder with that name already exists.')
    }
    const folder = { id: crypto.randomUUID(), name: trimmed }
    updateWorkflowOrganization((current) => ({
      ...current,
      folders: [...current.folders, folder],
    }))
    recordWorkspaceActivity(
      'workspace.folder_created',
      `Created workflow folder "${trimmed}"`,
      folder.id,
    )
    return folder.id
  }

  function moveWorkflowToFolder(item, folderId) {
    updateWorkflowOrganization((current) => {
      const assignments = { ...current.assignments }
      if (folderId) assignments[item.id] = folderId
      else delete assignments[item.id]
      return { ...current, assignments }
    })
    const folderName = workflowOrganization.folders.find(
      (folder) => folder.id === folderId,
    )?.name
    recordWorkspaceActivity(
      'workflow.folder_changed',
      folderName
        ? `Added "${item.name}" to the "${folderName}" folder`
        : `Removed "${item.name}" from its folder`,
      item.id,
    )
  }

  async function toggleWorkflow(item, enabled) {
    if (!item.published_version)
      throw new Error('Publish this workflow before enabling its triggers.')
    const path = `/api/workflows/${encodeURIComponent(item.id)}/triggers`
    let activation
    try {
      activation = await api(path)
    } catch (err) {
      if (err.status !== 404) throw err
      activation = {
        revision: 0,
        version: item.published_version,
        enabled: false,
      }
    }
    const updated = await api(path, {
      method: 'PUT',
      body: JSON.stringify({
        revision: activation.revision,
        version: item.published_version,
        enabled,
      }),
    })
    setWorkflowTriggerStatuses((current) => ({
      ...current,
      [item.id]: Boolean(updated.enabled),
    }))
    recordWorkspaceActivity(
      enabled ? 'workflow.enabled' : 'workflow.disabled',
      `${enabled ? 'Enabled' : 'Disabled'} workflow "${item.name}"`,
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
    const updated = await api(
      `/api/workflows/${encodeURIComponent(workflow.id)}`,
      {
        method: 'PUT',
        body: JSON.stringify({
          name,
          description,
          revision: workflow.revision,
        }),
      },
    )
    setSelectedWorkflow(updated)
    setCanvas((current) =>
      current ? { ...current, workflow: updated } : current,
    )
    setWorkflows((items) =>
      items.map((item) => (item.id === updated.id ? updated : item)),
    )
    recordWorkspaceActivity(
      'workflow.updated',
      `Updated workflow details for "${updated.name}"`,
      updated.id,
    )
  }

  async function updateWorkflowDetails(item, name, description) {
    const updated = await api(`/api/workflows/${encodeURIComponent(item.id)}`, {
      method: 'PUT',
      body: JSON.stringify({ name, description, revision: item.revision }),
    })
    setWorkflows((items) =>
      items.map((entry) => (entry.id === updated.id ? updated : entry)),
    )
    if (selectedWorkflow?.id === updated.id) setSelectedWorkflow(updated)
    recordWorkspaceActivity(
      'workflow.updated',
      `Updated workflow details for "${updated.name}"`,
      updated.id,
    )
  }

  async function duplicateWorkflow(item) {
    const copied = await api(
      `/api/workflows/${encodeURIComponent(item.id)}/duplicate`,
      {
        method: 'POST',
        body: JSON.stringify({ name: `Copy of ${item.name}`.slice(0, 100) }),
      },
    )
    await loadWorkflows(workspaceId)
    setNotice(`Created a copy of "${item.name}".`)
    return copied
  }

  async function deleteWorkflow() {
    if (workflowDirtyRef.current) {
      throw new Error('Save the pending workflow changes before deleting it.')
    }
    const workflow = canvas?.workflow || selectedWorkflow
    if (!workflow?.id) throw new Error('Workflow details are still loading.')
    await api(`/api/workflows/${encodeURIComponent(workflow.id)}`, {
      method: 'DELETE',
      body: JSON.stringify({
        confirmation: 'DELETE',
        revision: workflow.revision,
      }),
    })
    recordWorkspaceActivity(
      'workflow.deleted',
      `Deleted workflow "${workflow.name}"`,
      workflow.id,
    )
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
    recordWorkspaceActivity(
      'workflow.deleted',
      `Deleted workflow "${item.name}"`,
      item.id,
    )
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
      recordWorkspaceActivity(
        'workspace.invitation_created',
        `Invited ${inviteEmail.trim()}`,
        workspaceId,
      )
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
      localStorage.setItem(
        `ai-workflow-workspace-style:${updated.id}`,
        JSON.stringify({
          ...(JSON.parse(
            localStorage.getItem(`ai-workflow-workspace-style:${updated.id}`) ||
              'null',
          ) || {}),
          borderColor: workspaceSettingsBorderColor,
          backgroundColor: workspaceSettingsBackgroundColor,
        }),
      )
      recordWorkspaceActivity(
        'workspace.updated',
        `Updated workspace "${updated.name}"`,
        updated.id,
      )
      setNotice('Workspace settings saved.')
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function renameWorkspace(item, changes) {
    setWorkspaceActionBusy(true)
    try {
      const updated = await api(
        `/api/workspaces/${encodeURIComponent(item.id)}`,
        {
          method: 'PUT',
          body: JSON.stringify({
            name: changes.name,
            description: changes.description || null,
          }),
        },
      )
      setWorkspaces((items) =>
        items.map((workspaceItem) =>
          workspaceItem.id === updated.id ? updated : workspaceItem,
        ),
      )
      const preferences =
        JSON.parse(
          localStorage.getItem(`ai-workflow-workspace-style:${updated.id}`) ||
            'null',
        ) || {}
      localStorage.setItem(
        `ai-workflow-workspace-style:${updated.id}`,
        JSON.stringify({
          ...preferences,
          borderColor: changes.borderColor,
          backgroundColor: changes.backgroundColor,
        }),
      )
      recordWorkspaceActivity(
        'workspace.updated',
        `Updated workspace "${updated.name}"`,
        updated.id,
      )
      if (workspaceId === item.id) {
        setWorkspaceForm({
          name: updated.name,
          description: updated.description || '',
        })
      }
      setEditingWorkspace(null)
      setNotice('Workspace updated.')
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
    const matchesFolder =
      workflowFolderFilter === 'all'
        ? true
        : workflowOrganization.assignments[item.id] === workflowFolderFilter
    return matchesSearch && matchesFolder
  })
  const workflowPageSize = workflowColumns * 3
  const workflowPageCount = Math.max(
    1,
    Math.ceil(matchedWorkflows.length / workflowPageSize),
  )
  const visibleWorkflows = matchedWorkflows.slice(
    (workflowPage - 1) * workflowPageSize,
    workflowPage * workflowPageSize,
  )
  const visiblePublishedWorkflowIds = visibleWorkflows
    .filter((item) => item.published_version)
    .map((item) => item.id)
    .join(',')
  const memberRows = members
  const membersPageSize = 10
  const membersPageCount = Math.max(
    1,
    Math.ceil(memberRows.length / membersPageSize),
  )
  const visibleMembers = memberRows.slice(
    (membersPage - 1) * membersPageSize,
    membersPage * membersPageSize,
  )

  useLayoutEffect(() => {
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
  const published = workflows.filter((item) =>
    Boolean(item.published_version),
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
  const hasConfirmedWorkspacePermission = (permission) =>
    workspaceMembership?.workspace_id === workspaceId &&
    (workspaceMembership?.is_owner ||
      workspaceMembership?.permissions?.includes(permission))
  const canEditWorkflow =
    workspaceMembership?.workspace_id === workspaceId &&
    (workspaceMembership?.is_owner ||
      workspaceMembership?.permissions?.includes('workflows.update'))
  const canPublishWorkflow =
    workspaceMembership?.workspace_id === workspaceId &&
    (workspaceMembership?.is_owner ||
      workspaceMembership?.permissions?.includes('workflows.publish'))
  const workflowMembershipReady =
    workspaceMembership?.workspace_id === workspaceId
  const canExecuteWorkflow =
    workspaceMembership?.workspace_id === workspaceId &&
    (workspaceMembership?.is_owner ||
      workspaceMembership?.permissions?.includes('workflows.execute'))
  useEffect(() => {
    if (
      page !== 'workspace' ||
      tab !== 'workflows' ||
      !workflowMembershipReady ||
      !visiblePublishedWorkflowIds
    )
      return undefined
    const workflowIds = visiblePublishedWorkflowIds.split(',')
    let active = true
    const controllers = []
    setWorkflowTriggerStatuses((current) => ({
      ...current,
      ...Object.fromEntries(workflowIds.map((id) => [id, 'checking'])),
    }))
    if (!canPublishWorkflow) {
      setWorkflowTriggerStatuses((current) => ({
        ...current,
        ...Object.fromEntries(workflowIds.map((id) => [id, 'no_access'])),
      }))
      return undefined
    }
    async function loadTriggerStatus(id) {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        if (!active) return
        const controller = new AbortController()
        controllers.push(controller)
        const timeout = window.setTimeout(() => controller.abort(), 5000)
        try {
          const activation = await api(
            `/api/workflows/${encodeURIComponent(id)}/triggers`,
            { signal: controller.signal },
          )
          if (active)
            setWorkflowTriggerStatuses((current) => ({
              ...current,
              [id]: Boolean(activation.enabled),
            }))
          return
        } catch (err) {
          if (!active) return
          if (err.status === 404) {
            setWorkflowTriggerStatuses((current) => ({
              ...current,
              [id]: false,
            }))
            return
          }
          if (err.status === 403) {
            setWorkflowTriggerStatuses((current) => ({
              ...current,
              [id]: 'no_access',
            }))
            return
          }
          const canRetry =
            attempt < 2 &&
            (err.status == null ||
              err.status === 409 ||
              err.status === 429 ||
              err.status >= 500)
          if (!canRetry) {
            setWorkflowTriggerStatuses((current) => ({
              ...current,
              [id]: 'unavailable',
            }))
            return
          }
          await new Promise((resolve) =>
            window.setTimeout(resolve, attempt === 0 ? 400 : 1000),
          )
          if (!active) return
        } finally {
          window.clearTimeout(timeout)
        }
      }
    }
    const queue = [...workflowIds]
    async function loadWorker() {
      while (active && queue.length) {
        const id = queue.shift()
        await loadTriggerStatus(id)
      }
    }
    const workerCount = Math.min(3, workflowIds.length)
    for (let index = 0; index < workerCount; index += 1) {
      void loadWorker()
    }
    return () => {
      active = false
      controllers.forEach((controller) => controller.abort())
    }
  }, [
    page,
    tab,
    workspaceId,
    workflowMembershipReady,
    canPublishWorkflow,
    visiblePublishedWorkflowIds,
  ])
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
    if (value === 'tasks')
      return (
        hasWorkspacePermission('workflows.read') &&
        (hasWorkspacePermission('tasks.manage') ||
          hasWorkspacePermission('tasks.work') ||
          hasWorkspacePermission('tasks.review'))
      )
    if (value === 'members') return hasWorkspacePermission('members.read')
    if (value === 'credentials')
      return (
        hasWorkspacePermission('credentials.manage') ||
        hasWorkspacePermission('credentials.use')
      )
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
    <div
      className={`app-shell reference-shell ${siteAppearance.darkMode ? 'site-dark-mode' : ''}`}
      style={{ '--site-accent': siteAppearance.accentColor }}
    >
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
            className={`nav-item ${page === 'notifications' ? 'active' : ''}`}
            onClick={() => setPage('notifications')}
          >
            <Icon name="bell" />
            <span className="nav-item-label">Notifications</span>
            {unreadCount > 0 && (
              <span className="nav-count">{unreadCount}</span>
            )}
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
            className={`support-link ${page === 'help' ? 'active' : ''}`}
            onClick={() => setPage('help')}
          >
            <Icon name="help" size={20} />
            <span className="support-label">Help &amp; Support</span>
          </button>
          <div className="sidebar-profile-area">
            <button
              className="profile-button"
              type="button"
              aria-label={
                profileMenuOpen ? 'Close account menu' : 'Open account menu'
              }
              title={sidebarCollapsed ? 'Account menu' : undefined}
              aria-expanded={profileMenuOpen}
              aria-haspopup="dialog"
              onClick={() => {
                if (sidebarCollapsed) {
                  setSidebarCollapsed((current) => {
                    if (current) {
                      localStorage.setItem(
                        'ai-workflow-sidebar-collapsed',
                        'false',
                      )
                    }
                    return false
                  })
                  setProfileMenuOpen(true)
                  return
                }
                setProfileMenuOpen((open) => !open)
              }}
            >
              <span className="profile-avatar">
                {profileAvatar ? (
                  <img src={profileAvatar} alt="" />
                ) : (
                  user.name?.slice(0, 1)?.toUpperCase() || 'A'
                )}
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
              <div
                className="profile-menu reference-profile-menu"
                role="dialog"
                aria-label="User profile"
              >
                <div className="reference-profile-summary">
                  <span className="profile-avatar">
                    {profileAvatar ? (
                      <img src={profileAvatar} alt="" />
                    ) : (
                      user.name?.slice(0, 1)?.toUpperCase() || 'A'
                    )}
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
      <main
        className={`main-area reference-main ${page === 'editor' ? 'workflow-editor-mode' : ''}`}
      >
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
                        ? 'Search your workspace, tasks, or integrations'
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
                        onClick={() => setHomeActivityOpen(true)}
                      >
                        Show all
                      </button>
                    </div>
                    {homeActivity.slice(0, 4).map((item) => (
                      <div className="activity-item" key={item.id}>
                        <span className="activity-icon">
                          <Icon name="clock" />
                        </span>
                        <div>
                          <strong>
                            {humanizeKind(item.kind.replaceAll('.', '_'))}
                          </strong>
                          <small>
                            {item.workspace_name} ·{' '}
                            {formatDate(item.created_at)}
                          </small>
                        </div>
                      </div>
                    ))}
                    {!homeActivity.length && (
                      <p className="muted">
                        {homeActivityLoading
                          ? 'Loading activity…'
                          : homeActivityError
                            ? 'Some workspace activity could not be loaded.'
                            : 'Activity will appear here as your teams work.'}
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
              {page === 'home' && homeActivityOpen && (
                <WorkspaceActivityDialog
                  items={homeActivity}
                  workspaces={workspaces}
                  loading={homeActivityLoading}
                  partialError={homeActivityError}
                  onClose={() => setHomeActivityOpen(false)}
                />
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
                &larr; Workspaces
              </button>
              <div className="create-title">
                <span
                  className="workspace-card-icon workflow-logo-edit-button"
                  style={{
                    borderColor: workspaceBorderColor,
                    backgroundColor: workspaceBackgroundColor,
                    color: workspaceBorderColor,
                  }}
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
                  <LogoColorPicker
                    borderColor={workspaceBorderColor}
                    backgroundColor={workspaceBackgroundColor}
                    onBorderColorChange={setWorkspaceBorderColor}
                    onBackgroundColorChange={setWorkspaceBackgroundColor}
                    icon={workspaceIcon}
                  />
                  <small>
                    Logo icon, border, and background colors are saved in this
                    browser.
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
                    {busy ? 'Creating' : 'Create Workspace'}{' '}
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
                    workspacePrefs.borderColor ||
                    workspacePrefs.color ||
                    workspacePrefs.backgroundColor
                      ? {
                          borderColor:
                            workspacePrefs.borderColor || workspacePrefs.color,
                          color:
                            workspacePrefs.borderColor || workspacePrefs.color,
                          backgroundColor: workspacePrefs.backgroundColor,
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
                    Created {formatDate(workspace.created_at)} <span></span>{' '}
                    Updated {formatDate(workspace.updated_at)} <span></span>{' '}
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
                      if (value === 'settings') {
                        setWorkspaceForm({
                          name: workspace.name,
                          description: workspace.description || '',
                        })
                        const preferences =
                          JSON.parse(
                            localStorage.getItem(
                              `ai-workflow-workspace-style:${workspace.id}`,
                            ) || 'null',
                          ) || {}
                        setWorkspaceSettingsBorderColor(
                          preferences.borderColor ||
                            preferences.color ||
                            logoColorPresets[0].border,
                        )
                        setWorkspaceSettingsBackgroundColor(
                          preferences.backgroundColor ||
                            logoColorPresets[0].background,
                        )
                      }
                    }}
                  >
                    {value[0].toUpperCase() + value.slice(1)}
                  </button>
                ))}
              </nav>
              {tab === 'dashboard' && (
                <WorkspaceDashboardPage
                  workspace={workspace}
                  workflows={workflows}
                  trend={trend}
                  counts={counts}
                  notifications={notifications.filter(
                    (item) => item.workspace_id === workspace.id,
                  )}
                  members={members}
                  onNavigate={setTab}
                  onCreate={
                    canCreateWorkflow ? () => setWorkflowModal(true) : undefined
                  }
                />
              )}
              {tab === 'workflows' && (
                <WorkspaceWorkflowsPage
                  workspaceId={workspaceId}
                  onImported={() => loadWorkflows(workspaceId)}
                  workflows={workflows}
                  folders={workflowOrganization.folders}
                  assignments={workflowOrganization.assignments}
                  folderFilter={workflowFolderFilter}
                  onFolderFilterChange={(value) => {
                    setWorkflowFolderFilter(value)
                    setWorkflowPage(1)
                  }}
                  search={search}
                  onSearchChange={(value) => {
                    setSearch(value)
                    setWorkflowPage(1)
                  }}
                  canCreateWorkflow={canCreateWorkflow}
                  onCreateWorkflow={() => setWorkflowModal(true)}
                  onOpenAiBuilder={() => setWorkflowAiBuilderOpen(true)}
                  matchedWorkflows={matchedWorkflows}
                  visibleWorkflows={visibleWorkflows}
                  workflowGridRef={workflowGridRef}
                  triggerStatuses={workflowTriggerStatuses}
                  onTriggerStatusChange={(id, enabled) =>
                    setWorkflowTriggerStatuses((current) => ({
                      ...current,
                      [id]: enabled,
                    }))
                  }
                  onOpenWorkflow={openWorkflow}
                  onOpenWorkflowVersion={openWorkflowVersion}
                  onRename={updateWorkflowDetails}
                  onLogoChange={saveWorkflowLogo}
                  onDelete={deleteWorkflowItem}
                  onDuplicateWorkflow={duplicateWorkflow}
                  canExecuteWorkflow={hasConfirmedWorkspacePermission(
                    'workflows.execute',
                  )}
                  onToggle={toggleWorkflow}
                  onMoveToFolder={moveWorkflowToFolder}
                  onCreateFolder={createWorkflowFolder}
                  notifications={notifications}
                  page={workflowPage}
                  pageCount={workflowPageCount}
                  pageSize={workflowPageSize}
                  onPageChange={setWorkflowPage}
                  onAddFolder={() => {
                    setNewFolderName('')
                    setCreateFolderOpen(true)
                  }}
                />
              )}
              {tab === 'tasks' && (
                <WorkspaceTasksPage
                  workspaceId={workspaceId}
                  workflows={workflows}
                  members={members}
                  userId={user.id || user.user_id}
                  canManage={hasConfirmedWorkspacePermission('tasks.manage')}
                  canWork={hasConfirmedWorkspacePermission('tasks.work')}
                  canExecuteWorkflow={hasConfirmedWorkspacePermission(
                    'workflows.execute',
                  )}
                  canReview={hasConfirmedWorkspacePermission('tasks.review')}
                  onOpenWorkflow={(task) => {
                    setError('')
                    setNotice('')
                    navigate(
                      'editor',
                      'tasks',
                      workspaceId,
                      task.workflow_id,
                      false,
                      task.workflow_version,
                    )
                    setTaskViewer(task)
                  }}
                />
              )}
              {tab === 'notifications' && (
                <NotificationsPage
                  notifications={notifications.filter(
                    (item) => item.workspace_id === workspace.id,
                  )}
                  workflows={workflows}
                  workspaces={[workspace]}
                  reload={loadNotifications}
                  onReadAll={markAllRead}
                />
              )}
              {tab === 'activity' && (
                <WorkspaceActivityPage
                  notifications={notifications.filter(
                    (item) => item.workspace_id === workspace.id,
                  )}
                  activity={[
                    ...workspaceAuditActivity,
                    ...workspaceActivity.filter((item) =>
                      [
                        'workspace.folder_created',
                        'workflow.folder_changed',
                      ].includes(item.kind),
                    ),
                  ]}
                  workflows={workflows}
                  workspace={workspace}
                  members={members}
                  currentUser={user}
                />
              )}
              {tab === 'members' && (
                <WorkspaceMembersPage
                  roles={workspaceRoles}
                  permissions={workspaceMembership?.permissions || []}
                  canManageRoles={Boolean(
                    workspaceMembership?.can_manage_roles,
                  )}
                  rolesLoading={rolesLoading}
                  onSaveRole={saveWorkspaceRole}
                  canInvite={Boolean(
                    workspaceMembership?.permissions?.includes(
                      'members.invite',
                    ),
                  )}
                  inviteEmail={inviteEmail}
                  onInviteEmailChange={setInviteEmail}
                  onInvite={inviteMember}
                  visibleMembers={visibleMembers}
                  memberRows={memberRows}
                  currentUserId={user.id}
                  openMemberMenuId={openMemberMenuId}
                  setOpenMemberMenuId={setOpenMemberMenuId}
                  onEditRole={setEditingMemberRole}
                  onRemoveMember={setRemovingMember}
                  page={membersPage}
                  pageCount={membersPageCount}
                  pageSize={membersPageSize}
                  onPageChange={setMembersPage}
                />
              )}
              {tab === 'credentials' && (
                <WorkspaceCredentials
                  workspaceId={workspaceId}
                  canManage={hasWorkspacePermission('credentials.manage')}
                />
              )}
              {tab === 'settings' && (
                <section className="reference-section">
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
                        <LogoColorPicker
                          borderColor={workspaceSettingsBorderColor}
                          backgroundColor={workspaceSettingsBackgroundColor}
                          onBorderColorChange={setWorkspaceSettingsBorderColor}
                          onBackgroundColorChange={
                            setWorkspaceSettingsBackgroundColor
                          }
                          icon={workspacePrefs.icon || 'layers'}
                        />
                        <button
                          className="button button-primary"
                          disabled={busy}
                        >
                          {busy ? 'Saving' : 'Save changes'}
                        </button>
                      </form>
                    )}
                    {canManageJoinCode && (
                      <WorkspaceInvitationCode workspaceId={workspaceId} />
                    )}
                    {workspaceMembership?.workspace_id === workspaceId &&
                      !canUpdateWorkspace &&
                      !canManageJoinCode && (
                        <p className="muted">
                          You don't have permission to manage workspace
                          settings.
                        </p>
                      )}
                  </div>
                </section>
              )}
            </>
          )}

          {page === 'editor' && (
            <section
              className={`editor-page ${taskViewer ? 'task-workflow-viewer-page' : ''}`}
            >
              <button
                className="back-link"
                onClick={() => {
                  if (taskViewer) {
                    navigate('workspace', 'tasks', workspaceId)
                    return
                  }
                  setPage('workspace')
                  setTab(routeWorkflowVersion ? 'activity' : 'workflows')
                }}
              >
                &larr; {taskViewer ? 'Tasks' : 'Workflows'}
              </button>
              <div className="editor-heading">
                <button
                  type="button"
                  className="workspace-card-icon"
                  title="Edit workflow logo"
                  aria-label="Edit workflow logo"
                  onClick={() => setWorkflowLogoDialogOpen(true)}
                  style={
                    workflowLogoPrefs.borderColor ||
                    workflowLogoPrefs.backgroundColor
                      ? {
                          borderColor: workflowLogoPrefs.borderColor,
                          color: workflowLogoPrefs.borderColor,
                          backgroundColor: workflowLogoPrefs.backgroundColor,
                        }
                      : undefined
                  }
                >
                  <Icon name={workflowLogoPrefs.icon || 'spark'} />
                </button>
                <div>
                  <h1>
                    {canvas?.workflow?.name ||
                      selectedWorkflow?.name ||
                      'Workflow'}
                  </h1>
                  <p>
                    {routeWorkflowVersion
                      ? taskViewer
                        ? `Published version ${routeWorkflowVersion} · Task viewer`
                        : `Published version ${routeWorkflowVersion} · View only`
                      : `Draft revision ${canvas?.workflow?.revision || selectedWorkflow?.revision || 1}`}
                  </p>
                </div>
                {canEditWorkflow && !routeWorkflowVersion && (
                  <div className="editor-actions">
                    <button
                      className="button button-outline"
                      type="button"
                      onClick={async () => {
                        const saved =
                          await workflowBuilderRef.current?.saveChanges()
                        if (saved) setWorkflowAiEditOpen(true)
                      }}
                      disabled={!canvas || testingWorkflow}
                    >
                      <Icon name="spark" size={14} /> AI Edit
                    </button>
                    <button
                      className="button button-outline"
                      onClick={runWorkflowTest}
                      disabled={testingWorkflow || !canExecuteWorkflow}
                      title={
                        !canExecuteWorkflow
                          ? 'You need workflows.execute permission.'
                          : 'Runs the current draft and can make real external API calls.'
                      }
                    >
                      {testingWorkflow ? 'Running test' : 'Test Workflow'}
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
                      onClick={publishCurrentWorkflow}
                      disabled={publishing || !canPublishWorkflow}
                      title={
                        !canPublishWorkflow
                          ? 'You need workflows.publish permission.'
                          : undefined
                      }
                    >
                      {publishing ? 'Publishing' : 'Publish'}
                    </button>
                    <WorkflowActions
                      workflow={canvas?.workflow || selectedWorkflow}
                      onLogoChange={saveWorkflowLogo}
                      onOpenWorkflowVersion={openWorkflowVersion}
                      onRename={renameWorkflow}
                      onAnalytics={() => setWorkflowAnalyticsOpen(true)}
                      onDelete={deleteWorkflow}
                      onDuplicate={
                        canCreateWorkflow ? duplicateWorkflow : undefined
                      }
                      canExecuteWorkflow={canExecuteWorkflow}
                      onToggle={toggleWorkflow}
                      onFolder={moveWorkflowToFolder}
                      onCreateFolder={createWorkflowFolder}
                      folders={workflowOrganization.folders}
                      folderId={
                        workflowOrganization.assignments[
                          (canvas?.workflow || selectedWorkflow)?.id
                        ] || ''
                      }
                      activity={notifications
                        .filter(
                          (entry) =>
                            entry.resource_id ===
                            (canvas?.workflow || selectedWorkflow)?.id,
                        )
                        .map((entry) => ({
                          id: entry.id,
                          title: humanizeKind(entry.kind),
                          detail: entry.resource_type,
                          created_at: entry.created_at,
                        }))}
                    />
                  </div>
                )}
                {canEditWorkflow && routeWorkflowVersion && !taskViewer && (
                  <div className="editor-actions">
                    <button
                      className="button button-primary"
                      type="button"
                      onClick={() => setConfirmRestoreVersion(true)}
                      disabled={
                        restoringVersion ||
                        !workflows.some((item) => item.id === routeWorkflowId)
                      }
                    >
                      Restore version
                    </button>
                  </div>
                )}
              </div>
              {taskViewer && (
                <TaskWorkflowExecution
                  key={taskViewer.id}
                  task={taskViewer}
                  canvas={canvas}
                  loading={canvasLoading || Boolean(canvasLoadError) || !canvas}
                  canExecute={
                    hasConfirmedWorkspacePermission('tasks.work') &&
                    taskViewer.assigned_to === (user.id || user.user_id)
                  }
                  onTaskChange={setTaskViewer}
                  testRun={testRun}
                />
              )}
              {testRun && (
                <section className="workflow-test-result" aria-live="polite">
                  <div className="workflow-test-result-heading">
                    <strong>Draft test: {testRun.status}</strong>
                    <small>Execution {testRun.id}</small>
                  </div>
                  {testRun.error_code && (
                    <p className="workflow-test-error">{testRun.error_code}</p>
                  )}
                  {!!testRun.nodes?.length && (
                    <div className="workflow-test-node-list">
                      {orderNodesByFlow(
                        testRun.nodes,
                        workflowNodeOrder(
                          canvas?.nodes || [],
                          canvas?.edges || [],
                        ),
                      ).map((nodeRun) => {
                        const node = canvas?.nodes?.find(
                          (item) => item.id === nodeRun.node_id,
                        )
                        return (
                          <div key={nodeRun.node_id}>
                            <span>{node?.name || nodeRun.node_id}</span>
                            <strong
                              className={`test-node-status status-${nodeRun.status}`}
                            >
                              {nodeRun.status}
                            </strong>
                            {nodeRun.error_code && (
                              <small>{nodeRun.error_code}</small>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  )}
                </section>
              )}
              <WorkflowBuilder
                ref={workflowBuilderRef}
                workflowId={routeWorkflowId || selectedWorkflow?.id}
                workspaceId={workspaceId}
                canvas={canvas}
                canvasLoading={canvasLoading}
                canvasLoadError={canvasLoadError}
                onRetryCanvasLoad={() =>
                  setCanvasLoadAttempt((attempt) => attempt + 1)
                }
                onCanvasChange={setCanvas}
                readOnly={!canEditWorkflow || Boolean(routeWorkflowVersion)}
                onDirtyChange={(dirty) => {
                  workflowDirtyRef.current = dirty
                  setWorkflowDirty(dirty)
                }}
                onSaved={(savedCanvas) => {
                  const workflowName =
                    savedCanvas.workflow?.name ||
                    selectedWorkflow?.name ||
                    'Workflow'
                  recordWorkspaceActivity(
                    'workflow.canvas_saved',
                    `Saved changes to "${workflowName}"`,
                    savedCanvas.workflow?.id || routeWorkflowId,
                  )
                }}
              />
            </section>
          )}

          {page === 'settings' && (
            <SettingsPage
              onOpenProfile={() => setPage('profile')}
              appearance={siteAppearance}
              onAppearanceChange={setSiteAppearance}
            />
          )}

          {page === 'notifications' && (
            <NotificationsPage
              notifications={notifications}
              workspaces={workspaces}
              showHeader
              reload={loadNotifications}
              onReadAll={markAllRead}
            />
          )}

          {page === 'profile' && (
            <ProfilePage
              user={user}
              onUpdateProfile={updateProfile}
              onChangePassword={changePassword}
              onSignOut={signOut}
              onSignOutAll={signOutAll}
            />
          )}

          {page === 'help' && <HelpCenterPage />}
        </div>
      </main>
      {workflowModal && (
        <CreateModal
          kind="workflow"
          onClose={() => setWorkflowModal(false)}
          onCreate={createWorkflow}
        />
      )}
      {workflowLogoDialogOpen && activeWorkflowForHeader && (
        <WorkflowLogoDialog
          workflow={activeWorkflowForHeader}
          initialStyle={workflowLogoPrefs}
          onClose={() => setWorkflowLogoDialogOpen(false)}
          onSave={async ({ name, description, style }) => {
            if (
              name !== activeWorkflowForHeader.name ||
              description !== (activeWorkflowForHeader.description || '')
            ) {
              await renameWorkflow(name, description)
            }
            saveWorkflowLogo(activeWorkflowForHeader, style)
            setWorkflowLogoDialogOpen(false)
          }}
        />
      )}
      {workflowAiBuilderOpen && (
        <WorkflowAiBuilderDialog
          workspaceId={workspaceId}
          onClose={() => setWorkflowAiBuilderOpen(false)}
          onCreated={handleAiWorkflowCreated}
        />
      )}
      {workflowAiEditOpen && (canvas?.workflow || selectedWorkflow) && (
        <WorkflowAiEditDialog
          workflow={canvas?.workflow || selectedWorkflow}
          canvas={canvas}
          onClose={() => setWorkflowAiEditOpen(false)}
          onApplied={(updated) => setCanvas(updated)}
        />
      )}
      {createFolderOpen && (
        <div
          className="modal-backdrop workflow-dialog-backdrop"
          onMouseDown={(event) =>
            event.target === event.currentTarget && setCreateFolderOpen(false)
          }
        >
          <section
            className="modal workspace-action-dialog workflow-action-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="create-workflow-folder-title"
          >
            <div className="modal-head">
              <h2 id="create-workflow-folder-title">Create workflow folder</h2>
              <button
                className="icon-button close-button"
                type="button"
                onClick={() => setCreateFolderOpen(false)}
                aria-label="Close"
              >
                <Icon name="close" size={16} />
              </button>
            </div>
            <form
              className="modal-form workspace-action-form"
              onSubmit={(event) => {
                event.preventDefault()
                try {
                  createWorkflowFolder(newFolderName)
                  setNewFolderName('')
                  setCreateFolderOpen(false)
                  setNotice('Folder created.')
                } catch (err) {
                  setError(err.message)
                }
              }}
            >
              <label>
                Folder name
                <input
                  autoFocus
                  required
                  maxLength={80}
                  value={newFolderName}
                  onChange={(event) => setNewFolderName(event.target.value)}
                />
              </label>
              <div className="modal-actions">
                <button
                  className="button button-subtle"
                  type="button"
                  onClick={() => setCreateFolderOpen(false)}
                >
                  Cancel
                </button>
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
          <section
            className="modal workspace-action-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="unsaved-workflow-title"
          >
            <div className="modal-head">
              <h2 id="unsaved-workflow-title">Unsaved workflow changes</h2>
            </div>
            <div className="modal-form workspace-action-form">
              <p>Save your changes before leaving this workflow?</p>
              <div className="modal-actions">
                <button
                  type="button"
                  className="button button-subtle"
                  onClick={cancelPendingNavigation}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="button button-danger"
                  onClick={leaveWithoutSaving}
                >
                  Leave without saving
                </button>
                <button
                  type="button"
                  className="button button-primary"
                  onClick={saveAndContinueNavigation}
                >
                  Save and leave
                </button>
              </div>
            </div>
          </section>
        </div>
      )}
      {workflowAnalyticsOpen && (
        <DialogShell
          title={`${canvas?.workflow?.name || selectedWorkflow?.name || 'Workflow'} analytics`}
          onClose={() => setWorkflowAnalyticsOpen(false)}
          dialogClassName="workspace-action-dialog workflow-analytics-dialog"
        >
          <WorkflowAnalyticsPanel
            workflow={canvas?.workflow || selectedWorkflow}
          />
        </DialogShell>
      )}
      {confirmRestoreVersion && (
        <div
          className="modal-backdrop workspace-action-backdrop"
          onMouseDown={(event) =>
            event.target === event.currentTarget &&
            !restoringVersion &&
            setConfirmRestoreVersion(false)
          }
        >
          <section
            className="modal workspace-action-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="restore-version-title"
          >
            <div className="modal-head">
              <h2 id="restore-version-title">
                Restore version {routeWorkflowVersion}?
              </h2>
            </div>
            <div className="modal-form workspace-action-form">
              <p>
                This copies version {routeWorkflowVersion} into the current
                workflow draft. Your existing draft will be replaced.
              </p>
              {error && (
                <div className="form-alert" role="alert">
                  {error}
                </div>
              )}
              <div className="modal-actions">
                <button
                  type="button"
                  className="button button-subtle"
                  onClick={() => setConfirmRestoreVersion(false)}
                  disabled={restoringVersion}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="button button-primary"
                  onClick={restoreWorkflowVersion}
                  disabled={restoringVersion}
                >
                  {restoringVersion ? 'Restoring' : 'Restore version'}
                </button>
              </div>
            </div>
          </section>
        </div>
      )}
    </div>
  )
}
