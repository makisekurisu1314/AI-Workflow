export function allows(resource, action) {
  return resource?.allowed_actions?.includes(action) === true
}
