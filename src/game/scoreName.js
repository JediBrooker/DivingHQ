// Shared by the form and API. Fold common substitutions only for moderation.
// This is a first pass, so every visible tag can also be reported for review.
const blocked =
  /fuck|shit|bitch|cunt|dickhead|wanker|asshole|arsehole|bastard|pussy|porn|nigg[ae]|fagg?[o0]t|retard|whore|slut|nazi|hitler|kill(yourself|urself)|puta|mierda|merde|scheisse|fotze|kurwa|сука|бляд|傻逼|操你|ちんこ|씨발|개새끼/u
const short =
  /^(ass|fuk|fck|fuc|fag|cum|kys|sex|xxx|dick|cock|twat|nig|kkk|wtf|admin|moderator|divinghq|support)$/
const substitutions = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', 8: 'b' }

export function scoreName(value, initials = false) {
  if (typeof value !== 'string' || value.length > 64) return null
  const tag = value.normalize('NFKC')
  if (initials) {
    if (!/^[A-Z]{3}$/.test(tag)) return null
  } else if (
    [...tag].length > 16 ||
    !/^\p{L}[\p{L}\p{M}0-9_-]*$/u.test(tag) ||
    /\d{5}/.test(tag) ||
    /[\p{Default_Ignorable_Code_Point}]/u.test(tag)
  )
    return null
  const folded = tag
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\p{M}_-]/gu, '')
    .replace(/ß/g, 'ss')
    .replace(/[0134578]/g, (digit) => substitutions[digit])
  const simple = folded.replace(/(.)\1+/gu, '$1')
  if (blocked.test(folded) || short.test(folded) || blocked.test(simple) || short.test(simple)) return null
  return tag
}
