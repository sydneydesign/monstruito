// El worker del plugin. Como el manifiesto declara un elemento en la barra de estado, Orca lo
// arranca en cuanto el plugin está activo, es decir, al abrir Orca, y lo mantiene vivo. Su
// `activate` es por tanto el momento "al abrir Orca".
//
// Un worker también se reinicia sin que Orca se cierre (al instalar una versión nueva, si se cae).
// Para no repetir el arranque en esos casos guarda qué proceso de Orca lo lanzó: si es el mismo
// de la última vez y el equipo no se ha reiniciado desde entonces, no repite.
import { existsSync } from 'node:fs'
import os from 'node:os'
import type { JsonValue, OrcaWorkerApi } from 'orca/worker'
import { createOrcaCli, createTerminalCli, type TerminalCli } from './cli'
import { readText as readTextFromDisk, runShell, type Exists, type ReadText, type ShellRunner } from './deps'
import { describeRun, describeWrapRun, notificationForRun, notificationForWrap, statusForRun, statusForWrap } from './describe'
import { aheadCount, runGit, workingChanges, type GitRunner } from './git'
import type { PanelState, Progress, RunRecord, WrapRecord, WrapResult } from './protocol'
import { requestsFile } from './requests'
import {
  errorMessage,
  IDLE,
  lastUsedByProject,
  listLocalProjects,
  mainWorkspace,
  mapLimit,
  openClaudes,
  previewBrief,
  runProjects,
  sendBrief,
  type OpenedTerminal,
  type Project
} from './run'

const SELECTION = 'chosen'
const READ_ONLY = 'readOnly'
const LAST_RUN = 'run'
const LAST_WRAP = 'lastWrap'
const OPENED = 'openedTerminals'
const SESSION = 'session'
/** Ya se contestó (o no hacía falta) «¿arrancar al abrir Orca?». */
const STARTUP_ASKED = 'startupAsked'
/** De versiones anteriores: perfiles y ajustes por proyecto. Solo se leen para migrar. */
const LEGACY_PROFILES = 'profiles'
const LEGACY_ACTIVE_PROFILE = 'activeProfile'
const LEGACY_OVERRIDES = 'overrides'
const LEGACY_KEYS = [
  LEGACY_PROFILES,
  LEGACY_ACTIVE_PROFILE,
  LEGACY_OVERRIDES,
  'selection',
  'commands',
  'history',
  'lastRun',
  'pending',
  'importBackup',
  'status'
]
/** Segundos que Orca tiene para cargar antes del arranque al abrirse. */
const STARTUP_DELAY_MS = 4000
/** Cuánto se espera a que los agentes acaben el brief, y cada cuánto se mira. */
const READY_WAIT_MS = 90 * 60_000
const READY_POLL_MS = 20_000
/**
 * Un Claude que pasa a esperar al menos este tiempo después de recibir el brief ha terminado con
 * él, aunque no se le viera trabajando: el brief lleva minutos, no segundos.
 */
const READY_AFTER_MS = 60_000
/** Cuántos proyectos se cierran a la vez. */
const CONCURRENCY = 4

export type WorkerDeps = {
  git: GitRunner
  shell: ShellRunner
  readText: ReadText
  exists: Exists
  /** Pestañas visibles, escribir y cerrar, por la CLI de Orca. */
  terminals: TerminalCli
  /** El proceso de Orca que lanzó este worker: no cambia mientras Orca siga abierto. */
  parentPid: number
  /** Cuándo arrancó el equipo, en milisegundos desde 1970. */
  bootTime: number
  now: () => number
  sleep: (ms: number) => Promise<void>
  /** Al abrir Orca, reintentos mientras aún no lista los proyectos marcados. */
  projectWait: { attempts: number; intervalMs: number }
  /** Las pruebas esperan aquí a que termine lo que se hace al abrir Orca. */
  onStartup?: (task: Promise<void>) => void
  /** La lista del plugin Requests, para el brief. */
  requestsFile: string
  /** Repite `fn` cada `ms` hasta que se llame a lo que devuelve. */
  every: (ms: number, fn: () => void) => () => void
}

type StatusUpdate = {
  text: string
  icon: 'refresh' | 'check' | 'warning' | 'error'
  tone: 'accent' | 'success' | 'warning' | 'danger'
  tooltip: string
}

function asStrings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

function asObject<T>(value: JsonValue | null): T | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as unknown as T) : null
}

const asJson = (value: unknown) => value as JsonValue

/** Un arranque guardado por esta versión: los de antes tienen otra forma y se ignoran. */
function isRunRecord(value: unknown): value is RunRecord {
  const results = (value as { results?: unknown } | null)?.results
  return Array.isArray(results) && results.every((result) => typeof result?.readOnly === 'boolean')
}

export function createActivate(deps: WorkerDeps) {
  return function activate(orca: OrcaWorkerApi): void {
    let running = false
    let wrapping = false
    let stopReadyWatch: (() => void) | null = null
    let progress: Progress | null = null
    let controller: AbortController | null = null
    const log = (message: string) => orca.log(message)

    // ——— Lectura y escritura ———

    async function readSettings(): Promise<{ runOnStartup: boolean; extra: string }> {
      const raw = await orca.settings.get()
      return {
        runOnStartup: raw.runOnStartup === true,
        extra: typeof raw.prompt === 'string' ? raw.prompt : ''
      }
    }

    /** Los proyectos elegidos. La primera vez, los del perfil que estaba activo en versiones anteriores. */
    async function readSelection(): Promise<string[]> {
      const stored = await orca.storage.get(SELECTION)
      if (stored !== null) return asStrings(stored)
      const [profiles, active] = await Promise.all([
        orca.storage.get(LEGACY_PROFILES),
        orca.storage.get(LEGACY_ACTIVE_PROFILE)
      ])
      const list = Array.isArray(profiles) ? (profiles as { id?: unknown; selection?: unknown }[]) : []
      const profile = list.find((item) => item?.id === active) ?? list[0]
      const selection = asStrings(profile?.selection)
      await orca.storage.set(SELECTION, selection)
      return selection
    }

    /** Los de solo lectura. La primera vez, los que en versiones anteriores no recibían el brief. */
    async function readReadOnly(): Promise<string[]> {
      const stored = await orca.storage.get(READ_ONLY)
      if (stored !== null) return asStrings(stored)
      const overrides = asObject<Record<string, { mode?: unknown }>>(await orca.storage.get(LEGACY_OVERRIDES)) ?? {}
      const readOnly = Object.entries(overrides)
        .filter(([, override]) => typeof override?.mode === 'string' && override.mode !== 'brief')
        .map(([id]) => id)
      await orca.storage.set(READ_ONLY, readOnly)
      return readOnly
    }

    async function readOpened(): Promise<OpenedTerminal[]> {
      const value = await orca.storage.get(OPENED)
      if (!Array.isArray(value)) return []
      // Las versiones anteriores también apuntaban pestañas de comandos: solo valen los agentes.
      return (value as unknown as (OpenedTerminal & { kind?: string })[])
        .filter((item) => typeof item?.terminalId === 'string' && item.kind !== 'command')
        .map((item) => ({ terminalId: item.terminalId, project: item.project }))
    }

    async function readLastRun(): Promise<RunRecord | null> {
      const value = await orca.storage.get(LAST_RUN)
      return isRunRecord(value) ? value : null
    }

    async function readWrap(): Promise<WrapRecord | null> {
      return asObject<WrapRecord>(await orca.storage.get(LAST_WRAP))
    }

    /** Los proyectos en los que se ha visto a Claude trabajar después del brief. */
    const seenWorking = new Set<string>()

    /**
     * Cuándo terminó Claude el brief en cada proyecto: Orca lo da por esperando después de haberlo
     * visto trabajar, o lleva esperando desde bastante después de mandárselo.
     */
    async function readyNow(record: RunRecord | null): Promise<Record<string, number>> {
      const briefed = (record?.results ?? []).filter((result) => result.brief)
      if (briefed.length === 0) return {}
      const [projects, { workspaces }] = await Promise.all([listLocalProjects(orca.host), orca.host.call('workspace.list')])
      const entries = await Promise.all(
        briefed.map(async (result) => {
          const project = projects.find((item) => item.id === result.projectId)
          const main = project && mainWorkspace(workspaces, project)
          if (!project || !main) return null
          const agents = await openClaudes({ host: orca.host, ownAgentTerminals }, main.id, project).catch(() => [])
          const sentAt = result.brief!.sentAt
          if (agents.some((agent) => !IDLE.has(agent.state))) {
            seenWorking.add(result.projectId)
            return null
          }
          const idle = agents.find((agent) => agent.stateStartedAt >= sentAt)
          if (!idle) return null
          const done = seenWorking.has(result.projectId) || idle.stateStartedAt - sentAt >= READY_AFTER_MS
          return done ? ([result.projectId, idle.stateStartedAt] as const) : null
        })
      )
      return Object.fromEntries(entries.filter((entry): entry is readonly [string, number] => entry !== null))
    }

    async function readLastUsed(): Promise<Map<string, number>> {
      try {
        return await lastUsedByProject(orca.host)
      } catch (error) {
        // Sin fechas el panel sigue funcionando, solo pierde el orden por uso.
        log(`Could not read workspace activity: ${errorMessage(error)}`)
        return new Map()
      }
    }

    /** El brief que recibiría ahora cada proyecto, para verlo antes de empezar el día. */
    async function previews(projects: Project[], extra: string): Promise<Record<string, string>> {
      if (projects.length === 0) return {}
      const { workspaces } = await orca.host.call('workspace.list').catch(() => ({ workspaces: [] as { id: string; projectId?: string | null; path: string; branch: string | null }[] }))
      const entries = await Promise.all(
        projects.map(async (project) => {
          const branch = mainWorkspace(workspaces, project)?.branch ?? null
          return [project.id, await previewBrief({ readText: deps.readText, requestsFile: deps.requestsFile }, project, branch, extra)] as const
        })
      )
      return Object.fromEntries(entries)
    }

    async function state(): Promise<PanelState> {
      const [settings, selection, readOnly, projects, lastUsed, lastRun, lastWrap, asked] = await Promise.all([
        readSettings(),
        readSelection(),
        readReadOnly(),
        listLocalProjects(orca.host),
        readLastUsed(),
        readLastRun(),
        readWrap(),
        orca.storage.get(STARTUP_ASKED)
      ])
      const chosen = new Set(selection)
      const quiet = new Set(readOnly)
      const preview = await previews(projects.filter((project) => chosen.has(project.id) && !quiet.has(project.id)), settings.extra)
      return {
        preview,
        running,
        wrapping,
        progress,
        lastRun,
        ready: await readyNow(lastRun),
        lastWrap,
        askStartup: asked !== true,
        runOnStartup: settings.runOnStartup,
        extra: settings.extra,
        projects: projects.map((project) => ({
          id: project.id,
          name: project.name,
          path: project.path,
          selected: chosen.has(project.id),
          readOnly: quiet.has(project.id),
          lastUsedAt: lastUsed.get(project.id) ?? null
        }))
      }
    }

    // ——— Avisos al panel y a la barra de estado ———

    async function broadcast(): Promise<PanelState | null> {
      try {
        const next = await state()
        orca.panels.post('state.changed', next)
        return next
      } catch (error) {
        log(`Could not notify the panel: ${errorMessage(error)}`)
        return null
      }
    }

    function postProgress(): void {
      // Una copia: `progress` sigue cambiando después de enviarlo.
      orca.panels.post('progress.changed', {
        progress: progress ? { ...progress, active: progress.active.map((item) => ({ ...item })) } : null
      })
    }

    async function setStatus(update: StatusUpdate): Promise<void> {
      try {
        await orca.host.call('statusBar.update', { id: 'status', ...update })
      } catch (error) {
        log(`Could not update the status bar: ${errorMessage(error)}`)
      }
    }

    async function notify(title: string, body: string): Promise<void> {
      try {
        await orca.host.call('notifications.show', { title, body })
      } catch (error) {
        log(`Could not show the notification: ${errorMessage(error)}`)
      }
    }

    // ——— Avance y Detener ———

    function beginProgress(kind: Progress['kind']): AbortSignal {
      controller = new AbortController()
      progress = { kind, total: 0, done: 0, active: [], stopping: false }
      postProgress()
      return controller.signal
    }

    function endProgress(): void {
      controller = null
      progress = null
      postProgress()
    }

    const progressHooks = {
      started: (projects: Project[]) => {
        if (!progress) return
        progress.total = projects.length
        postProgress()
      },
      report: (project: Project, step: Progress['active'][number]['step'] | 'done') => {
        if (!progress) return
        progress.active = progress.active.filter((item) => item.projectId !== project.id)
        if (step === 'done') progress.done++
        else progress.active.push({ projectId: project.id, name: project.name, step })
        postProgress()
      }
    }

    function stop(): boolean {
      if (!controller) return false
      controller.abort()
      if (progress) progress.stopping = true
      postProgress()
      log('Stopped on request.')
      return true
    }

    // ——— Empezar el día ———

    /** Orca carga los proyectos poco a poco al arrancar: espera a que estén los marcados. */
    async function waitForProjects(selection: string[]): Promise<void> {
      for (let attempt = 1; attempt <= deps.projectWait.attempts; attempt++) {
        const ids = new Set((await listLocalProjects(orca.host)).map((project) => project.id))
        if (selection.every((id) => ids.has(id))) return
        if (attempt < deps.projectWait.attempts) await deps.sleep(deps.projectWait.intervalMs)
      }
    }

    /** Apunta un Claude que abrió Monstruito, para cerrarlo al acabar el día. Como mucho 100. */
    let openedWrites: Promise<unknown> = Promise.resolve()
    function rememberTerminal(terminal: OpenedTerminal): Promise<unknown> {
      // En fila: dos proyectos a la vez no pueden pisarse la lista.
      openedWrites = openedWrites.then(async () => {
        const opened = [...(await readOpened()), terminal].slice(-100)
        await orca.storage.set(OPENED, asJson(opened))
      })
      return openedWrites
    }

    const ownAgentTerminals = async (project: Project) =>
      (await readOpened()).filter((item) => item.project === project.name).map((item) => item.terminalId)

    /** Lo que necesita un arranque o un envío del brief. */
    const runDeps = () => ({
      host: orca.host,
      git: deps.git,
      shell: deps.shell,
      readText: deps.readText,
      exists: deps.exists,
      terminals: deps.terminals,
      requestsFile: deps.requestsFile,
      log,
      sleep: deps.sleep,
      now: deps.now,
      ownAgentTerminals,
      terminalOpened: (terminal: OpenedTerminal) => void rememberTerminal(terminal)
    })

    /** Manda a Claude los briefs revisados. Con todos mandados, empieza a esperar a que acaben. */
    let sending = false
    async function send(texts: Record<string, string>): Promise<void> {
      if (sending || running || wrapping) throw new Error('Monstruito is busy: try again in a moment.')
      sending = true
      try {
        const record = await readLastRun()
        if (!record) throw new Error('There is nothing to send: press Start my day first.')
        const results = []
        for (const result of record.results) {
          const text = texts[result.projectId]
          results.push(result.agent.kind === 'review' && text !== undefined ? await sendBrief(runDeps(), result, text) : result)
        }
        const next: RunRecord = { ...record, results }
        await orca.storage.set(LAST_RUN, asJson(next))
        await setStatus(statusForRun(next, {}))
        if (!results.some((result) => result.agent.kind === 'review')) watchReady(next)
      } finally {
        sending = false
      }
    }

    async function run(trigger: RunRecord['trigger']): Promise<RunRecord | null> {
      // Sin `await` antes de esto: quien llama ve `running` a true nada más volver.
      if (running || wrapping) return null
      running = true
      const signal = beginProgress('run')
      const startedAt = deps.now()
      void setStatus({ text: 'Monstruito: starting…', icon: 'refresh', tone: 'accent', tooltip: 'Pulling changes and opening Claude' })
      void broadcast()
      try {
        const [settings, selection, readOnly] = await Promise.all([readSettings(), readSelection(), readReadOnly()])
        if (trigger === 'startup') await waitForProjects(selection)
        const { results, missing } = await runProjects(
          { ...runDeps(), signal, ...progressHooks },
          { selection, readOnly: new Set(readOnly), extra: settings.extra }
        )
        const record: RunRecord = {
          trigger,
          startedAt,
          finishedAt: deps.now(),
          results,
          missing,
          ...(signal.aborted ? { stopped: true } : {})
        }
        await orca.storage.set(LAST_RUN, asJson(record))
        seenWorking.clear()
        stopReadyWatch?.()
        stopReadyWatch = null
        await setStatus(statusForRun(record, {}))
        const toReview = results.filter((result) => result.agent.kind === 'review').length
        if (toReview > 0) {
          await notify('Monstruito: review the briefs', `${toReview === 1 ? '1 brief is' : `${toReview} briefs are`} ready. Read them in the panel, then send.`)
        } else {
          watchReady(record)
        }
        return record
      } catch (error) {
        log(`Start my day failed: ${errorMessage(error)}`)
        await setStatus({ text: 'Monstruito: error', icon: 'error', tone: 'danger', tooltip: errorMessage(error) })
        return null
      } finally {
        running = false
        endProgress()
        await broadcast()
      }
    }

    /**
     * Después de mandar el brief, mira cada poco si los agentes han escrito su resumen. Cuando lo
     * han hecho todos, o pasado el tiempo, avisa una sola vez con lo que sigue en cada proyecto.
     */
    function watchReady(record: RunRecord): void {
      stopReadyWatch?.()
      stopReadyWatch = null
      const total = record.results.filter((result) => result.brief).length
      if (total === 0) {
        if (record.results.length > 0) {
          const message = notificationForRun(record, {})
          void notify(message.title, message.body)
        }
        return
      }
      const deadline = record.finishedAt + READY_WAIT_MS
      let seen = 0
      let busy = false
      const cancel = deps.every(READY_POLL_MS, () => void tick())
      stopReadyWatch = cancel
      async function tick(): Promise<void> {
        if (busy || stopReadyWatch !== cancel) return
        busy = true
        try {
          const ready = await readyNow(record)
          const count = Object.keys(ready).length
          const finished = count >= total || deps.now() >= deadline
          if (count !== seen || finished) {
            seen = count
            await setStatus(statusForRun(record, ready))
            await broadcast()
          }
          if (finished) {
            cancel()
            stopReadyWatch = null
            const message = notificationForRun(record, ready)
            await notify(message.title, message.body)
          }
        } catch (error) {
          log(`Could not check whether the projects are ready: ${errorMessage(error)}`)
        } finally {
          busy = false
        }
      }
    }

    // ——— Acabar el día ———

    /**
     * El cierre de un proyecto: cuenta lo que queda sin commitear o sin subir (sin tocarlo) y cierra
     * los Claude que no están trabajando. Al que trabaja no se le interrumpe.
     */
    async function wrapProject(
      project: Project,
      workspaces: { id: string; projectId?: string | null; path: string }[],
      closedIds: Set<string>,
      signal: AbortSignal
    ): Promise<WrapResult> {
      const result: WrapResult = {
        projectId: project.id,
        name: project.name,
        uncommitted: null,
        untracked: null,
        unpushed: null,
        closed: 0,
        left: 0
      }

      // 1. Lo que queda sin guardar o sin subir. Solo se mira: nunca se commitea ni se sube nada.
      if (project.kind === 'git') {
        progressHooks.report(project, 'unsaved')
        const changes = await workingChanges(deps.git, project.path).catch(() => null)
        result.uncommitted = changes?.uncommitted ?? null
        result.untracked = changes?.untracked ?? null
        result.unpushed = await aheadCount(deps.git, project.path).catch(() => null)
      }
      if (signal.aborted) return result

      // 2. Cerrar los Claude que no trabajan.
      progressHooks.report(project, 'closing')
      const main = mainWorkspace(workspaces, project)
      const agents = main ? await openClaudes({ host: orca.host, ownAgentTerminals }, main.id, project).catch(() => []) : []
      for (const agent of agents) {
        if (!agent.terminalId || !IDLE.has(agent.state)) {
          result.left++
          continue
        }
        try {
          await deps.terminals.close(agent.terminalId)
          closedIds.add(agent.terminalId)
          result.closed++
        } catch {
          result.left++
        }
      }
      // Los que ya no están abiertos dejan de estar apuntados.
      const open = new Set(agents.map((agent) => agent.terminalId))
      for (const terminal of await readOpened()) {
        if (terminal.project === project.name && !open.has(terminal.terminalId)) closedIds.add(terminal.terminalId)
      }
      return result
    }

    async function wrap(): Promise<WrapRecord | null> {
      if (running || wrapping) return null
      wrapping = true
      const signal = beginProgress('wrap')
      const startedAt = deps.now()
      void setStatus({
        text: 'Monstruito: ending the day…',
        icon: 'refresh',
        tone: 'accent',
        tooltip: 'Looking for unsaved work and closing Claude where it is not working'
      })
      void broadcast()
      try {
        await openedWrites
        const [selection, projects, { workspaces }] = await Promise.all([
          readSelection(),
          listLocalProjects(orca.host),
          orca.host.call('workspace.list')
        ])
        const byId = new Map(projects.map((project) => [project.id, project]))
        const chosen = selection.flatMap((id) => byId.get(id) ?? [])
        progressHooks.started(chosen)
        const closedIds = new Set<string>()
        const results = await mapLimit(chosen, CONCURRENCY, async (project) => {
          try {
            return await wrapProject(project, workspaces, closedIds, signal)
          } finally {
            progressHooks.report(project, 'done')
          }
        })
        await openedWrites
        const remaining = (await readOpened()).filter((terminal) => !closedIds.has(terminal.terminalId))
        await orca.storage.set(OPENED, asJson(remaining))
        const record: WrapRecord = {
          startedAt,
          finishedAt: deps.now(),
          projects: results,
          ...(signal.aborted ? { stopped: true } : {})
        }
        await orca.storage.set(LAST_WRAP, asJson(record))
        await setStatus(statusForWrap(record))
        if (results.length > 0) {
          const message = notificationForWrap(record)
          await notify(message.title, message.body)
        }
        return record
      } catch (error) {
        log(`End my day failed: ${errorMessage(error)}`)
        await setStatus({ text: 'Monstruito: error', icon: 'error', tone: 'danger', tooltip: errorMessage(error) })
        return null
      } finally {
        wrapping = false
        endProgress()
        await broadcast()
      }
    }

    // ——— Al abrir Orca ———

    function isSameOrcaSession(previous: JsonValue | null): boolean {
      const session = asObject<{ parentPid?: unknown; at?: unknown }>(previous)
      return !!session && session.parentPid === deps.parentPid && typeof session.at === 'number' && session.at > deps.bootTime
    }

    /**
     * «Run when Orca opens» viene apagado y el panel lo pregunta la primera vez. Quien ya usaba
     * Monstruito no ve la pregunta y sigue como estaba.
     */
    async function settleStartupQuestion(): Promise<void> {
      if ((await orca.storage.get(STARTUP_ASKED)) === true) return
      const [profiles, chosen] = await Promise.all([orca.storage.get(LEGACY_PROFILES), orca.storage.get(SELECTION)])
      if (profiles === null && chosen === null) return
      if ((await orca.settings.get()).runOnStartup === undefined) await orca.settings.set('runOnStartup', true)
      await orca.storage.set(STARTUP_ASKED, true)
    }

    /** Lo que guardaban las versiones anteriores y ya no se usa: se borra después de migrarlo. */
    async function dropLegacy(): Promise<void> {
      await Promise.all([readSelection(), readReadOnly()])
      for (const key of LEGACY_KEYS) await orca.storage.delete(key).catch(() => undefined)
    }

    async function startup(): Promise<void> {
      await settleStartupQuestion()
      await dropLegacy()
      if (isSameOrcaSession(await orca.storage.get(SESSION))) {
        log('The worker restarted while Orca was open: not repeating the startup run.')
        return
      }
      await orca.storage.set(SESSION, { parentPid: deps.parentPid, at: deps.now() })
      const [settings, selection] = await Promise.all([readSettings(), readSelection()])
      if (!settings.runOnStartup) {
        log('"Run when Orca opens" is off: doing nothing.')
        return
      }
      if (selection.length === 0) {
        log('No projects selected.')
        return
      }
      await deps.sleep(STARTUP_DELAY_MS)
      await run('startup')
    }

    // ——— Peticiones del panel ———

    /** Guarda, avisa a todos los paneles y responde con el estado nuevo. */
    async function answer(): Promise<PanelState> {
      const next = await state()
      orca.panels.post('state.changed', next)
      return next
    }

    async function toggleIn(key: string, read: () => Promise<string[]>, ids: string[], on: boolean): Promise<void> {
      const set = new Set(await read())
      for (const id of ids) {
        if (on) set.add(id)
        else set.delete(id)
      }
      await orca.storage.set(key, [...set])
    }

    orca.panels.handle('state.get', () => state())

    orca.panels.handle('selection.set', async ({ projectIds, selected }) => {
      await toggleIn(SELECTION, readSelection, projectIds, selected)
      return answer()
    })

    orca.panels.handle('readOnly.set', async ({ projectId, readOnly }) => {
      await toggleIn(READ_ONLY, readReadOnly, [projectId], readOnly)
      return answer()
    })

    orca.panels.handle('settings.set', async ({ runOnStartup, extra }) => {
      if (runOnStartup !== undefined) await orca.settings.set('runOnStartup', runOnStartup === true)
      if (extra !== undefined) await orca.settings.set('prompt', String(extra).slice(0, 4000))
      return answer()
    })

    orca.panels.handle('run.start', () => {
      void run('manual')
      return state()
    })

    orca.panels.handle('brief.send', async ({ texts }) => {
      await send(texts)
      return answer()
    })

    orca.panels.handle('wrap.start', () => {
      void wrap()
      return state()
    })

    orca.panels.handle('run.stop', () => {
      stop()
      return state()
    })

    orca.panels.handle('startup.answer', async ({ runOnStartup }) => {
      await orca.settings.set('runOnStartup', runOnStartup)
      await orca.storage.set(STARTUP_ASKED, true)
      return answer()
    })

    // ——— Comandos y eventos ———

    orca.commands.register('monstruito.run', async () => {
      const record = await run('manual')
      return record ? describeRun(record) : 'Monstruito is already starting or ending the day.'
    })

    orca.commands.register('monstruito.wrap', async () => {
      const record = await wrap()
      return record ? describeWrapRun(record) : 'Monstruito is already starting or ending the day.'
    })

    orca.commands.register('monstruito.stop', () => (stop() ? 'Stopping…' : 'Nothing is running.'))

    orca.settings.onDidChange(() => void broadcast())

    // Se importa o se quita un proyecto o worktree: el panel abierto se actualiza solo.
    orca.events.on('workspace.created', () => void broadcast())
    orca.events.on('workspace.removed', () => void broadcast())

    const task = startup().catch((error) => log(`The startup run failed: ${errorMessage(error)}`))
    deps.onStartup?.(task)
  }
}

export default createActivate({
  git: runGit,
  shell: runShell,
  readText: readTextFromDisk,
  exists: existsSync,
  terminals: createTerminalCli(createOrcaCli()),
  parentPid: process.ppid,
  bootTime: Date.now() - os.uptime() * 1000,
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  projectWait: { attempts: 12, intervalMs: 5000 },
  requestsFile: requestsFile(),
  every: (ms, fn) => {
    const timer = setInterval(fn, ms)
    // Que el temporizador no mantenga vivo el proceso por sí solo.
    ;(timer as { unref?: () => void }).unref?.()
    return () => clearInterval(timer)
  }
})
