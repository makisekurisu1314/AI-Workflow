import React from 'react'

export function workflowErrorMessage(
  error,
  canvas,
  definitions = canvas?.node_definitions || [],
) {
  if (
    error?.code !== 'INVALID_NODE_SETTINGS' ||
    !Array.isArray(error.details) ||
    !error.details.length
  ) {
    return error?.message || 'Could not update the workflow.'
  }

  return (
    <span style={{ display: 'block', maxHeight: '40vh', overflowY: 'auto' }}>
      <strong>Check these node fields:</strong>
      {error.details.map((issue, index) => {
        const node = canvas?.nodes?.find((item) => item.id === issue.node_id)
        const definition = definitions.find(
          (item) =>
            item.node_type === node?.node_type &&
            item.version === node?.node_type_version,
        )
        const key = issue.field?.replace(/^(setting|bindings)\./, '')
        const field = definition?.fields?.find((item) => item.key === key)
        const label = field?.label || key || 'Configuration'
        let message =
          issue.code === 'REQUIRED_SETTING'
            ? 'This field is required.'
            : issue.message || 'Check this field.'
        if (issue.code === 'INVALID_SETTING' && field) {
          const hints = []
          if (field.choices?.length)
            hints.push(
              `Choose one of: ${field.choices.map((choice) => field.choice_labels?.[choice] || choice).join(', ')}.`,
            )
          else
            hints.push(
              `Enter a valid ${field.kind === 'integer' ? 'whole number' : field.kind}.`,
            )
          if (field.min_length != null)
            hints.push(`At least ${field.min_length} characters.`)
          if (field.max_length != null)
            hints.push(`At most ${field.max_length} characters.`)
          if (field.minimum != null) hints.push(`Minimum: ${field.minimum}.`)
          if (field.maximum != null) hints.push(`Maximum: ${field.maximum}.`)
          message = hints.join(' ')
        }
        return (
          <span
            key={`${issue.node_id}-${issue.field}-${index}`}
            style={{ display: 'block', marginTop: 6 }}
          >
            <strong>
              {node?.name || definition?.name || issue.node_id || 'Node'} ·{' '}
              {label}
            </strong>
            : {message}
          </span>
        )
      })}
    </span>
  )
}
