import { assert, test } from 'orca/testing'
import { dayStatus, describeGit, describeSteps, statusForRun, statusForWrap, timeOf } from './describe'
import type { ProjectResult, RunRecord } from './protocol'

test('git se cuenta en una frase, con el rebase si lo hubo', () => {
  assert.equal(
    describeGit({ kind: 'updated', upstream: 'origin/main', count: 3, commits: [], rebased: 2 }),
    'pulled 3 new commits, rebasing 2 local commits'
  )
  assert.equal(describeGit({ kind: 'failed', step: 'rebase', message: 'x' }), 'rebase failed: x')
})

test('la hora sale en inglés y sin caducar', () => {
  const now = new Date(2026, 10, 27, 18, 30).getTime()
  assert.equal(timeOf(new Date(2026, 10, 27, 9, 5).getTime(), now), 'today at 09:05')
  assert.equal(timeOf(new Date(2026, 10, 26, 18, 4).getTime(), now), 'yesterday at 18:04')
  assert.equal(timeOf(new Date(2026, 10, 20, 7, 0).getTime(), now), '20 Nov at 07:00')
})

const base: ProjectResult = {
  projectId: 'api',
  name: 'api',
  path: 'D:/api',
  readOnly: false,
  git: { kind: 'up-to-date', upstream: 'origin/main' },
  agent: { kind: 'launched', brief: true },
  deps: [],
  brief: { sentAt: 1 }
}

test('cada proyecto dice en una etiqueta cómo está hoy', () => {
  assert.equal(dayStatus({}).label, 'Not started')
  assert.equal(dayStatus({ result: base }).label, 'Claude is getting it ready')
  assert.equal(dayStatus({ result: base, ready: 5 }).label, 'Ready')
  assert.equal(dayStatus({ result: { ...base, readOnly: true, brief: undefined, agent: { kind: 'launched', brief: false } } }).label, 'Open, read-only')
  const broken = dayStatus({ result: { ...base, deps: [{ command: 'npm install', kind: 'failed', message: 'ERESOLVE' }] } })
  assert.equal(broken.label, 'Needs you')
  assert.equal(broken.summary, 'Already up to date; npm install failed: ERESOLVE; opened Claude with the brief.')
  const wrap = { projectId: 'api', name: 'api', uncommitted: 0, untracked: 0, unpushed: 0, closed: 1, left: 0 }
  assert.deepEqual(dayStatus({ result: base, wrap }), { label: 'Day ended', tone: 'neutral', summary: 'All saved.' })
  assert.equal(dayStatus({ result: base, wrap: { ...wrap, left: 1 } }).label, 'Claude still working')
})

test('la barra de estado cuenta los proyectos listos, y el cierre lo que queda por guardar', () => {
  const run: RunRecord = { trigger: 'manual', startedAt: 0, finishedAt: 1, missing: [], results: [base, { ...base, projectId: 'web', name: 'web' }] }
  assert.equal(statusForRun(run, { api: 5 }).text, 'Monstruito: 1 of 2 ready')
  assert.equal(statusForRun(run, { api: 5, web: 6 }).text, 'Monstruito: ready')
  assert.equal(describeSteps(base), 'Already up to date; opened Claude with the brief.')
  const wrap = { startedAt: 0, finishedAt: 1, projects: [{ projectId: 'api', name: 'api', uncommitted: 2, untracked: 0, unpushed: 0, closed: 0, left: 0 }] }
  assert.equal(statusForWrap(wrap).text, 'Monstruito: 1 project to save')
  assert.equal(statusForWrap(wrap).tooltip, 'api: 2 uncommitted files')
})
