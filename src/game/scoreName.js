// Guest names are opt-in public labels. Preserve the spelling and accents
// while treating repeated spaces and equivalent Unicode spellings alike.
export function scoreName(value) {
  if (typeof value !== 'string' || value.length > 256 || /[\p{C}\p{Zl}\p{Zp}]/u.test(value)) return null
  const name = value
    .normalize('NFC')
    .trim()
    .replace(/\p{Zs}+/gu, ' ')
  return [...name].length <= 64 && /^\p{L}[\p{L}\p{M}'’ʼ.· ‐‑-]*$/u.test(name) ? name : null
}
