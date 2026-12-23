const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')

test('a translated article retains its original anchors, code and links, and escapes translated text', async () => {
  const { renderMarkdown } = await import('../src/lib/markdown.js')
  const md = '# Next step\n\n[Start](/guide) `Start`'
  const result = renderMarkdown(md, text => ({ 'Next step': 'Suite', Start: 'Aller <ici>' })[text] ?? text)
  assert.match(result, /id="next-step">Suite</)
  assert.match(result, /href="\/guide">Aller &lt;ici&gt;<\/a> <code>Start<\/code>/)
})

test('client and server copy have translations for every supported language', () => {
  for (const scope of ['ui', 'service', 'articles']) {
    const path = './translations/' + scope
    assert.ok(fs.existsSync(path + '/en.json'), 'Missing source for ' + scope)
    const source = require('../translations/' + scope + '/en.json')
    assert.ok(source.length > 0)
    for (const locale of require('../lib/server-i18n').SUPPORTED) {
      if (locale === 'en') continue
      const target = require('../translations/' + scope + '/' + locale + '.json')
      for (const key of source) {
        assert.ok(typeof target[key] === 'string' && target[key].trim(), locale + ' ' + key)
        assert.deepEqual((target[key].match(/\{\d+\}/g) || []).sort(), (key.match(/\{\d+\}/g) || []).sort(), locale + ' ' + key)
      }
    }
  }
})

test('copy guard finds new UI text and server errors, leaving routes, values and translated calls alone', () => {
  const { inspect } = require('../scripts/check-copy')
  const component = `<template><button aria-label="Next step">Enter pool</button>
    <p>{{ ready ? 'Submit now' : $t('common.close') }}</p>
    <option value="Female">{{ $msg('Female') }}</option></template>
    <script setup>const path = '/pool'; const item = { label: 'Open pool' }</script>`
  const found = inspect('src/Test.vue', component)
  assert.deepEqual(found.issues.map(x => x.text).sort(), ['Enter pool', 'Next step', 'Open pool', 'Submit now'])
  assert.deepEqual([...found.keys], ['Female'])
  const technical = inspect('src/app.js', "new CustomEvent(uiText('app:logout'))")
  assert.equal(technical.issues.length, 1)
  assert.equal(technical.keys.size, 0)
  const response = inspect('routes/test.js', 'res.json({ error: "Cannot join this event", status: "Upcoming" })')
  assert.deepEqual(response.issues.map(x => x.text), ['Cannot join this event'])
})

test('language changes replace display text, keeping substitutions literal and English fallback available', async () => {
  const { setCopy, uiText } = await import('../src/lib/copy.js')
  setCopy({ 'Round {0}': 'Ronda {0}' })
  assert.equal(uiText('Round {0}', '$&{1}'), 'Ronda $&{1}')
  setCopy({})
  assert.equal(uiText('Round {0}', 2), 'Round 2')
})

test('concurrent requests and notification recipients use their own locale', async () => {
  const { withLanguage, serviceText, noticeText, renderNotice } = require('../lib/service-copy')
  const es = require('../translations/service/es.json')
  await Promise.all(['es', 'en'].map(locale => withLanguage(() => locale, async () => {
    await new Promise(resolve => setImmediate(resolve))
    const key = 'Invalid username or password'
    assert.notEqual(es[key], key)
    assert.equal(serviceText(key), locale === 'en' ? key : es[key])
    const subject = noticeText('Welcome to DivingHQ, {0}', 'Ada $&')
    assert.equal(renderNotice(subject, 'en'), 'Welcome to DivingHQ, Ada $&')
    assert.equal(renderNotice(subject, 'es'), es['Welcome to DivingHQ, {0}'].replace('{0}', () => 'Ada $&'))
  })))
})

test('assembled notices translate each paragraph and preserve links and user content', () => {
  const { withLanguage, noticeText, joinNotice, renderNotice } = require('../lib/service-copy')
  const de = require('../translations/service/de.json')
  const link = 'https://example.invalid/{1}?v=$&'
  withLanguage(() => 'es', () => {
    const first = noticeText('Welcome to DivingHQ, {0}', 'Jane {0}')
    const second = noticeText('Referee sign-off requested')
    const body = joinNotice([first, '', second, link], '\n')
    assert.equal(renderNotice(body, 'de'), [
      de['Welcome to DivingHQ, {0}'].replace('{0}', 'Jane {0}'),
      '', de['Referee sign-off requested'], link,
    ].join('\n'))
    assert.equal(renderNotice(body, 'en'), body)
  })
})

test('server language is resolved at use time, including for errors defined at startup', () => {
  const { middleware } = require('../lib/server-i18n')
  const { serviceText } = require('../lib/service-copy')
  const { AGE_RESTRICTION } = require('../lib/direct-use-age')
  const req = { headers: { 'accept-language': 'es-ES' } }
  const key = 'Invalid username or password'
  const english = AGE_RESTRICTION.error
  middleware()(req, {}, () => {
    assert.equal(serviceText(key), require('../translations/service/es.json')[key])
    req.user = { locale: 'de' }
    assert.equal(serviceText(key), require('../translations/service/de.json')[key])
    assert.equal(AGE_RESTRICTION.error, require('../translations/service/de.json')[english])
    assert.notEqual(AGE_RESTRICTION.error, english)
  })
  assert.equal(AGE_RESTRICTION.error, english)
})
