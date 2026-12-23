// Literal source strings are also the English fallback. Interpolate once,
// after translation, so a name containing "$&" or "{1}" stays literal.
import { shallowRef } from 'vue'

const dictionary = shallowRef({})
const language = shallowRef()
export function setCopy(messages, locale) {
  language.value = locale
  dictionary.value = messages
}
export function copyLocale() { return language.value }
export function uiText(source, ...values) {
  if (typeof source !== 'string') return source
  const dict = dictionary.value
  const text = Object.hasOwn(dict, source) ? source.match(/^\s*/)[0] + dict[source] + source.match(/\s*$/)[0] : source
  return values.length ? text.replace(/\{(\d+)\}/g, (slot, n) => n < values.length ? String(values[n]) : slot) : text
}
