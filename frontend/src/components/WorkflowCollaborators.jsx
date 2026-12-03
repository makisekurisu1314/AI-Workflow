import { ProfileAvatar } from './ProfileAvatar'
import React from 'react'

function CollaboratorAvatar({ editor: { name, avatar, user_id: userId } }) {
  const tone = (userId?.charCodeAt(userId.length - 1) || 0) % 4
  return <ProfileAvatar className="workflow-collaborator-avatar" data-tone={tone} name={name} avatar={avatar} letters={2} />
}

export function WorkflowCollaborators({ editors, nodes, onLocate }) {
  return (
    <ul className="workflow-collaborators-list" aria-label="Online collaborators">
      {editors.map((editor) => {
        const node = nodes.find((item) => item.id === editor.node_id)
        return (
          <li key={editor.user_id}>
            <CollaboratorAvatar editor={editor} />
            <div>
              <strong>{editor.name}</strong>
              {node ? (
                <button type="button" title={`Locate ${node.name} on the canvas`} onClick={() => onLocate(node)}>
                  Editing · {node.name}
                </button>
              ) : <small>Viewing</small>}
            </div>
          </li>
        )
      })}
    </ul>
  )
}

export function WorkflowNodeCollaborators({ editors }) {
  const label = `Editing: ${editors.map((editor) => editor.name).join(', ')}`
  return (
    <span className="workflow-node-collaborators" title={label} role="img" aria-label={label}>
      <CollaboratorAvatar editor={editors[0]} />
      {editors.length > 1 && <span aria-hidden="true">+{editors.length - 1}</span>}
    </span>
  )
}
