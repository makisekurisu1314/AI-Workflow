import { useWorkflowFolderSelection } from '../hooks/useWorkflowFolderSelection'
import { WorkspaceTestDeliverySettings } from '../components/WorkspaceTestDeliverySettings'
import { DraftTestDeliveryFields } from '../components/DraftTestDeliveryFields'
import { draftDeliveryPlan, draftTestAiConnectionIssue, initialDraftTestDelivery } from '../utils/draftTestDelivery'
import { allows } from '../utils/allowedActions'
import { useDismissableLayer } from '../hooks/useDismissableLayer'
import { readSiteAppearance } from '../utils/appearance'
import { SignOutDialog } from '../components/SignOutDialog'
import { WorkflowDraftTestPanel } from '../components/WorkflowTestResult'
import { LoadingState } from '../components/LoadingState'
import { createRequestKey } from '../utils/requestKey'
import { ConfirmationDialog } from '../components/ConfirmationDialog'
import { readLogoStyle, writeLogoStyle } from '../utils/logoStyle'
import React, {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
} from 'react'
import { api } from '../api'
import { draftTestBlocker, workflowErrorMessage } from '../components/WorkflowConfigurationError'
import { useAuth } from '../auth/AuthContext'
import { CreateModal } from '../components/CreateModal'
import { DialogShell } from '../components/DialogShell'
import { FormFeedback } from '../components/FormFeedback'
import { WorkflowRunInputFields } from '../components/WorkflowRunInputFields'
import { WorkflowInputContractDialog } from '../components/WorkflowInputContractDialog'
import { buildWorkflowInput, declaredWorkflowInputs, suggestMissingWorkflowInputs } from '../utils/workflowRunInputs'
import { applyPublishedVersion, getTriggerNodes } from '../utils/workflowGraph'
import { WorkspaceActivityDialog } from '../components/WorkspaceActivityDialog'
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
  WorkspaceLeaveDialog,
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
import { listById } from '../services/listById'
import { TaskWorkflowExecution } from '../components/TaskWorkflowExecution'
import MyWorkspacesPage from './MyWorkspacesPage'
import HelpCenterPage from './HelpCenterPage'
import SettingsPage from './SettingsPage'
import { useLiveUpdates } from '../hooks/useLiveUpdates'
import { useDashboardRequest } from '../hooks/useWorkspaceDashboard'
import { useWorkspaceWorkflowList } from '../hooks/useWorkspaceWorkflowList'
import { useDelayedLoading } from '../hooks/useDelayedLoading'
import { formatDate, humanizeKind } from '../utils/format'

const WorkflowBuilder = lazy(() => import('./WorkflowBuilder'))
const WorkflowAiBuilderDialog = lazy(() => import('../components/WorkflowAiBuilderDialog'))
const WorkflowAiEditDialog = lazy(() => import('../components/WorkflowAiEditDialog'))
const WorkflowAnalyticsPanel = lazy(() => import('../components/WorkflowAnalyticsPanel'))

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
const emptyWorkspaceItems = []
const workflowPageSize = 12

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
  const [workspacesLoading, setWorkspacesLoading] = useState(true)
  const [invitationsLoading, setInvitationsLoading] = useState(false)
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
  const [workflowFolderData, setWorkflowFolderData] = useState(null)
  const [workflowFolderFilter, setWorkflowFolderFilter] = useWorkflowFolderSelection({
    userId: user.id || user.user_id,
    workspaceId,
  })
  const [workflowPage, setWorkflowPage] = useState(1)
  const [workflowSearch, setWorkflowSearch] = useState('')
  const [membersPage, setMembersPage] = useState(1)
  const [folderNameDialog, setFolderNameDialog] = useState(null)
  const [folderToDelete, setFolderToDelete] = useState(null)
  const [newFolderName, setNewFolderName] = useState('')
  const [folderSaving, setFolderSaving] = useState(false)
  const [folderError, setFolderError] = useState('')
  const [notificationRevision, setNotificationRevision] = useState(0)
  const [unreadNotificationCount, setUnreadNotificationCount] = useState(0)
  const [homeActivityOpen, setHomeActivityOpen] = useState(false)
  const [memberData, setMemberData] = useState(null)
  const members = memberData?.workspaceId === workspaceId ? memberData.items : emptyWorkspaceItems
  const [roleData, setRoleData] = useState(null)
  const hasWorkspaceRoleData = roleData?.workspaceId === workspaceId
  const workspaceRoles = hasWorkspaceRoleData ? roleData.roles : emptyWorkspaceItems
  const workspacePermissions = hasWorkspaceRoleData ? roleData.permissions : emptyWorkspaceItems
  const [workspaceMembership, setWorkspaceMembership] = useState(null)
  const [workspacePageLoading, setWorkspacePageLoading] = useState(
    initialRoute.page === 'workspace',
  )
  const showWorkspacesLoading = useDelayedLoading(
    page === 'workspaces' && (workspacesLoading || invitationsLoading),
  )
  const showWorkspaceLoading = useDelayedLoading(
    page === 'workspace' && (workspacesLoading || workspacePageLoading),
  )
  const [rolesLoading, setRolesLoading] = useState(false)
  const [workflowListRevision, setWorkflowListRevision] = useState(0)
  const [selectedWorkflow, setSelectedWorkflow] = useState(null)
  const [canvas, setCanvas] = useState(null)
  const [canvasLoading, setCanvasLoading] = useState(
    initialRoute.page === 'editor' && Boolean(initialRoute.workflowId),
  )
  const [workflowNodeDefinitionsLoading, setWorkflowNodeDefinitionsLoading] =
    useState(initialRoute.page === 'editor' && Boolean(initialRoute.workflowId))
  const [canvasLoadError, setCanvasLoadError] = useState('')
  const [canvasLoadAttempt, setCanvasLoadAttempt] = useState(0)
  const workflowBuilderRef = useRef(null)
  const workflowDirtyRef = useRef(false)
  const pendingWorkflowNavigationRef = useRef(null)
  const [versionsToReopen, setVersionsToReopen] = useState(null)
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
  const [testPanel, setTestPanel] = useState('collapsed')
  const testStatusButton = useRef(null)
  const draftTest = !routeWorkflowVersion && testRun?.workflow_id === routeWorkflowId ? testRun : null
  const showTestStatus = Boolean(draftTest && testPanel === 'hidden' &&
    draftTest.source_revision === canvas?.workflow?.revision)
  const [testInputDialog, setTestInputDialog] = useState(null)
  const [testMode, setTestMode] = useState('preview')
  const [testDelivery, setTestDelivery] = useState({ mode: 'test', email: '', discordChannel: '', confirmed: false })

  const [inputContractDraft, setInputContractDraft] = useState(null)
  const [testInput, setTestInput] = useState({ mode: 'fields', values: {} })
  const [testEntry, setTestEntry] = useState('')
  const [testInputError, setTestInputError] = useState('')
  const [testBlocker, setTestBlocker] = useState(null)
  const [workflowAnalyticsOpen, setWorkflowAnalyticsOpen] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [workspaceAccessDenied, setWorkspaceAccessDenied] = useState(false)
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
  const [aiBuilderWorkspace, setAiBuilderWorkspace] = useState(null)
  const [aiWorkspaceOptions, setAiWorkspaceOptions] = useState(null)
  const [checkingAiWorkspaces, setCheckingAiWorkspaces] = useState(false)
  const [workflowAiEditOpen, setWorkflowAiEditOpen] = useState(false)
  const [editingWorkspace, setEditingWorkspace] = useState(null)
  const [deletingWorkspace, setDeletingWorkspace] = useState(null)
  const [leavingWorkspace, setLeavingWorkspace] = useState(null)
  const [removingMember, setRemovingMember] = useState(null)
  const [editingMemberRole, setEditingMemberRole] = useState(null)
  const [openMemberMenuId, setOpenMemberMenuId] = useState('')
  const [workspaceActionBusy, setWorkspaceActionBusy] = useState(false)
  const [inviteEmail, setInviteEmail] = useState('')
  const [sidebarCollapsed, setSidebarCollapsed] = useState(
    () => localStorage.getItem('ai-workflow-sidebar-collapsed') === 'true',
  )
  const [confirmSignOut, setConfirmSignOut] = useState(false)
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

  const workspace = workspaceId
    ? workspaces.find((item) => item.id === workspaceId)
    : workspaces[0]
  const aiBuilderWorkspaceKey = `ai-workflow-builder-workspace:${user.id || user.user_id}`
  const lastAiBuilderWorkspaceId = aiWorkspaceOptions
    ? localStorage.getItem(aiBuilderWorkspaceKey)
    : null
  const defaultAiBuilderWorkspace = aiWorkspaceOptions?.find((item) => item.id === lastAiBuilderWorkspaceId)
    || aiWorkspaceOptions?.find((item) => item.id === workspaceId)
    || aiWorkspaceOptions?.[0]
  const workspacePrefs = workspace
    ? readLogoStyle('workspace', workspace.id)
    : {}
  const activeWorkflowForHeader = canvas?.workflow || selectedWorkflow
  const workflowLogoPrefs = readLogoStyle(
    'workflow',
    activeWorkflowForHeader?.id,
  )
  function saveWorkflowLogo(workflow, style) {
    writeLogoStyle('workflow', workflow.id, style)
    setWorkflowLogoRevision((revision) => revision + 1)
  }
  const parameterPreviewEvents = useRef(null)
  parameterPreviewEvents.current ??= new EventTarget()
  const liveUpdates = useLiveUpdates({
    userId: user.id || user.user_id,
    workspaceId: page === 'workspace' || page === 'editor' ? workspaceId : '',
    workflowId: page === 'editor' && !routeWorkflowVersion ? routeWorkflowId : undefined,
    view: page === 'editor' ? 'editor' : tab,
    onParameterPreview: (detail) => parameterPreviewEvents.current.dispatchEvent(new CustomEvent('preview', { detail })),
  })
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
      pending.fromVersions,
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
      pending.fromVersions,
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
    fromVersions = false,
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
        fromVersions,
      }
      setShowUnsavedPrompt(true)
      return
    }
    if (force) {
      workflowDirtyRef.current = false
      setWorkflowDirty(false)
    }
    if (
      nextPage === 'workspace' &&
      (page !== 'workspace' || nextWorkspaceId !== workspaceId)
    )
      setWorkspacePageLoading(true)
    const enteringAnotherWorkflow =
      nextPage === 'editor' &&
      Boolean(workflowId) &&
      (page !== 'editor' ||
        workflowId !== routeWorkflowId ||
        workflowVersion !== routeWorkflowVersion)
    if (enteringAnotherWorkflow) {
      setCanvasLoading(true)
      setWorkflowNodeDefinitionsLoading(true)
      setCanvasLoadError('')
      setCanvas(null)
    } else if (nextPage !== 'editor') {
      setCanvasLoading(false)
      setWorkflowNodeDefinitionsLoading(false)
    }
    if (currentLocation !== path) {
      if (fromVersions) {
        window.history.replaceState({ ...window.history.state, workflowVersions: workflowId }, '')
        setCanvas(null)
      }
      window.history.pushState(fromVersions ? { fromWorkflowVersions: true } : {}, '', path)
    }
    setVersionsToReopen(null)
    setPageState(nextPage)
    setTaskViewer(null)
    setTabState(nextTab)
    setRouteWorkflowId(workflowId)
    setRouteWorkflowVersion(workflowVersion)
  }

  function setPage(nextPage) {
    if (nextPage === 'workspaces' && page !== 'workspaces')
      setInvitationsLoading(true)
    if (nextPage === 'workspace' && page !== 'workspace')
      setWorkspacePageLoading(true)
    navigate(nextPage, nextPage === 'workspace' ? 'dashboard' : tab)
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
      if (
        route.page === 'workspace' &&
        (routeStateRef.current.page !== 'workspace' ||
          routeStateRef.current.workspaceId !== route.workspaceId)
      )
        setWorkspacePageLoading(true)
      setPageState(route.page)
      setVersionsToReopen(window.history.state?.workflowVersions || null)
      setTaskViewer(window.history.state?.taskViewer || null)
      setTabState(route.tab || 'dashboard')
      setRouteWorkflowId(route.workflowId || '')
      setRouteWorkflowVersion(route.workflowVersion || null)
      setCanvasLoading(route.page === 'editor' && Boolean(route.workflowId))
      setWorkflowNodeDefinitionsLoading(
        route.page === 'editor' && Boolean(route.workflowId),
      )
      setCanvasLoadError('')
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
    setWorkspacesLoading(true)
    try {
      const items = await listById('/api/workspaces')
      setWorkspaces(items)
      if (routeFromLocation().workspaceId) return
      setWorkspaceId((current) => {
        const selected =
          items.find((item) => item.id === current) || items[0]
        if (selected) localStorage.setItem('ai-workflow-workspace', selected.id)
        return selected?.id || ''
      })
    } finally {
      setWorkspacesLoading(false)
    }
  }

  async function loadReceivedInvitations() {
    const items = await api('/api/users/me/invitations?limit=100')
    setReceivedInvitations(
      (items || []).filter((item) => item.status === 'pending'),
    )
  }

  function refreshWorkflowList() {
    setWorkflowListRevision((current) => current + 1)
  }

  async function loadNotifications() {
    setNotificationRevision((current) => current + 1)
    await loadUnreadNotifications()
  }

  async function loadUnreadNotifications() {
    const count = await api('/api/notifications/unread-count')
    setUnreadNotificationCount(count?.unread_count ?? 0)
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
      if (routeStateRef.current.workspaceId !== id) return
      setRoleData({ workspaceId: id, roles: roles || [], permissions: permissions || [] })
      setWorkspaceMembership(membership || null)
    } catch (err) {
      if (routeStateRef.current.workspaceId === id) throw err
    } finally {
      if (routeStateRef.current.workspaceId === id) setRolesLoading(false)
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

  async function deleteWorkspaceRole(role) {
    const path = `/api/workspaces/${encodeURIComponent(workspaceId)}/roles/${encodeURIComponent(role.id)}`
    await api(path, { method: 'DELETE' })
    if (routeStateRef.current.workspaceId !== workspaceId) return
    setRoleData((current) => current?.workspaceId === workspaceId
      ? { ...current, roles: current.roles.filter((item) => item.id !== role.id) }
      : current)
    setNotice('Role deleted.')
  }

  async function assignWorkspaceRole(memberId, roleId, expectedRoleId) {
    await api(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(memberId)}/role`,
      { method: 'PUT', body: JSON.stringify({ role_id: roleId, expected_role_id: expectedRoleId }) },
    )
    if (routeStateRef.current.workspaceId !== workspaceId) return
    const role = workspaceRoles.find((item) => item.id === roleId)
    if (role) setMemberData((current) => current?.workspaceId === workspaceId
      ? { ...current, items: current.items.map((item) => item.user_id === memberId
        ? { ...item, role_id: role.id, role: role.name }
        : item) }
      : current)
    setNotice('Member role updated.')
  }

  async function removeWorkspaceMember(member) {
    setWorkspaceActionBusy(true)
    try {
      await api(
        `/api/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(member.user_id)}`,
        { method: 'DELETE' },
      )
      const updatedMembers = await listById(
        `/api/workspaces/${encodeURIComponent(workspaceId)}/members`, undefined, 'user_id',
      )
      if (routeStateRef.current.workspaceId !== workspaceId) return
      setMemberData({ workspaceId, items: updatedMembers || [] })
      await loadWorkspaceRoleData()
      setNotice(`${member.name || member.email} removed from the workspace.`)
    } finally {
      setWorkspaceActionBusy(false)
    }
  }

  useEffect(() => {
    loadWorkspaces().catch((err) => setError(err.message))
  }, [])

  const isWorkspaceCardView = page === 'home' || page === 'workspaces'
  const wasWorkspaceCardView = useRef(isWorkspaceCardView)
  useEffect(() => {
    const entered = isWorkspaceCardView && !wasWorkspaceCardView.current
    wasWorkspaceCardView.current = isWorkspaceCardView
    if (!entered) return undefined
    const controller = new AbortController()
    listById('/api/workspaces', controller.signal).then((loaded) => {
      if (controller.signal.aborted) return
      const summaries = new Map(loaded.map((item) => [item.id, item.summary]))
      setWorkspaces((items) => items.map((item) => summaries.has(item.id)
        ? { ...item, summary: summaries.get(item.id) }
        : item))
    }).catch(() => {})
    return () => controller.abort()
  }, [isWorkspaceCardView])

  useEffect(() => {
    if (page === 'workspaces') {
      setInvitationsLoading(true)
      loadReceivedInvitations()
        .catch((err) => setError(err.message))
        .finally(() => setInvitationsLoading(false))
    } else {
      setInvitationsLoading(false)
    }
  }, [page])

  useDismissableLayer({
    open: Boolean(openMemberMenuId),
    selector: '.member-actions-menu',
    onDismiss: () => setOpenMemberMenuId(''),
  })
  useDismissableLayer({
    open: profileMenuOpen,
    selector: '.sidebar-profile-area',
    onDismiss: () => setProfileMenuOpen(false),
  })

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
      setWorkspacePageLoading(false)
      return
    }

    localStorage.setItem('ai-workflow-workspace', workspaceId)
    if (page !== 'workspace' && page !== 'editor') {
      setWorkflows([])
      setWorkspaceMembership(null)
      setWorkspacePageLoading(false)
      return
    }

    const controller = new AbortController()
    setWorkspacePageLoading(page === 'workspace')
    setWorkflows([])
    setWorkspaceMembership(null)
    api(`/api/workspaces/${encodeURIComponent(workspaceId)}/members/me`, { signal: controller.signal })
      .then((membership) => {
        if (!controller.signal.aborted) setWorkspaceMembership(membership || null)
      })
      .catch((err) => {
        if (controller.signal.aborted) return
        setWorkflows([])
        if (err.status === 403 || err.status === 404) {
          setWorkspaceMembership(null)
          setWorkspaceId('')
          localStorage.removeItem('ai-workflow-workspace')
          setWorkspaceAccessDenied(true)
          return
        }
        setError(err.message)
      })
      .finally(() => {
        if (!controller.signal.aborted) setWorkspacePageLoading(false)
      })

    return () => controller.abort()
  }, [workspaceId, page])

  useEffect(() => {
    setFolderNameDialog(null)
    setFolderToDelete(null)
  }, [workspaceId])

  const canReadWorkflowFolders = workspaceMembership?.workspace_id === workspaceId &&
    (workspaceMembership?.is_owner || workspaceMembership?.permissions?.includes('workflows.read'))
  const workspaceApi = `/api/workspaces/${encodeURIComponent(workspaceId)}`
  const { result: workflowPageResult, overview: workflowOverview } = useWorkspaceWorkflowList({
    workspaceId, active: page === 'workspace' && tab === 'workflows' && canReadWorkflowFolders,
    page: workflowPage, limit: workflowPageSize, search: workflowSearch, folder: workflowFolderFilter,
    revision: `${workflowListRevision}:${liveUpdates.workflows ?? 0}`,
  })
  useEffect(() => {
    if (!canReadWorkflowFolders) return undefined
    const controller = new AbortController()
    listById(`/api/workspaces/${encodeURIComponent(workspaceId)}/workflow-folders`, controller.signal)
      .then((items) => {
        if (!controller.signal.aborted) setWorkflowFolderData({ workspaceId, items })
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(err.message || 'Could not load workflow folders.')
      })
    return () => controller.abort()
  }, [workspaceId, canReadWorkflowFolders, liveUpdates.workflows])
  const workflowFoldersReady = canReadWorkflowFolders && workflowFolderData?.workspaceId === workspaceId
  const workflowFolders = workflowFoldersReady ? workflowFolderData.items : []
  useEffect(() => {
    if (workflowFoldersReady && workflowFolderFilter !== 'all' &&
      !workflowFolders.some((folder) => folder.id === workflowFolderFilter)) {
      setWorkflowFolderFilter('all')
    }
  }, [workflowFoldersReady, workflowFolders, workflowFolderFilter, setWorkflowFolderFilter])

  useEffect(() => {
    loadUnreadNotifications().catch(() => {})
  }, [liveUpdates.inbox])

  useEffect(() => {
    if (page !== 'workspace' || tab !== 'tasks' || !canReadWorkflowFolders) return
    const controller = new AbortController()
    listById(`${workspaceApi}/workflows`, controller.signal)
      .then((items) => {
        if (!controller.signal.aborted) setWorkflows(items)
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(err.message)
      })
    return () => controller.abort()
  }, [workspaceApi, page, tab, canReadWorkflowFolders, liveUpdates.workflows])

  const homeActivityResult = useDashboardRequest(
    page === 'home' ? '/api/workspaces/activity?limit=4' : null,
    liveUpdates.activity,
  )
  const homeActivity = homeActivityResult?.value?.items ?? []
  const homeActivityLoading = !homeActivityResult
  const homeActivityError = homeActivityResult?.error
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
    const controller = new AbortController()
    const isCurrent = () => !controller.signal.aborted &&
      routeStateRef.current.workspaceId === workspaceId
    const membershipReady = workspaceMembership?.workspace_id === workspaceId
    const canReadMembers =
      membershipReady &&
      (workspaceMembership?.is_owner ||
        workspaceMembership?.permissions?.includes('members.read'))
    if (
      (tab === 'members' ||
        tab === 'dashboard' ||
        tab === 'activity' ||
        tab === 'tasks') &&
      canReadMembers
    )
      listById(
        `/api/workspaces/${encodeURIComponent(workspaceId)}/members`, controller.signal, 'user_id',
      )
        .then((items) => {
          if (isCurrent()) setMemberData({ workspaceId, items: items || [] })
        })
        .catch((err) => {
          if (isCurrent()) setError(err.message)
        })
    else if (
      tab === 'members' ||
      tab === 'dashboard' ||
      tab === 'activity' ||
      tab === 'tasks'
    )
      setMemberData(null)

    return () => controller.abort()
  }, [workspaceId, page, tab, workspaceMembership, liveUpdates.members])

  useEffect(() => {
    if (!workspaceId || page !== 'workspace' || tab !== 'members') return
    loadWorkspaceRoleData().catch((err) => setError(err.message))
  }, [workspaceId, page, tab, liveUpdates.members])

  useEffect(() => {
    if (!routeWorkflowId || !workflows.length) return
    const item = workflows.find((workflow) => workflow.id === routeWorkflowId)
    if (item) setSelectedWorkflow(item)
  }, [routeWorkflowId, workflows])

  useEffect(() => {
    setTestRun(null)
    setTestPanel('collapsed')
    setTestInputDialog(null)
    setTestBlocker(null)
    setInputContractDraft(null)
  }, [routeWorkflowId, routeWorkflowVersion])

  useEffect(() => {
    if (draftTest?.status === 'failed') setTestPanel('expanded')
  }, [draftTest?.id, draftTest?.status])

  useEffect(() => {
    if (testPanel === 'hidden') testStatusButton.current?.focus()
  }, [testPanel])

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
                    allowed_actions: result.allowed_actions,
                  },
                  nodes: result.nodes || [],
                  edges: result.edges || [],
                  variables: result.variables || {},
                  inputs: result.inputs || {},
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
          setWorkflowNodeDefinitionsLoading(false)
        }
      })
    return () => {
      cancelled = true
    }
  }, [page, routeWorkflowId, routeWorkflowVersion, canvasLoadAttempt])

  function selectWorkspace(item) {
    setWorkspaceId(item.id)
    setWorkspacePageLoading(true)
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
      setWorkspaceId(created.id)
      localStorage.setItem('ai-workflow-workspace', created.id)
      writeLogoStyle('workspace', created.id, {
        icon: workspaceIcon,
        borderColor: workspaceBorderColor,
        backgroundColor: workspaceBackgroundColor,
      })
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
        body: JSON.stringify({
          name,
          description: description || null,
          folder_id: workflowFolderFilter === 'all' ? null : workflowFolderFilter,
        }),
      },
    )
    refreshWorkflowList()
    writeLogoStyle('workflow', created.id, logoColors)
  }

  function openAiBuilder(target) {
    if (!target) return
    localStorage.setItem(aiBuilderWorkspaceKey, target.id)
    setAiWorkspaceOptions(null)
    setAiBuilderWorkspace(target)
  }

  async function openHomeAiBuilder() {
    if (!workspaces.length) {
      setPage('create')
      return
    }
    setCheckingAiWorkspaces(true)
    setError('')
    try {
      const eligible = await Promise.all(workspaces.map(async (item) => {
        try {
          const membership = await api(`/api/workspaces/${encodeURIComponent(item.id)}/members/me`)
          const permissions = membership?.permissions || []
          return membership?.is_owner ||
            (permissions.includes('workflows.read') && permissions.includes('workflows.create'))
            ? item
            : null
        } catch (err) {
          if (err.status === 403 || err.status === 404) return null
          throw err
        }
      }))
      const options = eligible.filter(Boolean)
      if (options.length === 1) openAiBuilder(options[0])
      else setAiWorkspaceOptions(options)
    } catch {
      setError('Could not check workspace permissions. Try opening AI Builder again.')
    } finally {
      setCheckingAiWorkspaces(false)
    }
  }

  function handleAiWorkflowCreated(workflow) {
    const targetId = aiBuilderWorkspace.id
    setWorkflows((items) => [
      workflow,
      ...(targetId === workspaceId ? items.filter((item) => item.id !== workflow.id) : []),
    ])
    setAiBuilderWorkspace(null)
    setWorkspaceId(targetId)
    navigate('editor', 'workflows', targetId, workflow.id, true)
  }

  function openWorkflow(item, fromTasks = false) {
    setSelectedWorkflow(item)
    navigate('editor', 'workflows', workspaceId, item.id)
    if (fromTasks) {
      window.history.replaceState({ ...window.history.state, fromTaskDraft: true }, '')
      setNotice('')
    }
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
    setError('')
    navigate('editor', 'workflows', workspaceId, workflowId, false, version, true)
  }

  function closeReopenedVersions() {
    setVersionsToReopen(null)
    if (window.history.state?.workflowVersions) {
      const { workflowVersions, ...state } = window.history.state
      window.history.replaceState(state, '')
    }
  }

  async function restoreWorkflowVersion() {
    if (!routeWorkflowId || !routeWorkflowVersion || !allows(activeWorkflowForHeader, 'restore_version') || restoringVersion) return
    setRestoringVersion(true)
    setError('')
    try {
      const workflow = await api(`/api/workflows/${encodeURIComponent(routeWorkflowId)}`)
      const restored = await api(
        `/api/workflows/${encodeURIComponent(routeWorkflowId)}/versions/${encodeURIComponent(routeWorkflowVersion)}/restore`,
        {
          method: 'POST',
          body: JSON.stringify({ revision: workflow.revision }),
        },
      )
      if (restored.workflow) setSelectedWorkflow(restored.workflow)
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
      let revision = draft.revision
      if (canEditWorkflow) {
        const saved = await workflowBuilderRef.current?.saveChanges()
        if (!saved) throw new Error('Could not save the workflow changes. Fix the save error and try again.')
        revision = workflowBuilderRef.current?.savedRevision() ?? revision
      }
      const version = await api(
        `/api/workflows/${encodeURIComponent(draft.id)}/publish`,
        {
          method: 'POST',
          body: JSON.stringify({ revision }),
        },
      )
      setCanvas((current) => current?.workflow?.id === draft.id
        ? { ...current, workflow: applyPublishedVersion(current.workflow, version) }
        : current)
      setSelectedWorkflow((current) => applyPublishedVersion(current, version))
      setWorkflows((items) => items.map((item) => applyPublishedVersion(item, version)))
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

  const testDestinationKey = `workflow-test-destinations:${user.id || user.user_id}:${workspaceId}`
  const testPlan = testInputDialog ? draftDeliveryPlan(testInputDialog.canvas, testEntry) : null
  const testDeliveryNeedsConfirmation = testMode === 'live' && testPlan?.deliveries.length > 0 && !testDelivery.confirmed

  async function loadDraftTest(draftId) {
    setTestingWorkflow(true)
    setError('')
    setTestBlocker(null)
    try {
      const path = `/api/workflows/${encodeURIComponent(draftId)}`
      const [currentCanvas, definitions, validation] = await Promise.all([
        api(`${path}/canvas`), api(`${path}/node-types`),
        api(`${path}/validate`, { method: 'POST' }),
      ])
      if (validation.revision !== currentCanvas.workflow.revision) {
        setTestBlocker({ message: 'The draft changed during the check. Choose Test Workflow again.' })
        return
      }
      if (!validation.valid) {
        setTestBlocker(draftTestBlocker({ canvas: currentCanvas, issues: validation.node_errors, graphErrors: validation.errors }))
        return
      }
      const entries = getTriggerNodes(currentCanvas, definitions)
      const testCanvas = { ...currentCanvas, node_definitions: definitions }
      const version = currentCanvas.workflow.published_version
      const published = version && !hasConfirmedWorkspacePermission('credentials.use') &&
        draftDeliveryPlan(testCanvas).aiNodes.length
        ? await api(`${path}/versions/${encodeURIComponent(version)}`).catch(() => null)
        : null
      setTestInput({ mode: 'fields', values: {} })
      let savedDestinations = {}
      try {
        savedDestinations = JSON.parse(localStorage.getItem(testDestinationKey) ?? '{}') || {}
      } catch {
        // Testing still works if preferences are unavailable.
      }
      setTestMode(hasConfirmedWorkspacePermission('credentials.use') ? 'live' : 'preview')
      setTestDelivery(initialDraftTestDelivery(validation.approved_test_targets, savedDestinations, user.email))
      setTestInputError('')
      setTestEntry(entries.length === 1 ? entries[0].id : '')
      setTestInputDialog({ canvas: testCanvas, entries, approvedTargets: validation.approved_test_targets, published })
    } catch (err) {
      if (Array.isArray(err.details)) setTestBlocker(draftTestBlocker({ canvas, issues: err.details }))
      else setTestBlocker({ message: err.message || 'Could not check the draft for testing.' })
    } finally {
      setTestingWorkflow(false)
    }
  }

  async function prepareWorkflowTest() {
    if (!canvas?.workflow?.id || testingWorkflow) return
    setTestingWorkflow(true)
    try {
      if (!await workflowBuilderRef.current?.saveChanges()) {
        setTestBlocker({ message: 'Save the draft before starting a test.' })
        return
      }
      await loadDraftTest(canvas.workflow.id)
    } catch (err) {
      setTestBlocker({ message: err.message || 'Could not save the draft before testing.' })
    } finally {
      setTestingWorkflow(false)
    }
  }

  async function openInputContract(resumeTest = false) {
    if (!canvas?.workflow?.id) return
    try {
      if (!await workflowBuilderRef.current?.saveChanges()) return
      const path = `/api/workflows/${encodeURIComponent(canvas.workflow.id)}`
      const [draft, definitions] = await Promise.all([
        api(`${path}/canvas`),
        resumeTest ? api(`${path}/node-types`) : [],
      ])
      const suggested = resumeTest
        ? suggestMissingWorkflowInputs({ ...draft, node_definitions: definitions }, testBlocker.missingFields || [])
        : {}
      setInputContractDraft({ ...draft, resumeTest, suggested })
    } catch (err) {
      setError(workflowErrorMessage(err, canvas))
    }
  }

  async function saveInputContract(inputs) {
    const draft = inputContractDraft.workflow
    const updated = await api(`/api/workflows/${encodeURIComponent(draft.id)}`, {
      method: 'PUT',
      body: JSON.stringify({ name: draft.name, revision: draft.revision, inputs }),
    })
    setCanvas((current) => current?.workflow?.id === draft.id
      ? { ...current, workflow: updated, inputs }
      : current)
    setSelectedWorkflow(updated)
    setWorkflows((items) => items.map((item) => item.id === updated.id ? { ...item, ...updated } : item))
    setInputContractDraft(null)
    setTestBlocker(null)
    if (inputContractDraft.resumeTest) await loadDraftTest(updated.id)
  }

  async function runWorkflowTest(event) {
    event.preventDefault()
    const draft = testInputDialog?.canvas.workflow
    if (!draft?.id || !testInputDialog || testRunBlocked) return
    let input
    try {
      input = buildWorkflowInput(declaredWorkflowInputs(testInputDialog.canvas), testInput)
    } catch (err) {
      setTestInputError(err.message)
      return
    }
    setTestingWorkflow(true)
    setTestRun(null)
    setTestPanel('collapsed')
    setError('')
    setNotice('')
    let started = false
    try {
      const run = await api(
        `/api/workflows/${encodeURIComponent(draft.id)}/test-runs`,
        {
          method: 'POST',
          body: JSON.stringify({
            revision: testInputDialog.canvas.workflow.revision,
            request_key: createRequestKey(),
            input,
            entry_node_id: testEntry || null,
            delivery: testMode === 'preview'
              ? { mode: 'preview' }
              : approvedTestTargets
              ? { mode: 'test', email: approvedTestTargets.email, discord_channel: approvedTestTargets.discord_channel, confirmed: testDelivery.confirmed }
              : testDelivery.mode === 'workflow'
                ? { mode: 'workflow', confirmed: testDelivery.confirmed }
                : { mode: 'test', email: testDelivery.email.trim() || null, discord_channel: testDelivery.discordChannel.trim() || null, confirmed: testDelivery.confirmed },
          }),
        },
      )
      started = true
      if (testMode === 'live' && !approvedTestTargets && testDelivery.mode === 'test' && testPlan.deliveries.length) {
        try {
          localStorage.setItem(testDestinationKey, JSON.stringify({
            email: testDelivery.email.trim(),
            discordChannel: testDelivery.discordChannel.trim(),
          }))
        } catch {
          // A successful test does not depend on preference storage.
        }
      }
      setTestInputDialog(null)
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
      if (!started && ['EXECUTION_INPUT_CONTRACT', 'DRAFT_TEST_DELIVERY'].includes(err.code)) {
        setTestInputError(err.details?.message || err.message)
      } else {
        setTestInputDialog(null)
        setTestBlocker(Array.isArray(err.details)
          ? draftTestBlocker({ canvas: testInputDialog.canvas, issues: err.details })
          : { message: started ? 'The test started, but its latest status could not be loaded.' : err.message })
      }
    } finally {
      setTestingWorkflow(false)
    }
  }

  async function createWorkflowFolder(name) {
    const folder = await api(`/api/workspaces/${encodeURIComponent(workspaceId)}/workflow-folders`, {
      method: 'POST',
      body: JSON.stringify({ name }),
    })
    setWorkflowFolderData((current) => current?.workspaceId === folder.workspace_id
      ? { ...current, items: [...current.items, folder] }
      : current)
    return folder.id
  }

  function openFolderNameDialog(folder = null) {
    setNewFolderName(folder?.name || '')
    setFolderError('')
    setFolderNameDialog({ folder })
  }

  async function renameWorkflowFolder(folder, name) {
    const path = `/api/workspaces/${encodeURIComponent(workspaceId)}/workflow-folders/${encodeURIComponent(folder.id)}`
    const updated = await api(path, { method: 'PUT', body: JSON.stringify({ name }) })
    setWorkflowFolderData((current) => current?.workspaceId === updated.workspace_id
      ? { ...current, items: current.items.map((item) => item.id === updated.id ? updated : item) }
      : current)
  }

  async function deleteWorkflowFolder(folder) {
    const path = `/api/workspaces/${encodeURIComponent(workspaceId)}/workflow-folders/${encodeURIComponent(folder.id)}`
    await api(path, { method: 'DELETE' })
    refreshWorkflowList()
    setWorkflowFolderData((current) => current?.workspaceId === workspaceId
      ? { ...current, items: current.items.filter((item) => item.id !== folder.id) }
      : current)
    setWorkflows((items) => items.map((item) => item.folder_id === folder.id ? { ...item, folder_id: null } : item))
    setSelectedWorkflow((current) => current?.folder_id === folder.id ? { ...current, folder_id: null } : current)
    setCanvas((current) => current?.workflow?.folder_id === folder.id
      ? { ...current, workflow: { ...current.workflow, folder_id: null } }
      : current)
    if (workflowFolderFilter === folder.id) {
      setWorkflowFolderFilter('all')
      setWorkflowPage(1)
    }
    setFolderToDelete(null)
    setNotice('Folder deleted. Its workflows are in All workflows.')
  }

  async function moveWorkflowToFolder(item, folderId) {
    const updated = await api(`/api/workflows/${encodeURIComponent(item.id)}/folder`, {
      method: 'PUT',
      body: JSON.stringify({ folder_id: folderId || null }),
    })
    const applyFolder = (workflow) => workflow?.id === updated.id
      ? { ...workflow, folder_id: updated.folder_id }
      : workflow
    refreshWorkflowList()
    setWorkflows((items) => items.map(applyFolder))
    setSelectedWorkflow(applyFolder)
    setCanvas((current) => current?.workflow?.id === updated.id
      ? { ...current, workflow: applyFolder(current.workflow) }
      : current)
    return updated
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
    updateWorkflowTriggerStatus(item, updated.enabled)
    return updated
  }

  function updateWorkflowTriggerStatus(item, enabled) {
    refreshWorkflowList()
    setWorkflows((items) => items.map((row) =>
      row.id === item.id && row.published_version === item.published_version && row.trigger_status !== 'manual_only'
        ? { ...row, trigger_status: enabled ? 'enabled' : 'disabled' }
        : row,
    ))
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
      items.map((item) => (item.id === updated.id ? { ...item, ...updated } : item)),
    )
  }

  async function updateWorkflowDetails(item, name, description) {
    const updated = await api(`/api/workflows/${encodeURIComponent(item.id)}`, {
      method: 'PUT',
      body: JSON.stringify({ name, description, revision: item.revision }),
    })
    refreshWorkflowList()
    setWorkflows((items) =>
      items.map((entry) => (entry.id === updated.id ? { ...entry, ...updated } : entry)),
    )
    if (selectedWorkflow?.id === updated.id) setSelectedWorkflow(updated)
  }

  async function duplicateWorkflow(item) {
    const copied = await api(
      `/api/workflows/${encodeURIComponent(item.id)}/duplicate`,
      {
        method: 'POST',
        body: JSON.stringify({}),
      },
    )
    refreshWorkflowList()
    setWorkflows((items) => [copied.workflow, ...items.filter((workflow) => workflow.id !== copied.workflow.id)])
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
    refreshWorkflowList()
    setWorkflows((items) => items.filter((entry) => entry.id !== item.id))
  }

  async function markAllRead(scope) {
    setError('')
    try {
      const query = scope ? `?${new URLSearchParams({ workspace_id: scope })}` : ''
      await api(`/api/notifications/read-all${query}`, { method: 'PUT' })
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
        items.map((item) => (item.id === updated.id ? { ...updated, summary: item.summary } : item)),
      )
      writeLogoStyle('workspace', updated.id, {
        ...readLogoStyle('workspace', updated.id),
        borderColor: workspaceSettingsBorderColor,
        backgroundColor: workspaceSettingsBackgroundColor,
      })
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
          workspaceItem.id === updated.id ? { ...updated, summary: workspaceItem.summary } : workspaceItem,
        ),
      )
      const preferences = readLogoStyle('workspace', updated.id)
      writeLogoStyle('workspace', updated.id, {
        ...preferences,
        borderColor: changes.borderColor,
        backgroundColor: changes.backgroundColor,
      })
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

  async function leaveWorkspace(item) {
    setWorkspaceActionBusy(true)
    try {
      await api(`/api/workspaces/${encodeURIComponent(item.id)}/leave`, {
        method: 'POST',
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
        if (page === 'workspace' || page === 'editor') {
          navigate(
            nextWorkspaceId ? 'workspace' : 'workspaces',
            'dashboard',
            nextWorkspaceId,
            '',
            true,
          )
        }
      }

      setLeavingWorkspace(null)
      setNotice(`You left ${item.name}.`)
    } finally {
      setWorkspaceActionBusy(false)
    }
  }

  const matchedWorkspaces = workspaces.filter((item) =>
    `${item.name} ${item.description || ''}`
      .toLowerCase()
      .includes(search.toLowerCase()),
  )
  const workflowTotal = workflowPageResult?.value?.total ?? 0
  const workflowPageCount = Math.max(1, Math.ceil(workflowTotal / workflowPageSize))
  const visibleWorkflows = workflowPageResult?.value?.items ?? []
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

  useEffect(() => {
    if (workflowPageResult?.value) setWorkflowPage((current) => Math.min(current, workflowPageCount))
  }, [workflowPageResult, workflowPageCount])
  useEffect(() => {
    setMembersPage((current) => Math.min(current, membersPageCount))
  }, [membersPageCount])
  useEffect(() => {
    setMembersPage(1)
  }, [workspaceId])
  const hasWorkspacePermission = (permission) =>
    workspaceMembership?.workspace_id === workspaceId &&
    (workspaceMembership?.is_owner ||
      workspaceMembership?.permissions?.includes(permission))
  const hasConfirmedWorkspacePermission = (permission) =>
    workspaceMembership?.workspace_id === workspaceId &&
    (workspaceMembership?.is_owner ||
      workspaceMembership?.permissions?.includes(permission))
  const canEditWorkflow = allows(activeWorkflowForHeader, 'edit')
  const canPublishWorkflow = allows(activeWorkflowForHeader, 'publish')
  const canTestWorkflow = allows(activeWorkflowForHeader, 'test')
  const usesRestrictedTestConnection = testMode === 'live' && !hasConfirmedWorkspacePermission('credentials.use') &&
    (testInputDialog && (testInputDialog.entries.length <= 1 || Boolean(testEntry)))
  const testRequiresPublishedConnections = usesRestrictedTestConnection &&
    (testPlan.deliveries.some((item) => item.usesCredential) || testPlan.aiNodes.length > 0)
  const testUsesApprovedTargets = usesRestrictedTestConnection &&
    (testPlan.deliveries.length > 0 || testRequiresPublishedConnections)
  const testAiConnectionIssue = usesRestrictedTestConnection
    ? draftTestAiConnectionIssue(testPlan.aiNodes, testInputDialog.published)
    : ''
  const approvedTestTargets = testUsesApprovedTargets ? testInputDialog.approvedTargets || {} : null
  const testDeliveryUnavailable = approvedTestTargets && (
    (testRequiresPublishedConnections && !testInputDialog.canvas.workflow.published_version) ||
    testPlan.deliveries.some(({ kind }) => !(kind === 'email' ? approvedTestTargets.email : approvedTestTargets.discord_channel))
  )
  const testRunBlocked = testingWorkflow || testDeliveryNeedsConfirmation || Boolean(testAiConnectionIssue) ||
    Boolean(testDeliveryUnavailable) || (testMode === 'live' && Boolean(testPlan?.unsupported.length)) ||
    (testInputDialog?.entries.length > 1 && !testEntry)
  const workspaceMembershipReady =
    workspaceMembership?.workspace_id === workspaceId
  const canManageTestDelivery = workspaceMembershipReady && workspaceMembership.can_manage_test_delivery
  const canUpdateWorkspace =
    workspaceMembership?.workspace_id === workspaceId &&
    (workspaceMembership?.is_owner ||
      workspaceMembership?.permissions?.includes('workspace.update'))
  const canManageJoinCode =
    workspaceMembership?.workspace_id === workspaceId &&
    (workspaceMembership?.is_owner ||
      workspaceMembership?.permissions?.includes('workspace.manage_join_code'))
  const tabs = workspaceTabs.filter((value) => {
    if (value === 'dashboard') return true
    if (value === 'workflows') return hasWorkspacePermission('workflows.read')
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

  const tabAllowed = tabs.includes(tab)
  useEffect(() => {
    if (page !== 'workspace' || !workspaceMembershipReady || tabAllowed) return
    window.history.replaceState(window.history.state, '', routePath('workspace', workspaceId))
    setTabState('dashboard')
  }, [page, workspaceId, workspaceMembershipReady, tabAllowed])

  useEffect(() => {
    if (!workspaceAccessDenied) return undefined
    const redirectTimer = window.setTimeout(() => {
      window.location.assign('/')
    }, 3000)
    return () => window.clearTimeout(redirectTimer)
  }, [workspaceAccessDenied])

  if (workspaceAccessDenied) {
    return (
      <main className="workspace-access-error-page">
        <section className="workspace-access-error-card" role="alert">
          <span className="workspace-access-error-icon">
            <Icon name="exit" size={25} />
          </span>
          <h1>Workspace unavailable</h1>
          <p>
            You don’t have access to this workspace. You’ll be redirected to the
            homepage shortly.
          </p>
          <a className="button button-primary" href="/">
            Go to homepage
          </a>
        </section>
      </main>
    )
  }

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
                    setProfileMenuOpen(false)
                    setConfirmSignOut(true)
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
                    className="search-control"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder={
                      page === 'home'
                        ? 'Search workspaces'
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
                        disabled={workspacesLoading || checkingAiWorkspaces}
                        onClick={openHomeAiBuilder}
                      >
                        <Icon name="spark" /> {checkingAiWorkspaces ? 'Checking workspaces…' : 'Use AI Builder'}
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
                        index={index}
                        onOpen={selectWorkspace}
                        onEdit={setEditingWorkspace}
                        onDelete={setDeletingWorkspace}
                        onLeave={setLeavingWorkspace}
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
                            ? 'Workspace activity could not be loaded.'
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
                  workspaces={workspaces}
                  onClose={() => setHomeActivityOpen(false)}
                />
              )}
            </>
          )}

          {page === 'workspaces' &&
            (showWorkspacesLoading ? (
              <LoadingState label="Loading My Workspaces…" />
            ) : (
              <MyWorkspacesPage
                workspaces={workspaces}
                invitations={receivedInvitations}
                respondingInvitationId={respondingInvitationId}
                onCreate={() => setPage('create')}
                onOpen={selectWorkspace}
                onEdit={setEditingWorkspace}
                onDelete={setDeletingWorkspace}
                onLeave={setLeavingWorkspace}
                onRespondToInvitation={respondToInvitation}
                onJoinByCode={joinWorkspaceByCode}
              />
            ))}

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
                <label className="form-field">
                  Workspace Name <b>*</b>
                  <input
                    className="form-control"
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
                <label className="form-field">
                  Description
                  <textarea
                    className="form-control"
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

          {page === 'workspace' && showWorkspaceLoading && (
            <LoadingState label="Loading workspace…" />
          )}
          {page === 'workspace' &&
            workspace &&
            !showWorkspaceLoading &&
            !workspacePageLoading && (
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
                              workspacePrefs.borderColor ||
                              workspacePrefs.color,
                            color:
                              workspacePrefs.borderColor ||
                              workspacePrefs.color,
                            backgroundColor: workspacePrefs.backgroundColor,
                          }
                        : undefined
                    }
                  >
                    <Icon name={workspacePrefs.icon || 'layers'} size={28} />
                  </div>
                  <div className="workspace-detail-title">
                    <h1>
                      {workspace.name}{' '}
                      <span className="status-dot">Active</span>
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
                          const preferences = readLogoStyle(
                            'workspace',
                            workspace.id,
                          )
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
                    key={workspace.id}
                    workspace={workspace}
                    folders={workflowFolders}
                    canReadWorkflows={hasConfirmedWorkspacePermission('workflows.read')}
                    liveUpdates={liveUpdates}
                    members={members}
                    onNavigate={setTab}
                    onCreate={
                      canCreateWorkflow
                        ? () => setWorkflowModal(true)
                        : undefined
                    }
                  />
                )}
                {tab === 'workflows' && (
                  <WorkspaceWorkflowsPage
                    liveUpdates={liveUpdates}
                    workspaceId={workspaceId}
                    onImported={refreshWorkflowList}
                    overview={workflowOverview}
                    folders={workflowFolders}
                    folderFilter={workflowFolderFilter}
                    onFolderFilterChange={(value) => {
                      setWorkflowFolderFilter(value)
                      setWorkflowPage(1)
                    }}
                    search={workflowSearch}
                    onSearchChange={(value) => {
                      setWorkflowSearch(value)
                      setWorkflowPage(1)
                    }}
                    canCreateWorkflow={canCreateWorkflow}
                    onCreateWorkflow={() => setWorkflowModal(true)}
                    onOpenAiBuilder={() => openAiBuilder(workspace)}
                    workflowTotal={workflowTotal}
                    loading={!workflowPageResult || workflowPage > workflowPageCount && Boolean(workflowPageResult.value)}
                    loadError={workflowPageResult?.error}
                    visibleWorkflows={visibleWorkflows}
                    onTriggerStatusChange={updateWorkflowTriggerStatus}
                    onOpenWorkflow={openWorkflow}
                    onOpenWorkflowVersion={openWorkflowVersion}
                    versionsToReopen={versionsToReopen}
                    onCloseReopenedVersions={closeReopenedVersions}
                    onRename={updateWorkflowDetails}
                    onLogoChange={saveWorkflowLogo}
                    onDelete={deleteWorkflowItem}
                    onDuplicateWorkflow={duplicateWorkflow}
                    onToggle={toggleWorkflow}
                    onMoveToFolder={workflowFoldersReady ? moveWorkflowToFolder : undefined}
                    onCreateFolder={canCreateWorkflow && workflowFoldersReady ? createWorkflowFolder : undefined}
                    page={workflowPage}
                    pageCount={workflowPageCount}
                    pageSize={workflowPageSize}
                    onPageChange={setWorkflowPage}
                    onAddFolder={canCreateWorkflow && workflowFoldersReady ? () => openFolderNameDialog() : undefined}
                    onRenameFolder={hasConfirmedWorkspacePermission('workflows.update') && workflowFoldersReady ? openFolderNameDialog : undefined}
                    onDeleteFolder={hasConfirmedWorkspacePermission('workflows.update') && workflowFoldersReady ? setFolderToDelete : undefined}
                  />
                )}
                {tab === 'tasks' && (
                  <WorkspaceTasksPage
                    liveRevision={liveUpdates.tasks}
                    executionRevision={liveUpdates.executions}
                    workflowRevision={liveUpdates.workflows}
                    key={workspaceId}
                    workspaceId={workspaceId}
                    workflows={workflows}
                    members={members}
                    userId={user.id || user.user_id}
                    canManage={hasConfirmedWorkspacePermission('tasks.manage')}
                    onEditWorkflowDraft={(workflow) => openWorkflow(workflow, true)}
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
                    key={workspace.id}
                    workspaceId={workspace.id}
                    revision={notificationRevision}
                    liveRevision={liveUpdates.inbox}
                    workflows={workflows}
                    workspaces={[workspace]}
                    reload={loadNotifications}
                    onReadAll={() => markAllRead(workspace.id)}
                  />
                )}
                {tab === 'activity' && (
                  <WorkspaceActivityPage
                    liveRevision={liveUpdates.activity}
                    key={workspace.id}
                    workflows={workflows}
                    folders={workflowFolders}
                    workspace={workspace}
                    members={members}
                    currentUser={user}
                  />
                )}
                {tab === 'members' && (
                  <WorkspaceMembersPage
                    key={workspaceId}
                    roles={workspaceRoles}
                    permissions={workspaceMembership?.permissions || []}
                    canManageRoles={Boolean(
                      workspaceMembership?.can_manage_roles,
                    )}
                    rolesLoading={rolesLoading && !hasWorkspaceRoleData}
                    onSaveRole={saveWorkspaceRole}
                    onDeleteRole={deleteWorkspaceRole}
                    onAssignRole={assignWorkspaceRole}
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
                    liveRevision={liveUpdates.credentials}
                    key={workspaceId}
                    workspaceId={workspaceId}
                    canManage={hasWorkspacePermission('credentials.manage')}
                  />
                )}
                {tab === 'settings' && (
                  <section className="reference-section">
                    <div className="workspace-settings-layout">
                      {canUpdateWorkspace && (
                        <form
                          className="reference-card create-form settings-form workspace-settings-card"
                          onSubmit={updateWorkspace}
                        >
                          <h3 className="workspace-settings-heading">Workspace details</h3>
                          <label className="form-field">
                            Workspace name
                            <input
                              className="form-control"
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
                          <label className="form-field">
                            Description
                            <textarea
                              className="form-control"
                              rows={3}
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
                            onBorderColorChange={
                              setWorkspaceSettingsBorderColor
                            }
                            onBackgroundColorChange={
                              setWorkspaceSettingsBackgroundColor
                            }
                            icon={workspacePrefs.icon || 'layers'}
                          />
                          <div className="workspace-settings-actions">
                            <button className="button button-primary button-compact" disabled={busy}>
                              {busy ? 'Saving…' : 'Save changes'}
                            </button>
                          </div>
                        </form>
                      )}
                      {(canManageTestDelivery || canManageJoinCode) && (
                        <div className="workspace-settings-side" key={workspaceId}>
                          {canManageTestDelivery && (
                            <WorkspaceTestDeliverySettings workspaceId={workspaceId} />
                          )}
                          {canManageJoinCode && (
                            <WorkspaceInvitationCode workspaceId={workspaceId} />
                          )}
                        </div>
                      )}
                      {workspaceMembership?.workspace_id === workspaceId &&
                        !canUpdateWorkspace &&
                        !canManageJoinCode && !canManageTestDelivery && (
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
                  if (taskViewer || window.history.state?.fromTaskDraft) {
                    navigate('workspace', 'tasks', workspaceId)
                    return
                  }
                  if (routeWorkflowVersion && window.history.state?.fromWorkflowVersions) {
                    window.history.back()
                    return
                  }
                  setTab('workflows')
                }}
              >
                &larr; {taskViewer || window.history.state?.fromTaskDraft ? 'Tasks' : routeWorkflowVersion && window.history.state?.fromWorkflowVersions ? 'Workflow versions' : 'Workflows'}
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
                {activeWorkflowForHeader && !routeWorkflowVersion && (
                  <div className="editor-actions">
                    {canEditWorkflow && (
                      <>
                        <button className="button button-outline button-compact" type="button"
                          onClick={() => openInputContract()} disabled={!canvas || testingWorkflow}
                        >Workflow inputs</button>
                        <button
                          className="button button-outline button-compact"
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
                      </>
                    )}
                    {(canTestWorkflow || showTestStatus) && <button
                      ref={testStatusButton}
                      className="button button-outline button-compact"
                      type="button"
                      onClick={showTestStatus ? () => setTestPanel('expanded') : prepareWorkflowTest}
                      disabled={!showTestStatus && testingWorkflow}
                      aria-expanded={showTestStatus ? false : undefined}
                      title={
                        showTestStatus
                          ? 'Open draft test results'
                          : 'Runs the current draft and can make real external API calls.'
                      }
                    >
                      {showTestStatus
                        ? `${draftTest.preview ? 'Basic test' : 'Test'} ${draftTest.status === 'completed' ? 'passed' : draftTest.status}`
                        : testingWorkflow && !draftTest ? 'Preparing test…' : 'Test Workflow'}
                    </button>}
                    {canEditWorkflow && <button
                      className="button button-outline button-compact"
                      onClick={() => workflowBuilderRef.current?.saveChanges()}
                      disabled={!workflowDirty || !canvas}
                    >
                      Save
                    </button>}
                    {canPublishWorkflow && <button
                      className="button button-primary button-compact"
                      onClick={publishCurrentWorkflow}
                      disabled={publishing}
                    >
                      {publishing ? 'Publishing' : 'Publish'}
                    </button>}
                    <WorkflowActions
                      liveUpdates={liveUpdates}
                      workflow={canvas?.workflow || selectedWorkflow}
                      onLogoChange={saveWorkflowLogo}
                      onOpenWorkflowVersion={openWorkflowVersion}
                      reopenVersions={versionsToReopen === (canvas?.workflow || selectedWorkflow)?.id}
                      onCloseReopenedVersions={closeReopenedVersions}
                      onRename={renameWorkflow}
                      onAnalytics={() => setWorkflowAnalyticsOpen(true)}
                      onDelete={deleteWorkflow}
                      onDuplicate={duplicateWorkflow}
                      onToggle={toggleWorkflow}
                      onFolder={workflowFoldersReady ? moveWorkflowToFolder : undefined}
                      onCreateFolder={canCreateWorkflow && workflowFoldersReady ? createWorkflowFolder : undefined}
                      folders={workflowFolders}
                    />
                  </div>
                )}
                {allows(activeWorkflowForHeader, 'restore_version') && routeWorkflowVersion && !taskViewer && (
                  <div className="editor-actions">
                    <button
                      className="button button-primary button-compact"
                      type="button"
                      onClick={() => setConfirmRestoreVersion(true)}
                      disabled={restoringVersion}
                    >
                      Restore version
                    </button>
                  </div>
                )}
              </div>
              {taskViewer && (
                <TaskWorkflowExecution
                  key={taskViewer.id}
                  liveRevision={liveUpdates.tasks}
                  task={taskViewer}
                  canvas={canvas}
                  loading={canvasLoading || Boolean(canvasLoadError) || !canvas}
                  onTaskChange={setTaskViewer}
                  testRun={testRun}
                />
              )}
              {testBlocker && (
                <div className="workflow-test-blocker" role="alert">
                  <span>{testBlocker.message}</span>
                  {testBlocker.editInputs && (
                    <button className="workflow-test-recovery-link" type="button" onClick={() => openInputContract(true)}>
                      Open Workflow inputs
                    </button>
                  )}
                  {testBlocker.nodeId && (
                    <button className="workflow-test-recovery-link" type="button"
                      onClick={() => workflowBuilderRef.current?.openNode(testBlocker.nodeId)}
                    >Open node settings</button>
                  )}
                </div>
              )}
              {draftTest && testPanel !== 'hidden' && (
                <WorkflowDraftTestPanel
                  execution={draftTest}
                  canvas={canvas}
                  collapsed={testPanel === 'collapsed'}
                  onToggle={() => setTestPanel((current) => current === 'expanded' ? 'collapsed' : 'expanded')}
                  onClose={() => setTestPanel('hidden')}
                  onOpenNode={(nodeId) => {
                    setTestPanel('collapsed')
                    workflowBuilderRef.current?.openNode(nodeId)
                  }}
                />
              )}
              <div className="workflow-builder-shell">
                <Suspense fallback={<LoadingState label="Loading workflow editor…" />}>
              <WorkflowBuilder
                key={`${routeWorkflowId}:${routeWorkflowVersion || 'draft'}`}
                ref={workflowBuilderRef}
                workflowRevision={liveUpdates.workflows}
                canvasUpdate={liveUpdates.canvasUpdate}
                parameterPreviewEvents={parameterPreviewEvents.current}
                workflowId={routeWorkflowId || selectedWorkflow?.id}
                workspaceId={workspaceId}
                viewportUserId={user.id || user.user_id}
                viewportVersion={routeWorkflowVersion}
                canvas={canvas}
                testRun={draftTest}
                canvasLoading={canvasLoading}
                onNodeDefinitionsLoadingChange={setWorkflowNodeDefinitionsLoading}
                canvasLoadError={canvasLoadError}
                onRetryCanvasLoad={() =>
                  setCanvasLoadAttempt((attempt) => attempt + 1)
                }
                onCanvasChange={setCanvas}
                readOnly={!canEditWorkflow || Boolean(routeWorkflowVersion)}
                readOnlyMessage={
                  taskViewer && routeWorkflowVersion
                    ? 'Viewing the published version for this task.'
                    : undefined
                }
                canUseCredentials={hasConfirmedWorkspacePermission('credentials.use')}
                canListAiConnections={
                  hasConfirmedWorkspacePermission('credentials.use') ||
                  hasConfirmedWorkspacePermission('credentials.manage')
                }
                canManageNodeTypes={hasConfirmedWorkspacePermission(
                  'node_types.manage',
                )}
                onDirtyChange={(dirty) => {
                  workflowDirtyRef.current = dirty
                  setWorkflowDirty(dirty)
                }}
              />
                </Suspense>
                {(canvasLoading || workflowNodeDefinitionsLoading) && (
                  <div className="workflow-builder-loading-overlay" role="status" aria-live="polite">
                    <span className="workflow-canvas-loading-spinner" aria-hidden="true" />
                    <div><strong>Loading workflow…</strong><small>Preparing canvas and node library</small></div>
                  </div>
                )}
              </div>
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
              revision={notificationRevision}
              liveRevision={liveUpdates.inbox}
              workspaces={workspaces}
              showHeader
              reload={loadNotifications}
              onReadAll={() => markAllRead()}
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
      {confirmSignOut && (
        <SignOutDialog
          onClose={() => setConfirmSignOut(false)}
          onConfirm={signOut}
        />
      )}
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
      {aiWorkspaceOptions && (
        <DialogShell
          title={aiWorkspaceOptions.length ? 'Choose a workspace' : 'AI workflow builder'}
          onClose={() => setAiWorkspaceOptions(null)}
        >
          {aiWorkspaceOptions.length ? (
            <form className="workspace-action-form" onSubmit={(event) => {
              event.preventDefault()
              const id = new FormData(event.currentTarget).get('workspace')
              openAiBuilder(aiWorkspaceOptions.find((item) => item.id === id))
            }}>
              <label className="member-role-field">
                Workspace
                <select className="form-control" name="workspace" defaultValue={defaultAiBuilderWorkspace.id}>
                  {aiWorkspaceOptions.map((item) => (
                    <option key={item.id} value={item.id}>{item.name}</option>
                  ))}
                </select>
              </label>
              <div className="modal-actions">
                <button className="button button-primary" type="submit">Continue</button>
              </div>
            </form>
          ) : (
            <div className="workspace-action-form">
              <p>You need permission to create workflows in a workspace to use AI Builder.</p>
            </div>
          )}
        </DialogShell>
      )}
      {aiBuilderWorkspace && (
        <Suspense fallback={<DialogShell title="AI Builder" onClose={() => setAiBuilderWorkspace(null)}>
          <LoadingState label="Loading AI Builder…" />
        </DialogShell>}>
        <WorkflowAiBuilderDialog
          workspaceId={aiBuilderWorkspace.id}
          workspaceName={aiBuilderWorkspace.name}
          onClose={() => setAiBuilderWorkspace(null)}
          onCreated={handleAiWorkflowCreated}
        />
        </Suspense>
      )}
      {workflowAiEditOpen && (canvas?.workflow || selectedWorkflow) && (
        <Suspense fallback={<DialogShell title="AI Edit" onClose={() => setWorkflowAiEditOpen(false)}>
          <LoadingState label="Loading AI Edit…" />
        </DialogShell>}>
        <WorkflowAiEditDialog
          workflow={canvas?.workflow || selectedWorkflow}
          canvas={canvas}
          onClose={() => setWorkflowAiEditOpen(false)}
          onApplied={(updated) => setCanvas(updated)}
        />
        </Suspense>
      )}
      {inputContractDraft && (
        <WorkflowInputContractDialog inputs={inputContractDraft.inputs}
          suggested={inputContractDraft.suggested} continueToTest={inputContractDraft.resumeTest}
          onSave={saveInputContract} onClose={() => setInputContractDraft(null)} />
      )}
      {testInputDialog && (
        <DialogShell title="Test workflow" dialogClassName="workflow-input-dialog"
          closeDisabled={testingWorkflow} onClose={() => setTestInputDialog(null)}
        >
          <form className="workflow-input-form" onSubmit={runWorkflowTest}>
            <div className="workflow-input-scroll workflow-test-input-scroll">
              <fieldset className="workflow-test-mode">
                <legend>Test mode</legend>
                <div className="workflow-test-mode-options">
                  {[['preview', 'Basic test'], ['live', 'Live test']].map(([mode, label]) => (
                    <label key={mode}>
                      <input type="radio" name="workflow-test-mode" value={mode}
                        checked={testMode === mode} disabled={testingWorkflow}
                        onChange={() => {
                          setTestMode(mode)
                          setTestDelivery((current) => ({ ...current, confirmed: false }))
                          setTestInputError('')
                        }} />
                      {label}
                    </label>
                  ))}
                </div>
                <small>{testMode === 'preview'
                  ? 'Runs workflow logic with sample AI output. No messages are sent.'
                  : 'Uses connected services and sends to the selected destinations.'}</small>
                {testAiConnectionIssue && (
                  <div className="workflow-test-mode-warning" role="status">
                    <strong>Live AI connection required</strong>
                    <span>{testAiConnectionIssue}</span>
                  </div>
                )}
                {!testAiConnectionIssue && testRequiresPublishedConnections && !testInputDialog.canvas.workflow.published_version && (
                  <small role="status">Publish the draft with these connections to run a live test.</small>
                )}
              </fieldset>
              {testInputDialog.entries.length > 1 && (
                <label className="form-field">
                  <span>Start from</span>
                  <select className="form-control form-control-compact" required value={testEntry}
                    onChange={(event) => {
                      setTestEntry(event.target.value)
                      setTestDelivery((current) => ({ ...current, mode: 'test', confirmed: false }))
                    }}
                  >
                    <option value="">Choose an entry trigger</option>
                    {testInputDialog.entries.map((item) => (
                      <option key={item.id} value={item.id}>{item.name || item.node_type}</option>
                    ))}
                  </select>
                </label>
              )}
              {(testInputDialog.entries.length <= 1 || testEntry) && (
                <WorkflowRunInputFields
                  fields={declaredWorkflowInputs(testInputDialog.canvas)}
                  input={testInput}
                  onChange={setTestInput}
                />
              )}
              {testMode === 'live' && (testInputDialog.entries.length <= 1 || testEntry) && (
                <DraftTestDeliveryFields plan={testPlan} value={testDelivery} onChange={setTestDelivery}
                  approvedTargets={approvedTestTargets} disabled={testingWorkflow || Boolean(testDeliveryUnavailable)} />
              )}
            </div>
            <div className="workflow-input-footer">
              {testInputError && <p role="alert">{testInputError}</p>}
              <div className="modal-actions workflow-test-input-actions">
                <button className="button button-primary button-compact" type="submit"
                  disabled={testRunBlocked}
                >Run test</button>
              </div>
            </div>
          </form>
        </DialogShell>
      )}
      {folderNameDialog && (
        <DialogShell
          title={folderNameDialog.folder ? 'Rename workflow folder' : 'Create workflow folder'}
          closeDisabled={folderSaving}
          onClose={() => setFolderNameDialog(null)}
          backdropClassName="workflow-dialog-backdrop"
          dialogClassName="workspace-action-dialog workflow-action-dialog"
        >
          <form
            className="modal-form workspace-action-form"
            onSubmit={async (event) => {
              event.preventDefault()
              if (folderSaving) return
              setFolderSaving(true)
              setFolderError('')
              try {
                const name = newFolderName.trim()
                if (folderNameDialog.folder) await renameWorkflowFolder(folderNameDialog.folder, name)
                else await createWorkflowFolder(name)
                setNewFolderName('')
                setFolderNameDialog(null)
                setNotice(folderNameDialog.folder ? 'Folder renamed.' : 'Folder created.')
              } catch (err) {
                setFolderError(err.message || 'Could not save the folder.')
              } finally {
                setFolderSaving(false)
              }
            }}
          >
            <label className="form-field">
              Folder name
              <input
                className="form-control"
                autoFocus
                required
                maxLength={100}
                disabled={folderSaving}
                value={newFolderName}
                onChange={(event) => setNewFolderName(event.target.value)}
              />
            </label>
            <FormFeedback error={folderError} />
            <div className="modal-actions">
              <button
                className="button button-subtle button-compact"
                type="button"
                onClick={() => setFolderNameDialog(null)}
                disabled={folderSaving}
              >
                Cancel
              </button>
              <button className="button button-primary button-compact" disabled={folderSaving || !newFolderName.trim()}>
                {folderSaving ? 'Saving…' : folderNameDialog.folder ? 'Save name' : 'Create folder'}
              </button>
            </div>
          </form>
        </DialogShell>
      )}
      {folderToDelete && (
        <ConfirmationDialog
          title="Delete workflow folder?"
          confirmLabel="Delete folder"
          busyLabel="Deleting…"
          onClose={() => setFolderToDelete(null)}
          onConfirm={() => deleteWorkflowFolder(folderToDelete)}
          backdropClassName="workflow-dialog-backdrop"
          dialogClassName="workspace-action-dialog workflow-action-dialog"
        >
          <p>Workflows in <strong>{folderToDelete.name}</strong> will be kept in All workflows.</p>
        </ConfirmationDialog>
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
      {leavingWorkspace && (
        <WorkspaceLeaveDialog
          workspace={leavingWorkspace}
          busy={workspaceActionBusy}
          onClose={() => setLeavingWorkspace(null)}
          onConfirm={leaveWorkspace}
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
        <DialogShell
          title="Unsaved workflow changes"
          onClose={cancelPendingNavigation}
        >
          <div className="modal-form workspace-action-form">
            <p>Save your changes before leaving this workflow?</p>
            <div className="modal-actions">
              <button
                type="button"
                className="button button-subtle button-compact"
                onClick={cancelPendingNavigation}
              >
                Cancel
              </button>
              <button
                type="button"
                className="button button-danger button-compact"
                onClick={leaveWithoutSaving}
              >
                Leave without saving
              </button>
              <button
                type="button"
                className="button button-primary button-compact"
                onClick={saveAndContinueNavigation}
              >
                Save and leave
              </button>
            </div>
          </div>
        </DialogShell>
      )}
      {workflowAnalyticsOpen && (
        <DialogShell
          title={`${canvas?.workflow?.name || selectedWorkflow?.name || 'Workflow'} analytics`}
          onClose={() => setWorkflowAnalyticsOpen(false)}
          dialogClassName="workspace-action-dialog workflow-analytics-dialog"
        >
          <Suspense fallback={<LoadingState label="Loading analytics…" />}>
          <WorkflowAnalyticsPanel
            workflow={canvas?.workflow || selectedWorkflow}
          />
          </Suspense>
        </DialogShell>
      )}
      {confirmRestoreVersion && (
        <ConfirmationDialog
          title={`Restore version ${routeWorkflowVersion}?`}
          busy={restoringVersion}
          error={error}
          confirmLabel="Restore version"
          busyLabel="Restoring..."
          confirmClassName="button button-primary"
          onClose={() => setConfirmRestoreVersion(false)}
          onConfirm={restoreWorkflowVersion}
        >
          <p>
            This copies version {routeWorkflowVersion} into the current workflow
            draft. Your existing draft will be replaced.
          </p>
        </ConfirmationDialog>
      )}
    </div>
  )
}
