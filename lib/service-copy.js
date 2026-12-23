// Per-request or per-socket-event context, never a process-global language.
// Resolve lazily so a verified user's saved preference can take precedence.
const { AsyncLocalStorage } = require('node:async_hooks')
const { SUPPORTED } = require('./server-i18n')
const context = new AsyncLocalStorage()
const messages = new Map()
// Some fixed notice fragments are declared once at module load.
const fragments = new Set()

function withLanguage(resolve, work) {
  return context.run({ resolve, notices: new Map() }, work)
}

function recipientText(source, locale, ...values) {
  if (typeof source !== 'string') return source
  if (locale && locale !== 'en' && SUPPORTED.includes(locale)) {
    if (!messages.has(locale)) {
      try {
        messages.set(locale, require('../translations/service/' + locale + '.json'))
      } catch (error) {
        if (error.code !== 'MODULE_NOT_FOUND') throw error
        messages.set(locale, {})
      }
    }
    const dict = messages.get(locale)
    if (Object.hasOwn(dict, source)) {
      const translated = dict[source]
      source = source.match(/^\s*/)[0] + translated + source.match(/\s*$/)[0]
    }
  }
  return values.length ? source.replace(/\{(\d+)\}/g, (slot, n) =>
    n < values.length ? String(values[n]) : slot) : source
}

function serviceText(source, ...values) {
  return recipientText(source, context.getStore()?.resolve(), ...values)
}

// Fan-out messages may be delivered to several recipients. Keep the original
// template and arguments until dispatch, leaving the existing string payloads
// usable by audit logs and older integrations. Never infer slots by parsing a
// formatted message or send any runtime values to the translation provider.
function noticeText(source, ...values) {
  const original = recipientText(source, 'en', ...values)
  const pending = context.getStore()?.notices
  if (!pending && !values.length) fragments.add(source)
  if (pending) {
    const children = values.map(value => pending.get(value) ||
      (fragments.has(value) ? locale => recipientText(value, locale) : null))
    pending.set(original, locale => recipientText(source, locale,
      ...values.map((value, i) => children[i] ? children[i](locale) : value)))
  }
  return original
}

// Preserve boundaries when a mail body is assembled from paragraphs.
// Only resolve registered fragments. Links and personal data pass through.
function joinNotice(parts, separator = '') {
  const text = parts.join(separator)
  const pending = context.getStore()?.notices
  if (pending) {
    const children = parts.map(part => pending.get(part))
    pending.set(text, locale => parts.map((part, i) =>
      children[i] ? children[i](locale) : part).join(separator))
  }
  return text
}

function renderNotice(text, locale) {
  if (!text || !locale || locale === 'en') return text
  const pending = context.getStore()?.notices
  const render = pending?.get(text)
  if (render) return render(locale)
  return recipientText(text, locale)
}

module.exports = { withLanguage, serviceText, recipientText, noticeText, joinNotice, renderNotice }
