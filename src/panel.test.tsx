// `orca plugin test .` lo ejecuta en Node con el mismo runtime y las mismas comprobaciones de Orca.
import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import type { PanelState, ProjectRow, RunRecord, WrapRecord } from './protocol'

const HOUR = 60 * 60 * 1000

function row(path: string, options: { selected?: boolean; hoursAgo?: number; readOnly?: boolean } = {}): ProjectRow {
  const name = path.split('/').pop() ?? path
  return {
    id: name,
    name,
    path,
    selected: options.selected ?? false,
    readOnly: options.readOnly ?? false,
    lastUsedAt: options.hoursAgo === undefined ? null : Date.now() - options.hoursAgo * HOUR
  }
}

function panelState(overrides: Partial<PanelState> = {}): PanelState {
  return {
    projects: [row('D:/Proyectos/api', { selected: true, hoursAgo: 1 }), row('D:/Proyectos/web')],
    running: false,
    wrapping: false,
    progress: null,
    lastRun: null,
    ready: {},
    lastWrap: null,
    askStartup: false,
    runOnStartup: false,
    extra: '',
    preview: {},
    ...overrides
  }
}

const BRIEF = 'Monstruito just prepared api on main: I pulled 3 new commits from origin/main. Nothing failed.'

function runRecord(overrides: Partial<RunRecord> = {}): RunRecord {
  return {
    trigger: 'manual',
    startedAt: 1,
    finishedAt: 2,
    missing: [],
    results: [
      {
        projectId: 'api',
        name: 'api',
        path: 'D:/Proyectos/api',
        readOnly: false,
        git: { kind: 'updated', upstream: 'origin/main', count: 3, commits: ['a', 'b', 'c'] },
        agent: { kind: 'launched', brief: true },
        deps: [],
        brief: { sentAt: 2 },
        prompt: BRIEF
      }
    ],
    ...overrides
  }
}

/** Proyectos en carpetas: Empresa/Repositorios es lo más reciente, Astro lo siguiente. */
const NESTED = [
  row('D:/Trabajo/Empresa/Repositorios/intranet', { hoursAgo: 0 }),
  row('D:/Trabajo/Empresa/Repositorios/tienda'),
  row('D:/Trabajo/Proyectos/Astro/blog', { hoursAgo: 30 }),
  row('D:/Trabajo/Proyectos/Astro/portfolio'),
  row('D:/Trabajo/Proyectos/Flutter/forge'),
  row('D:/Trabajo/apuntes', { hoursAgo: 5 })
]

test('elige proyectos en la lista y los guarda', async () => {
  const selections: { projectIds: string[]; selected: boolean }[] = []
  let projects = panelState().projects
  const host = mockHost({
    requests: {
      'state.get': () => panelState({ projects }),
      'selection.set': (input) => {
        selections.push(input)
        projects = projects.map((project) => (input.projectIds.includes(project.id) ? { ...project, selected: input.selected } : project))
        return panelState({ projects })
      }
    }
  })
  const view = await mount(panel, { host })
  assert.ok(view.find({ text: 'Your projects · 1' }))
  assert.ok(view.find({ text: 'api' }), 'la tarjeta del proyecto elegido')
  await view.press({ text: 'Choose projects' })
  assert.ok(view.find({ text: 'SELECTED · 1' }))
  await view.toggle({ label: 'web' })
  assert.deepEqual(selections, [{ projectIds: ['web'], selected: true }])
  assert.ok(view.find({ text: 'Your projects · 2' }))
  assert.ok(view.find({ text: 'ALL PROJECTS ARE SELECTED' }))
  await view.type({ label: 'Search projects' }, 'ap')
  assert.ok(view.find({ label: 'api' }))
  assert.equal(view.find({ label: 'web' }), null)
  await view.press({ text: 'Done' })
  assert.equal(view.find({ label: 'Search projects' }), null)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('la lista es plana: los elegidos arriba, el resto de más reciente a más antiguo, con su carpeta', async () => {
  const host = mockHost({ requests: { 'state.get': () => panelState({ projects: NESTED }) } })
  const view = await mount(panel, { host })
  assert.equal(view.findAll({ type: 'Collapsible' }).length, 0, 'sin carpetas que abrir')
  assert.deepEqual(
    view.findAll({ type: 'Checkbox' }).map((element) => element.label),
    ['intranet', 'apuntes', 'blog', 'forge', 'portfolio', 'tienda']
  )
  assert.equal(view.find({ label: 'blog' })?.props.description, 'Proyectos/Astro · used yesterday')
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('empieza el día, enseña el avance y deja detenerlo', async () => {
  const asked: string[] = []
  const host = mockHost({
    requests: {
      'state.get': () => panelState(),
      'run.start': () => {
        asked.push('run')
        return panelState({ running: true })
      },
      'run.stop': () => {
        asked.push('stop')
        return panelState({ running: true })
      }
    }
  })
  const view = await mount(panel, { host })
  assert.equal(view.find({ text: 'Stop' }), null, 'sin nada en marcha no hay Stop')
  await view.press({ text: 'Start my day' })
  assert.equal(view.find({ text: 'Start my day' })?.disabled, true)
  await view.post('progress.changed', {
    progress: {
      kind: 'run',
      total: 4,
      done: 1,
      stopping: false,
      active: [{ projectId: 'api', name: 'api', step: 'deps' }]
    }
  })
  assert.equal(view.find({ label: 'Starting the day: 1 of 4 projects' })?.props.value, 25)
  assert.ok(view.find({ text: 'Installing dependencies…' }), 'el paso en marcha sale en la tarjeta')
  assert.ok(view.find({ text: 'Working' }))
  await view.press({ text: 'Stop' })
  assert.deepEqual(asked, ['run', 'stop'])
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('la tarjeta enseña lo que recibió Claude, si está listo, y el interruptor de solo lectura', async () => {
  const readOnly: { projectId: string; readOnly: boolean }[] = []
  const host = mockHost({
    requests: {
      'state.get': () => panelState({ lastRun: runRecord() }),
      'readOnly.set': (input) => {
        readOnly.push(input)
        return panelState({ lastRun: runRecord(), projects: [row('D:/Proyectos/api', { selected: true, readOnly: true })] })
      }
    }
  })
  const view = await mount(panel, { host })
  assert.ok(view.find({ text: 'Claude is getting it ready' }))
  assert.deepEqual(
    view.findAll({ type: 'ListItem' }).map((item) => [item.label, item.props.description, item.props.icon]),
    [
      ['Git', 'Pulled 3 new commits', 'check'],
      ['Claude', 'Opened Claude with the brief', 'check']
    ]
  )
  assert.ok(view.find({ type: 'Collapsible', label: 'What Claude got' }))
  await view.toggle({ type: 'Collapsible', label: 'What Claude got' })
  assert.ok(view.find({ text: BRIEF }))

  await view.post('state.changed', panelState({ lastRun: runRecord(), ready: { api: 5 } }))
  assert.ok(view.find({ text: 'Ready' }))

  await view.toggle({ label: 'Read-only: pull and open Claude, no brief' })
  assert.deepEqual(readOnly, [{ projectId: 'api', readOnly: true }])
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('antes de empezar, la tarjeta enseña el brief que recibirá Claude', async () => {
  const host = mockHost({ requests: { 'state.get': () => panelState({ preview: { api: 'Monstruito just prepared api on main: [what git did goes here when the day starts].' } }) } })
  const view = await mount(panel, { host })
  await view.toggle({ type: 'Collapsible', label: 'What Claude will get' })
  assert.ok(view.find({ text: /\[what git did goes here when the day starts\]/ }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('después de git, el brief se revisa, se cambia y se manda', async () => {
  const sent: Record<string, string>[] = []
  const { brief: _sent, ...waiting } = runRecord().results[0]
  const review = runRecord({ results: [{ ...waiting, agent: { kind: 'review' }, prompt: BRIEF }] })
  const host = mockHost({
    requests: {
      'state.get': () => panelState({ lastRun: review }),
      'brief.send': (input) => {
        sent.push(input.texts)
        return panelState({ lastRun: runRecord() })
      }
    }
  })
  const view = await mount(panel, { host, persisted: { plugin: { pickerOpen: true } } })
  assert.ok(view.find({ text: 'Review the brief' }), 'con briefs por revisar, las tarjetas se ven aunque la lista estuviera abierta')
  assert.equal(view.valueOf({ label: 'Brief for Claude' }), BRIEF)
  await view.type({ label: 'Brief for Claude' }, ' Also: use pnpm.')
  await view.press({ text: 'Send all (1)' })
  assert.deepEqual(sent, [{ api: `${BRIEF} Also: use pnpm.` }])
  assert.equal(view.find({ label: 'Brief for Claude' }), null, 'mandado, ya no se edita')
  assert.ok(view.find({ type: 'Collapsible', label: 'What Claude got' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('acabar el día enseña lo que queda sin guardar', async () => {
  const wrap: WrapRecord = {
    startedAt: 3,
    finishedAt: 4,
    projects: [{ projectId: 'api', name: 'api', uncommitted: 2, untracked: 0, unpushed: 1, closed: 1, left: 0 }]
  }
  const host = mockHost({
    requests: {
      'state.get': () => panelState({ lastRun: runRecord() }),
      'wrap.start': () => panelState({ lastRun: runRecord(), wrapping: true })
    }
  })
  const view = await mount(panel, { host })
  await view.press({ text: 'End my day' })
  await view.post('state.changed', panelState({ lastRun: runRecord(), lastWrap: wrap }))
  assert.ok(view.find({ text: 'Day ended' }))
  assert.ok(view.find({ text: 'Left: 2 uncommitted files, 1 unpushed commit.' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('los ajustes: arrancar al abrir Orca y las instrucciones de más', async () => {
  const saved: { runOnStartup?: boolean; extra?: string }[] = []
  const host = mockHost({
    requests: {
      'state.get': () => panelState(),
      'settings.set': (input) => {
        saved.push(input)
        return panelState({ runOnStartup: input.runOnStartup ?? false, extra: input.extra ?? '' })
      }
    }
  })
  const view = await mount(panel, { host })
  await view.press({ label: 'Settings' })
  await view.toggle({ label: 'Start my day when Orca opens' })
  await view.type({ label: 'Extra instructions for every brief' }, 'Use pnpm.')
  await view.press({ text: 'Save' })
  assert.deepEqual(saved, [{ runOnStartup: true }, { extra: 'Use pnpm.' }])
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('la primera vez pregunta si arrancar al abrir Orca, y sin proyectos no deja empezar', async () => {
  const answers: boolean[] = []
  const host = mockHost({
    requests: {
      'state.get': () => panelState({ askStartup: true, projects: [row('D:/Proyectos/web')] }),
      'startup.answer': (input) => {
        answers.push(input.runOnStartup)
        return panelState({ askStartup: false, projects: [row('D:/Proyectos/web')] })
      }
    }
  })
  const view = await mount(panel, { host })
  assert.equal(view.find({ text: 'Start my day' })?.disabled, true)
  await view.press({ text: 'Only by hand' })
  assert.deepEqual(answers, [false])
  assert.equal(view.find({ text: 'Only by hand' }), null)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})
