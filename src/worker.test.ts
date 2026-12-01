// Ejecuta el `activate(orca)` del worker sobre un Orca de mentira, con git, shell y CLI de mentira.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { JsonValue } from 'orca/worker'
import type { TerminalCli } from './cli'
import type { ShellRunner } from './deps'
import type { GitResult, GitRunner } from './git'
import type { RunRecord, WrapRecord } from './protocol'
import { createActivate, type WorkerDeps } from './worker'

const PATH = 'D:\\Proyectos\\web'
const PROJECT = { id: 'p1', name: 'web', kind: 'git', hostId: 'local', path: PATH }
const WORKSPACE = {
  id: 'p1::D:/Proyectos/web',
  kind: 'worktree',
  name: 'main',
  projectId: 'p1',
  path: 'D:/Proyectos/web',
  branch: 'refs/heads/main',
  hostId: 'local',
  status: { state: 'inactive', unread: false, terminalCount: 1, lastActivityAt: 3000 }
}
type Agent = { terminalId: string | null; title: string; agent: string; state: string; stateStartedAt: number }
const CLAUDE_IDLE: Agent = { terminalId: 't9', title: 'x', agent: 'claude', state: 'done', stateStartedAt: 1 }

/** Un repositorio de mentira: `commits` son los que hay en la remota y no en local. */
function fakeRepo(options: { commits?: string[]; changedFiles?: string[]; dirty?: boolean; ahead?: number } = {}) {
  const calls: string[][] = []
  let head = 'aaa'
  const commits = options.commits ?? []
  const ok = (stdout = ''): GitResult => ({ ok: true, stdout, stderr: '' })
  const pendingIn = (range: string) =>
    range === 'HEAD..@{u}' ? (head === 'aaa' ? commits : []) : range === 'aaa..bbb' ? commits : []
  const git: GitRunner = async (_cwd, args) => {
    calls.push(args)
    switch (args[0]) {
      case 'rev-parse':
        return args.includes('@{u}') ? ok('origin/main\n') : ok(`${head}\n`)
      case 'status':
        return ok(options.dirty ? ' M src/app.ts\n?? new.ts\n' : '')
      case 'fetch':
        return ok()
      case 'merge':
        if (commits.length) head = 'bbb'
        return ok()
      case 'rev-list':
        if (args[2] === '@{u}..HEAD') return ok(String(options.ahead ?? 0))
        return ok(String(pendingIn(args[2]).length))
      case 'log':
        return ok(pendingIn(args[args.length - 1]).join('\n'))
      case 'diff':
        return ok((options.changedFiles ?? []).join('\n'))
      default:
        return { ok: false, stdout: '', stderr: `unexpected: ${args.join(' ')}` }
    }
  }
  return { git, calls }
}

/** La CLI de Orca, de mentira: apunta lo que se abre, se escribe y se cierra. */
function fakeTerminals() {
  const opened: { path: string; title: string; command: string }[] = []
  const sent: { terminalId: string; text: string }[] = []
  const closed: string[] = []
  const terminals: TerminalCli = {
    open: async (path, title, command) => {
      opened.push({ path, title, command })
      return `term_${opened.length}`
    },
    send: async (terminalId, text) => {
      sent.push({ terminalId, text })
      return true
    },
    close: async (terminalId) => {
      closed.push(terminalId)
    }
  }
  return { terminals, opened, sent, closed }
}

/** Un temporizador que solo avanza cuando la prueba lo pide. */
function manualTimer() {
  const active = new Set<() => void>()
  return {
    every: (_ms: number, fn: () => void) => {
      active.add(fn)
      return () => active.delete(fn)
    },
    active,
    tick: async () => {
      for (const fn of [...active]) fn()
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
  }
}

function setupWorker(
  git: GitRunner,
  options: {
    storage?: Record<string, JsonValue>
    settings?: Record<string, JsonValue>
    agents?: () => Agent[]
    files?: Record<string, string>
    now?: () => number
  } = {}
) {
  let startup: Promise<void> = Promise.resolve()
  const shellCalls: string[] = []
  const shell: ShellRunner = async (_cwd, command) => {
    shellCalls.push(command)
    return { ok: true, output: '' }
  }
  const cli = fakeTerminals()
  const timer = manualTimer()
  const files = options.files ?? {}
  const host = mockHost({
    storage: options.storage ?? { chosen: ['p1'] },
    settings: { runOnStartup: true, ...options.settings },
    results: {
      'project.list': { projects: [PROJECT], truncated: false },
      'workspace.list': { workspaces: [WORKSPACE], truncated: false },
      'agents.list': () => ({ agents: options.agents?.() ?? [] }),
      'notifications.show': { delivered: true },
      'statusBar.update': { ok: true }
    }
  })
  const deps: WorkerDeps = {
    git,
    shell,
    readText: async (path) => files[path] ?? null,
    exists: (path) => path.endsWith('node_modules') || path.endsWith('package.json'),
    terminals: cli.terminals,
    parentPid: 4242,
    bootTime: 1000,
    now: options.now ?? (() => 5000),
    sleep: async () => undefined,
    projectWait: { attempts: 1, intervalMs: 0 },
    onStartup: (task) => {
      startup = task
    },
    requestsFile: 'requests.json',
    every: timer.every
  }
  return {
    host,
    cli,
    timer,
    shellCalls,
    mount: async () => {
      const worker = await mountWorker({ default: createActivate(deps) }, { host })
      await startup
      return worker
    }
  }
}

const stored = <T>(host: { data(): { storage: Record<string, unknown> } }, key: string) => host.data().storage[key] as T

type Requester = { request: (name: 'brief.send', input: { texts: Record<string, string> }) => Promise<unknown> }

/** Manda los briefs que esperan revisión, tal cual o con el texto que se pase. */
async function sendAll(worker: Requester, host: { data(): { storage: Record<string, unknown> } }, change?: string) {
  const run = host.data().storage.run as RunRecord
  const waiting = run.results.filter((result) => result.agent.kind === 'review')
  const texts = Object.fromEntries(waiting.map((result) => [result.projectId, change ?? result.prompt ?? '']))
  await worker.request('brief.send', { texts })
}

test('al abrir Orca trae git, instala lo que cambió y abre Claude con el brief en la orden', async () => {
  const repo = fakeRepo({ commits: ['bbb Fix the login'], changedFiles: ['package-lock.json'] })
  const { host, cli, shellCalls, mount } = setupWorker(repo.git, {
    files: {
      'requests.json': JSON.stringify({
        threads: [{ id: 't1', project: 'web' }],
        items: [{ id: 'k3fp', thread: 't1', title: 'Fix the "login" copy', status: 'need' }]
      })
    }
  })
  const worker = await mount()
  assert.ok(repo.calls.some((args) => args[0] === 'merge'))
  assert.deepEqual(shellCalls, ['npm install'])
  assert.deepEqual(cli.opened, [], 'el brief espera a que lo revises')
  assert.deepEqual(stored<RunRecord>(host, 'run').results[0].agent, { kind: 'review' })
  const titles = host.callsOf('notifications.show').map((call) => (call as { title: string }).title)
  assert.deepEqual(titles, ['Monstruito: review the briefs'])
  await sendAll(worker, host)
  assert.equal(cli.opened.length, 1)
  const { command, title, path } = cli.opened[0]
  assert.equal(title, 'Claude')
  assert.equal(path, WORKSPACE.path)
  assert.ok(command.startsWith('claude "Monstruito just prepared web on main: I pulled 1 new commit from origin/main.'))
  assert.ok(command.includes("[k3fp] Fix the 'login' copy (needs me)"), 'las comillas de Requests no rompen la orden')
  assert.equal(command.split('"').length, 3, 'solo las comillas que envuelven el brief')

  const run = stored<RunRecord>(host, 'run')
  assert.deepEqual(run.results[0].agent, { kind: 'launched', brief: true })
  assert.equal(`claude "${run.results[0].prompt}"`, command, 'el panel enseña exactamente lo que se mandó')
  assert.deepEqual(stored(host, 'openedTerminals'), [{ terminalId: 'term_1', project: 'web' }])
  await worker.deactivate()
})

test('un proyecto de solo lectura trae git y abre Claude sin brief ni instalaciones', async () => {
  const { host, cli, shellCalls, mount } = setupWorker(fakeRepo({ changedFiles: ['package-lock.json'], commits: ['b'] }).git, {
    storage: { chosen: ['p1'], readOnly: ['p1'] }
  })
  const worker = await mount()
  assert.deepEqual(shellCalls, [])
  assert.deepEqual(cli.opened, [{ path: WORKSPACE.path, title: 'Claude', command: 'claude' }])
  const result = stored<RunRecord>(host, 'run').results[0]
  assert.equal(result.readOnly, true)
  assert.equal(result.prompt, undefined)
  await worker.deactivate()
})

test('a un Claude ya abierto y parado se le escribe el brief; al que trabaja no se le toca', async () => {
  const idle = setupWorker(fakeRepo().git, { agents: () => [CLAUDE_IDLE] })
  const first = await idle.mount()
  await sendAll(first, idle.host, 'My own "brief" for $HOME')
  assert.equal(idle.cli.sent.length, 1)
  assert.equal(idle.cli.sent[0].terminalId, 't9')
  assert.equal(idle.cli.sent[0].text, "My own 'brief' for HOME", 'el texto cambiado, limpio para la terminal')
  assert.deepEqual(idle.cli.opened, [])
  assert.deepEqual(stored<RunRecord>(idle.host, 'run').results[0].agent, { kind: 'briefed' })
  await first.deactivate()

  const busy = setupWorker(fakeRepo().git, { agents: () => [{ ...CLAUDE_IDLE, state: 'working' }] })
  const second = await busy.mount()
  await sendAll(second, busy.host)
  assert.deepEqual(busy.cli.sent, [])
  assert.deepEqual(busy.cli.opened, [])
  const result = stored<RunRecord>(busy.host, 'run').results[0]
  assert.deepEqual(result.agent, { kind: 'already-open' })
  assert.equal(result.brief, undefined, 'no se mandó')
  await second.deactivate()
})

test('está listo cuando Claude vuelve a esperar después de trabajar, y avisa una vez', async () => {
  let agents: Agent[] = []
  const { host, timer, mount } = setupWorker(fakeRepo().git, { agents: () => agents })
  const worker = await mount()
  assert.equal(timer.active.size, 0, 'nada que esperar hasta mandar el brief')
  await sendAll(worker, host)
  assert.equal(timer.active.size, 1, 'espera a que Claude acabe')
  agents = [{ ...CLAUDE_IDLE, terminalId: 'term_1', state: 'working', stateStartedAt: 5100 }]
  await timer.tick()
  assert.equal(host.callsOf('notifications.show').length, 1, 'solo el aviso de revisar')
  agents = [{ ...CLAUDE_IDLE, terminalId: 'term_1', state: 'waiting', stateStartedAt: 9000 }]
  await timer.tick()
  assert.equal(timer.active.size, 0)
  assert.deepEqual(host.callsOf('notifications.show').slice(-1), [{ title: 'Monstruito: ready', body: 'web: ready' }])
  await worker.deactivate()
})

test('acabar el día cuenta lo que queda sin guardar y cierra los Claude parados', async () => {
  const { host, cli, mount } = setupWorker(fakeRepo({ dirty: true, ahead: 2 }).git, {
    settings: { runOnStartup: false },
    storage: { chosen: ['p1'], openedTerminals: [{ terminalId: 't9', project: 'web' }] },
    agents: () => [CLAUDE_IDLE, { ...CLAUDE_IDLE, terminalId: 't8', state: 'working' }]
  })
  const worker = await mount()
  await worker.request('wrap.start')
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.deepEqual(cli.closed, ['t9'])
  assert.deepEqual(cli.sent, [], 'no pide notas')
  const wrap = stored<WrapRecord>(host, 'lastWrap')
  assert.deepEqual(wrap.projects, [
    { projectId: 'p1', name: 'web', uncommitted: 1, untracked: 1, unpushed: 2, closed: 1, left: 1 }
  ])
  assert.deepEqual(stored(host, 'openedTerminals'), [])
  await worker.deactivate()
})

test('migra la selección del perfil activo y los proyectos que no recibían el brief', async () => {
  const { host, mount } = setupWorker(fakeRepo().git, {
    settings: { runOnStartup: false },
    storage: {
      activeProfile: 'casa',
      profiles: [
        { id: 'trabajo', selection: ['x'] },
        { id: 'casa', selection: ['p1'] }
      ],
      overrides: { p1: { mode: 'wait' }, p2: { mode: 'brief' } }
    }
  })
  const worker = await mount()
  const state = (await worker.request('state.get')) as { projects: { id: string; selected: boolean; readOnly: boolean }[] }
  assert.deepEqual(state.projects, [{ ...state.projects[0], id: 'p1', selected: true, readOnly: true }])
  assert.deepEqual(stored(host, 'chosen'), ['p1'])
  assert.deepEqual(stored(host, 'readOnly'), ['p1'])
  assert.equal(stored(host, 'profiles'), undefined, 'lo antiguo se borra')
  assert.equal(stored(host, 'overrides'), undefined)
  await worker.deactivate()
})

test('no repite el arranque si el worker se reinicia con Orca abierto, ni arranca con el ajuste apagado', async () => {
  const again = setupWorker(fakeRepo().git, { storage: { chosen: ['p1'], session: { parentPid: 4242, at: 2000 } } })
  const first = await again.mount()
  assert.deepEqual(again.cli.opened, [])
  await first.deactivate()

  const off = setupWorker(fakeRepo().git, { settings: { runOnStartup: false } })
  const second = await off.mount()
  assert.deepEqual(off.cli.opened, [])
  await second.deactivate()
})
