// Check presentation contexts in Vue and JS. Values used as identifiers,
// comparisons, API enums and storage keys must stay stable across locales.
const fs = require('node:fs')
const path = require('node:path')
const { parse } = require('@vue/compiler-sfc')
const babel = require('@babel/parser')
const root = path.resolve(__dirname, '..')
const copyCalls = new Set(['$msg', 'uiText', 'serviceText', 'noticeText', 'recipientText'])
const attr = /^(?:title|alt|label|placeholder|aria-(?:label|description|valuetext|roledescription|placeholder)|summary|caption|text|header|heading|help|hint|prompt|eyebrow|subtitle|tooltip|description|subheading|feedback|data-tooltip|.*(?:Label|Title|Text|Hint|Message)|[\w-]+-(?:label|text|title|hint|message|placeholder|description))$/
const field = /^(?:label|groupLabel|title|message|body|text|placeholder|tooltip|description|alert|detail|subtitle|prompt|help|note|summary|hint|heading|cta|subject|labelText|emptyText|confirmLabel|confirmText|cancelText|cancelLabel|shortLabel|longLabel|error|warning|blurb|caption|ariaLabel|sub|desc|instructions|intro|notice)$/
const feedback = /^(?:alert|confirm|prompt|notify|showToast|toast|ask|showError|showWarning|showSuccess|setError|openConfirm|setStatus|showMessage|setMessage|setPageTitle)$/
const stable = /^(?:STRIPE_SECRET_KEY|STRIPE_WEBHOOK_SECRET|DivingHQ|Diving|DIVINGHQ|DIVING|HQ|Diving HQ|World Aquatics|Google Play|App Store|Stripe|YouTube|OBS|NDI|PDF|CSV|USD|AUD|NZD|EUR|GBP|UTC|DOB|N\/A|DNS|DNF|DSQ|TBC|TBD|HTML|RGB|URL|HTTP|HTTPS|HTML5|Safari|Apple|Android|Google|Windows|macOS|Chrome|iOS|SMS|JSON|QR|PNG|JPEG|WebSocket|USB|UDP|Daktronics|DiveRecorder|FINA|POST|GET|DELETE|PUT|PATCH|OPTIONS|HEAD|HH:mm|YYYY-MM-DD|h:mm|true|false|GBR|AUS|NZL-1|SYS|Esc|Space|Enter|[A-Z]{2}|\d+-digit|numeric|short|long|en-GB|en-US|· Sam Lee|Harbour Cup|Mia Park|Zoe Silva|Ava Chen|Kai Reed|Noah Tan|Luis Lima|BAY|TID)$/
function looksLikeCopy(text) {
  return /[a-z]{3}|\b(no|or|to|ok|go|on|by|of|in|at|up|if|vs|hi|an|is|it|do|be|as|us)\b/i.test(text) &&
    !stable.test(text) && !/^(?:username,round_1_code,round_1_pos,|\/|https?:|mailto:|\S+@\S+\.\S+$|[a-z][a-z0-9_.-]*[_.][\w.-]+$|[a-z]+[A-Z]\w+$|[a-z]+-[a-z-]+$|#[\da-f]+$)/.test(text)
}
const callName = n => n?.callee?.name || n?.callee?.property?.name
const propName = n => n?.key?.name || n?.key?.value
function inspect(filename, source) {
  const server = !filename.startsWith('src/')
  const issues = [], keys = new Set()
  function record(text, start, end, context, args = []) {
    if (!looksLikeCopy(text)) return
    issues.push({ text, start, end, context, args })
  }
  function expression(code, start, context = '') {
    if (!code.trim()) return
    const tree = context ? babel.parseExpression(code) : babel.parse(code, { sourceType: 'unambiguous' })
    function walk(node, ancestors) {
      if (!node?.type) return
      if (node.type === 'CallExpression' && copyCalls.has(callName(node))) {
        const first = node.arguments[0]
        if (first?.type === 'StringLiteral') {
          const caller = callName(ancestors[0])
          if (['RegExp', 'CustomEvent', 'matchMedia', 'querySelector', 'getItem', 'setItem'].includes(caller) ||
              /^(?:npm run |referee:|STRIPE_[A-Z_]+$|repeat\(auto-|width=\d+,height=)|subject_user_id=/.test(first.value)) {
            issues.push({ text: 'Keep technical values literal: ' + first.value, start: start + first.start })
          } else keys.add(first.value)
        }
      }
      if (node.type === 'StringLiteral' || node.type === 'TemplateLiteral') {
        const parent = ancestors[0]
        const key = propName(parent)
        const fn = callName(parent)
        const text = node.type === 'StringLiteral' ? node.value :
          node.quasis.map((q, i) => (i ? '{' + (i - 1) + '}' : '') + q.value.cooked).join('')
        const display = () => {
          if (filename === 'src/i18n/index.js' && key === 'label') return false // language autonyms
          if (!parent || copyCalls.has(fn) || ['t', '$t', 'tc', '$tc', 'pdfTranslate'].includes(fn)) return false
          if (parent.type === 'ObjectProperty' && parent.key === node) return false
          if (parent.type === 'BinaryExpression' && parent.operator !== '+') return false
          if (parent.type?.includes('MemberExpression') || parent.type === 'SwitchCase') return false
          if (ancestors.some((a, i) => a.type === 'ConditionalExpression' && a.test === (i ? ancestors[i - 1] : node))) return false
          if (context) return (!fn || feedback.test(fn)) && (!key || field.test(key))
          if (parent.type === 'ObjectProperty') {
            if (key === 'label' && ancestors[1]?.properties?.some(p => propName(p) === 'labelKey')) return false
            if (server) return ['error', 'message', 'subject', 'title', 'body'].includes(key) && /[A-Z][a-z]|[a-z] [a-z]/.test(text)
            return field.test(key) && !/^[a-z-]+$/.test(text)
          }
          if (server && ['bad', 'retireBlocked'].includes(fn)) return true
          if (!server && ['Error', 'DOMException'].includes(fn) && /[A-Z][a-z]+ [a-z]+/.test(text) &&
              !/^(?:Outbox session|Cannot save a session|Set VITE_|VITE_|outbox\.)/.test(text)) return true
          return feedback.test(fn) || (filename === 'routes/pdf.js' && fn === 'text')
        }
        if (display()) {
          const args = (node.expressions || []).map(n => code.slice(n.start, n.end))
          record(text, start + node.start, start + node.end, context || 'script', args)
        }
      }
      for (const [key, value] of Object.entries(node)) {
        if (['loc', 'extra', 'comments', 'leadingComments', 'innerComments', 'trailingComments', 'tokens'].includes(key)) continue
        if (Array.isArray(value)) {
          for (const child of value) walk(child, [node, ...ancestors])
        } else if (value?.type) walk(value, [node, ...ancestors])
      }
    }
    walk(tree, [{}])
  }
  function template(node) {
    if (node.type === 2) record(node.content.trim().replace(/\s+/g, ' '), node.loc.start.offset, node.loc.end.offset, 'text')
    if (node.type === 5) expression(node.content.content, node.content.loc.start.offset, 'interpolation')
    if (node.type === 1) {
      for (const a of node.props) {
        const name = a.arg?.content || a.name
        const shown = attr.test(name) || ['tip', 'text', 'html'].includes(a.name)
        if (shown && a.type === 6 && a.value) record(a.value.content, a.loc.start.offset, a.loc.end.offset, 'attr')
        if (a.type === 7 && a.exp && shown) expression(a.exp.content, a.exp.loc.start.offset, 'binding')
      }
    }
    for (const child of node.children || []) template(child)
  }
  if (filename.endsWith('.vue')) {
    const { descriptor, errors } = parse(source, { filename })
    if (errors.length) throw errors[0]
    const { template: tpl, script, scriptSetup } = descriptor
    if (tpl?.ast) template(tpl.ast)
    for (const part of [script, scriptSetup]) if (part) expression(part.content, part.loc.start.offset)
  } else expression(source, 0)
  return { issues, keys }
}
function files() {
  return ['server.js', ...['src', 'lib', 'routes'].flatMap(dir =>
    fs.readdirSync(path.join(root, dir), { recursive: true }).filter(f => /\.(vue|m?js)$/.test(f)).map(f => dir + '/' + f))]
}
module.exports = { inspect, files, looksLikeCopy }

// Source keys that come from fixed data, rather than a literal at the
// rendering site. The canonical values are still used on the wire.
function catalogue() {
  const ui = new Set(require('../translations/display-values.json'))
  const service = new Set()
  const issues = []
  for (const f of files()) {
    const source = fs.readFileSync(path.join(root, f), 'utf8')
    const result = inspect(f, source)
    for (const key of result.keys) (f.startsWith('src/') ? ui : service).add(key)
    for (const item of result.issues) {
      const line = source.slice(0, item.start).split('\n').length
      issues.push(f + ':' + line + ' ' + item.text.slice(0, 80))
    }
  }
  const articles = new Set()
  const { renderMarkdown } = require('../src/lib/markdown.js')
  const docs = ['privacy-policy', 'terms-of-service', 'support', 'account-deletion'].map(f => 'docs/' + f + '.md')
  const dir = 'src/guide/content'
  const topics = fs.readdirSync(path.join(root, dir)).filter(f => f.endsWith('.md')).map(f => dir + '/' + f)
  for (const f of [...topics, ...docs]) {
    renderMarkdown(fs.readFileSync(path.join(root, f), 'utf8'), text => { articles.add(text); return text })
  }
  return { issues, sources: { ui, service, articles } }
}
module.exports.catalogue = catalogue
if (require.main === module) {
  const { issues, sources } = catalogue()
  for (const [scope, keys] of Object.entries(sources)) {
    const file = path.join(root, 'translations', scope, 'en.json')
    const data = JSON.stringify([...keys].sort(), null, 2) + '\n'
    if (process.argv.includes('--write')) fs.writeFileSync(file, data)
    else if (fs.readFileSync(file, 'utf8') !== data) issues.push(scope + ' has changed. Run npm run extract:copy and npm run translate.')
    console.log(scope, keys.size, 'messages')
  }
  if (issues.length) {
    console.error(issues.slice(0, 50).join('\n'))
    process.exitCode = 1
  }
}
