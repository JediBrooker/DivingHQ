// Event-only codes are valid row keys, never profile addresses.
export function hasResultProfile(id) {
  return !!id && !String(id).startsWith('private-')
}
