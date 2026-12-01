import { assert, test } from 'orca/testing'
import { buildBrief, failuresOf, shellSafe, type BriefContext } from './brief'
import type { ProjectResult } from './protocol'

const context = (extra: Partial<BriefContext> = {}): BriefContext => ({
  project: 'web',
  branch: 'main',
  git: { kind: 'updated', upstream: 'origin/main', count: 2, commits: [] },
  failures: [],
  requests: [],
  extra: '',
  ...extra
})

test('el brief cuenta la rutina y pide dejar el proyecto listo, sin borrar, subir ni escribir archivos', () => {
  const brief = buildBrief(context())
  assert.ok(brief.startsWith('Monstruito just prepared web on main: I pulled 2 new commits from origin/main. Nothing failed.'))
  assert.ok(brief.includes('Upgrade the dependencies'))
  assert.ok(brief.includes('design systems, fonts and UI libraries'))
  assert.ok(brief.includes('Update the plugins'))
  assert.ok(brief.includes('Clean up only what the tools regenerate'))
  assert.ok(brief.includes('Never delete my files, commit, push, reset or stash without asking me first.'))
  assert.ok(brief.includes('Do not write reports or notes to files.'))
  assert.ok(brief.includes('tell me here in a few lines'))
  assert.ok(brief.includes('Look at open branches, TODOs and recent commits.'))
  assert.ok(!brief.includes('.monstruito'), 'no pide archivos')
  assert.ok(!/[\r\n"`$%!^\\]/.test(brief), 'una línea, sin nada que la terminal interprete')
})

test('el brief lleva los fallos, lo abierto en Requests y lo de más', () => {
  const brief = buildBrief(
    context({
      git: { kind: 'failed', step: 'fetch', message: 'fatal: could not read Username' },
      failures: ['npm install (ERESOLVE)'],
      requests: [
        { id: 'k3fp', title: 'Fix the "login" copy', status: 'need' },
        { id: 'a1b2', title: 'Pricing page', status: 'run' }
      ],
      extra: 'Use pnpm.\nAnd $HOME is fine!'
    })
  )
  assert.ok(brief.includes('git failed (fatal: could not read Username)'))
  assert.ok(brief.includes('These steps failed: npm install (ERESOLVE).'))
  assert.ok(brief.includes("[k3fp] Fix the 'login' copy (needs me); [a1b2] Pricing page (in progress)"))
  assert.ok(brief.endsWith('Also: Use pnpm. And HOME is fine'))
})

test('lo que una terminal interpretaría se quita o se cambia', () => {
  assert.equal(shellSafe('a "b" `c` $d %e% f! g^h C:\\x\r\ny'), "a 'b' 'c' d e f gh C:/x y")
})

test('un brief muy largo se recorta a 4000 caracteres', () => {
  const brief = buildBrief(context({ extra: 'y'.repeat(10_000) }))
  assert.equal(brief.length, 4000)
})

test('los fallos de la rutina salen de git y de las dependencias', () => {
  const result: ProjectResult = {
    projectId: 'p1',
    name: 'web',
    path: '/web',
    readOnly: false,
    git: { kind: 'failed', step: 'merge', message: 'fatal: Not possible to fast-forward' },
    agent: { kind: 'cancelled' },
    deps: [
      { command: 'npm install', kind: 'failed', message: 'ERESOLVE' },
      { command: 'composer install', kind: 'ok' }
    ]
  }
  assert.deepEqual(failuresOf(result), ['git (fatal: Not possible to fast-forward)', 'npm install (ERESOLVE)'])
})
