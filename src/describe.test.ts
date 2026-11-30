import { assert, test } from 'orca/testing'
import { dayStatus, describeAhead, describeDay, describeGit, describeGitNow, timeOf } from './describe'
import { DEFAULT_SETTINGS } from './settings'
import type { ProjectResult } from './protocol'

test('los commits sin subir salen en su propia etiqueta, solo si hay alguno', () => {
  assert.deepEqual(describeAhead({ kind: 'up-to-date', upstream: 'origin/main', ahead: 1 }), {
    text: '1 unpushed commit',
    tone: 'warning',
    detail: 'They are only in your local branch: git push to share them.'
  })
  assert.equal(describeAhead({ kind: 'failed', step: 'merge', message: 'x', ahead: 3 })?.text, '3 unpushed commits')
  assert.equal(describeAhead({ kind: 'up-to-date', upstream: 'origin/main' }), null)
  assert.equal(describeAhead({ kind: 'dirty' }), null)
})

test('un avance con rebase lo dice, y un rebase que falla también', () => {
  const rebased = describeGit({ kind: 'updated', upstream: 'origin/main', count: 3, commits: [], rebased: 2 })
  assert.equal(rebased.text, '3 new commits')
  assert.equal(rebased.detail, 'Rebased 2 local commits on top of origin/main.')
  const failed = describeGit({ kind: 'failed', step: 'rebase', message: 'error: could not apply r9' })
  assert.equal(failed.text, 'Rebase failed')
  assert.equal(failed.tone, 'danger')
})

test('la etiqueta de la última ejecución sigue a la rama: aplicados a mano o con más commits', () => {
  const fetched = { kind: 'fetched' as const, upstream: 'origin/main', count: 7, commits: [] }
  assert.equal(describeGitNow(fetched, undefined).text, '7 commits not applied')
  assert.equal(describeGitNow(fetched, 7).text, '7 commits not applied')
  assert.equal(describeGitNow(fetched, 9).text, '9 commits not applied')
  assert.deepEqual(describeGitNow(fetched, 0), {
    text: 'Up to date now',
    tone: 'success',
    detail: 'The 7 commits this run left unapplied are in your branch now.'
  })
  assert.equal(describeGitNow({ kind: 'up-to-date', upstream: 'origin/main' }, 0).text, 'Up to date')
})

test('la hora sale en inglés y sin caducar, sea cual sea el idioma de Orca', () => {
  const now = new Date(2026, 10, 27, 18, 30).getTime()
  assert.equal(timeOf(new Date(2026, 10, 27, 9, 5).getTime(), now), 'today at 09:05')
  assert.equal(timeOf(new Date(2026, 10, 26, 18, 4).getTime(), now), 'yesterday at 18:04')
  assert.equal(timeOf(new Date(2026, 10, 20, 7, 0).getTime(), now), '20 Nov at 07:00')
})

const base: ProjectResult = {
  projectId: 'api',
  name: 'api',
  path: 'D:/api',
  git: { kind: 'up-to-date', upstream: 'origin/main' },
  agent: { kind: 'launched', agent: 'claude', withPrompt: true, brief: true },
  deps: [],
  commands: [],
  worktrees: []
}

test('cada proyecto dice en una etiqueta cómo está hoy', () => {
  assert.deepEqual(dayStatus({ agent: 'claude' }), { label: 'Not started', tone: 'neutral' })
  assert.equal(dayStatus({ agent: 'claude', result: base }).label, 'Up to date')
  const failed = { ...base, deps: [{ command: 'npm install', kind: 'failed' as const, message: 'x' }] }
  assert.deepEqual(dayStatus({ agent: 'claude', result: failed }), { label: 'Needs you', tone: 'danger', summary: 'npm install failed' })

  const briefed = { ...failed, brief: { sentAt: 1 } }
  const working = dayStatus({ agent: 'claude', result: briefed })
  assert.equal(working.label, 'Claude is getting it ready')
  assert.equal(working.summary, 'Claude is also fixing: npm install failed.')
  assert.deepEqual(dayStatus({ agent: 'claude', result: briefed, ready: { at: 1, next: 'pricing', text: '' } }), {
    label: 'Ready',
    tone: 'success',
    next: 'pricing'
  })

  const wrap = { projectId: 'api', name: 'api', note: 'saved' as const, next: 'tests', uncommitted: 1, untracked: 0, unpushed: 2, closed: 1, left: 0 }
  assert.deepEqual(dayStatus({ agent: 'claude', result: briefed, wrap }), {
    label: 'Day closed',
    tone: 'neutral',
    next: 'tests',
    summary: 'Left: 1 uncommitted file, 2 unpushed commits.'
  })
})

test('el texto bajo los botones dice qué hará Start my day', () => {
  assert.equal(
    describeDay(DEFAULT_SETTINGS, 3),
    'Start my day pulls the changes, installs what changed and asks Claude to get each one ready in 3 projects.'
  )
  assert.equal(describeDay({ ...DEFAULT_SETTINGS, gitMode: 'none', mode: 'wait', installDeps: false, installMissing: false }, 1), 'Start my day opens Claude in 1 project.')
  assert.match(describeDay(DEFAULT_SETTINGS, 0), /^Choose the projects you work on\./)
})
