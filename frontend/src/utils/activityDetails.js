import { humanizeKind } from './format.js'

export function activityDetail(item, { workflows = [], folders = [], workspace } = {}) {
  if (item.resource_name) return item.resource_name

  const id = item.resource_id
  const workflowId = item.resource_type === 'workflow' ? id : item.workflow_id
  const workflowName = workflowId && workflows.find((workflow) => workflow.id === workflowId)?.name
  if (workflowName) return workflowName

  if (item.resource_type === 'workflow_folder') {
    return folders.find((folder) => folder.id === id)?.name || 'Folder'
  }
  if (item.resource_type === 'workspace') {
    return (workspace && workspace.id === id && workspace.name) || item.workspace_name || 'Workspace'
  }
  return humanizeKind(item.resource_type || '') || 'Workspace activity'
}
