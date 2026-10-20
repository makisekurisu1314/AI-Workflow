import React, { useState } from 'react'
import { Icon } from '../components/Icon'
import { PageHeader } from '../components/PageHeader'

const helpPages = [
  {
    id: 'getting-started',
    title: 'Getting started',
    summary: 'Create a workspace and build your first workflow.',
    icon: 'layers',
    sections: [
      [
        'Create a workspace',
        'Open Workspaces and create a workspace for the workflows and teammates you want to manage together.',
      ],
      [
        'Create a workflow',
        'Open the workspace Workflows tab, choose Add New Workflow, then add a trigger and the steps you want to run. Connect each node and fill in its required settings.',
      ],
      [
        'Test and publish',
        'Use Test workflow to run a draft. When the run succeeds, publish it. Triggered workflows must also be enabled before their schedule or webhook can run.',
      ],
    ],
  },
  {
    id: 'workflows',
    title: 'Workflow builder',
    summary: 'Understand nodes, connections, testing, and publishing.',
    icon: 'grid',
    sections: [
      [
        'Add and connect nodes',
        'Add nodes from the node library, then connect an output to the next node input. Select a node to configure its fields in the inspector.',
      ],
      [
        'Fix configuration errors',
        'A node marked invalid is missing a required value or has a value in the wrong format. Open the node inspector and complete the highlighted fields.',
      ],
      [
        'Publish changes',
        'Test your draft, then publish it to create a published version. Changes to a published workflow are made in a new draft.',
      ],
    ],
  },
  {
    id: 'credentials',
    title: 'Credentials and connections',
    summary: 'Save service tokens and configure AI providers securely.',
    icon: 'settings',
    sections: [
      [
        'Save a service connection',
        'In the workspace Credentials tab, choose a connection type, enter a name and token, then save. Select that saved connection in the matching workflow node.',
      ],
      [
        'Add an AI connection',
        'Choose a provider and model. Providers that require authentication also need a saved provider API key. The AI node can then select the saved AI connection.',
      ],
      [
        'Delete a connection',
        'A connection cannot be deleted while an enabled workflow or AI connection uses it. The error identifies the workflow when one is directly referencing it.',
      ],
    ],
  },
  {
    id: 'schedules',
    title: 'Schedule triggers',
    summary: 'Choose the time and timezone for a scheduled workflow.',
    icon: 'clock',
    sections: [
      [
        'Set the schedule',
        'In the Schedule node, set Minute and Hour for the time of day, then set Day, Month, and Weekday. Use * for any value. For example, minute 0 and hour 9 with the remaining fields set to * runs daily at 09:00.',
      ],
      [
        'Choose a timezone',
        'Set the node Timezone to an IANA timezone such as Asia/Kuala_Lumpur. The schedule is interpreted in that timezone.',
      ],
      [
        'Enable the workflow',
        'Publish the workflow and enable it. A saved schedule will not run while the workflow is disabled.',
      ],
    ],
  },
  {
    id: 'notifications',
    title: 'Notifications and activity',
    summary: 'Review workflow updates and execution notifications.',
    icon: 'bell',
    sections: [
      [
        'Open a notification',
        'Select a notification to see its type, related resource, workflow name when available, date, time, and read status. Opening an unread notification marks it as read.',
      ],
      [
        'Filter and browse',
        'Use the filter tabs to view all, unread, task, or execution notifications. Use the page controls at the bottom to browse longer lists.',
      ],
      [
        'Activity log',
        'The workspace Activity tab shows recent events. Workflow activity logs can also show earlier workflow versions and let you view or restore a version.',
      ],
    ],
  },
  {
    id: 'roles',
    title: 'Workspace roles and permissions',
    summary: 'Create roles and control what workspace members can do.',
    icon: 'user',
    sections: [
      [
        'Create or edit a role',
        'Open the workspace Members tab and use the Roles area to create a custom role. Give it a clear name and select only the permissions that role needs. You can return later to edit the role.',
      ],
      [
        'Choose permissions',
        'Workflow permissions control reading, creating, editing, deleting, publishing, and running workflows. Task permissions control managing, working on, and reviewing tasks. Credential permissions separately control managing saved connections and using them in workflows.',
      ],
      [
        'Manage member access',
        'In the Members list, use a member’s actions menu to change their role or remove them, if your role has the required permission. Owners retain full workspace access.',
      ],
      [
        'Least access needed',
        'Give each role only the permissions needed for its work. For example, someone who only runs workflows may need workflow read and execute access without permission to publish or manage credentials.',
      ],
    ],
  },
  {
    id: 'members',
    title: 'Inviting and managing members',
    summary: 'Invite teammates and manage their workspace access.',
    icon: 'user',
    sections: [
      [
        'Invite a teammate',
        'Open the workspace Members tab, enter the teammate’s email address, and send the invitation. They need to accept the invitation to join.',
      ],
      [
        'Assign a role',
        'After a teammate joins, use the actions menu on their member row to assign an available role. The role determines which workspace tabs and actions they can use.',
      ],
      [
        'Join code',
        'Workspace join codes can be managed from workspace settings if your role has permission. Share a join code only with people who should be able to request access.',
      ],
    ],
  },
  {
    id: 'versions',
    title: 'Workflow activity and versions',
    summary: 'View earlier workflow canvases and restore a version.',
    icon: 'clock',
    sections: [
      [
        'Open workflow activity',
        'From the Workflows list, open a workflow’s options menu and choose Activity log to review its recorded changes.',
      ],
      [
        'View an earlier canvas',
        'Select an activity entry to open the workflow canvas as it looked for that version. The historical canvas is read-only.',
      ],
      [
        'Restore a version',
        'Choose Restore version in the historical canvas and review the confirmation dialog. Restoring creates a new draft based on that version; it does not erase the later history. Review and test the draft before publishing.',
      ],
    ],
  },
  {
    id: 'troubleshooting',
    title: 'Troubleshooting',
    summary: 'Common reasons a workflow test or schedule may fail.',
    icon: 'help',
    sections: [
      [
        '401 or 403 from a service',
        'A 401 usually means the token is missing or invalid. A 403 usually means the connected account or bot does not have access to the target resource. Check the saved token and the service permissions.',
      ],
      [
        'Schedule did not run',
        'Confirm the workflow is published and enabled, then check the Schedule node timezone and cron fields. Scheduled runs happen at the next matching time.',
      ],
      [
        'Execution resource not found',
        'The execution may have been removed or may not be available in the current workspace. Return to the workflow and check its recent executions.',
      ],
    ],
  },
]

export default function HelpCenterPage() {
  const [activePageId, setActivePageId] = useState('')
  const activePage = helpPages.find((item) => item.id === activePageId)

  return (
    <section className="reference-section help-center-page">
      <PageHeader
        className="app-page-header"
        eyebrow="HELP CENTER"
        title="Help & Support"
        description="Guides for building and running workflows."
      />
      {activePage ? (
        <article className="reference-card help-article">
          <button
            className="help-back-button"
            type="button"
            onClick={() => setActivePageId('')}
          >
            <Icon name="chevron" size={14} /> All help topics
          </button>
          <div className="help-article-heading">
            <span className="help-topic-icon">
              <Icon name={activePage.icon} size={19} />
            </span>
            <div>
              <h2>{activePage.title}</h2>
              <p>{activePage.summary}</p>
            </div>
          </div>
          <div className="help-article-sections">
            {activePage.sections.map(([title, body]) => (
              <section key={title}>
                <h3>{title}</h3>
                <p>{body}</p>
              </section>
            ))}
          </div>
        </article>
      ) : (
        <div className="help-topic-grid">
          {helpPages.map((item) => (
            <button
              className="reference-card help-topic-card"
              type="button"
              key={item.id}
              onClick={() => setActivePageId(item.id)}
            >
              <span className="help-topic-icon">
                <Icon name={item.icon} size={19} />
              </span>
              <span className="help-topic-copy">
                <strong>{item.title}</strong>
                <small>{item.summary}</small>
              </span>
              <Icon name="chevron" size={15} />
            </button>
          ))}
        </div>
      )}
    </section>
  )
}
