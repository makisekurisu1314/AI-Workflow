export function requiredSettingIssues(
  node,
  definition,
  valueOverrides = {},
  bindingOverrides = {},
) {
  if (!node || !definition) return []
  const settings = node.setting || {}
  const defaults = definition.default_setting || {}
  const bindings = node.bindings || {}

  return (definition.fields || []).filter((field) => {
    if (!field.required) return false
    const hasBindingOverride = Object.hasOwn(bindingOverrides, field.key)
    const isBound = hasBindingOverride
      ? Boolean(bindingOverrides[field.key])
      : Object.hasOwn(bindings, field.key)
    if (isBound) return false

    const override = valueOverrides[field.key]
    const hasOverride = override !== undefined && override !== null
    const hasSetting = Object.hasOwn(settings, field.key)
    const hasDefault = Object.hasOwn(defaults, field.key)
    if (!hasOverride && !hasSetting && !hasDefault) return true

    const value = hasOverride
      ? override
      : hasSetting
        ? settings[field.key]
        : defaults[field.key]
    if (value === null) return !field.nullable

    switch (field.kind) {
      case 'string': {
        if (typeof value !== 'string') return true
        const length = [...value].length
        return (
          (field.min_length != null && length < field.min_length) ||
          (field.max_length != null && length > field.max_length) ||
          (field.choices?.length && !field.choices.includes(value))
        )
      }
      case 'integer':
        return (
          !Number.isInteger(value) ||
          (field.minimum != null && value < field.minimum) ||
          (field.maximum != null && value > field.maximum)
        )
      case 'boolean':
        return typeof value !== 'boolean'
      case 'object':
        return !value || typeof value !== 'object' || Array.isArray(value)
      case 'array':
        return !Array.isArray(value)
      default:
        return false
    }
  })
}
