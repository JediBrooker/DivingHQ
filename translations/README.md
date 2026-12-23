# Translation maintenance

Use the existing Vue I18n keys for shared messages and plurals. For source text, use `$msg('Round')` in a template or `uiText('Round {0}', number)` in a component or composable. Read labels in a computed value or getter so changing language updates them. Keep identifiers, command examples, stored enum values, and user input unchanged. Translate a fixed value at its point of display and put the available values in `display-values.json` when they come from an external catalogue.

On the server, call `serviceText` when handling the request. Use `noticeText` for each message delivered later to individual recipients in that request and `joinNotice` to assemble paragraphs. Pass names, amounts, links, and other live data as arguments. Background work that creates notices needs its own `withLanguage` context. Only source strings go to the translation provider.

1. Run `npm run extract:copy` after changing text. It scans Vue templates, scripts, server routes, helpers, guide articles, and public documents. Fix any reported unmarked text.
2. Preview the work with `npm run translate -- --dry-run`. Run `npm run translate` to fill the outstanding translations. Add `-- --locales es,fr` to limit the run. To regenerate a specific translation, delete that entry from the target dictionary first.
3. Review the changes in context. Check that numbers, links, and placeholders survive and that the text still fits. Run `npm run check:copy` and `node --test test/localised-copy.test.js`.
4. Commit the changed sources and catalogues together. The lint step checks for unmarked text and stale source lists. The tests verify coverage and placeholders for all supported languages.

The static check covers known display contexts. It cannot decide whether arbitrary dynamic values, third-party errors, or text embedded in images should be translated. Check those manually when adding new screens.
