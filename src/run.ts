// Un arranque: por cada proyecto marcado, git → dependencias → Claude con el brief.
// Un proyecto de solo lectura solo trae git y abre Claude, sin instalar nada ni mandar brief.
// No escribe nada en los proyectos: el brief va en la orden que abre Claude.
import type { HostMethods } from 'orca/host'
import type { OrcaWorkerApi } from 'orca/worker'
import { buildBrief, clipBrief, failuresOf, shellSafe } from './brief'
import type { TerminalCli } from './cli'
import { installCommands, missingInstallCommands, runInstalls, type Exists, type ReadText, type ShellRunner } from './deps'
import { syncProject, type GitRunner } from './git'
import { openRequests } from './requests'
import type { AgentOutcome, ProgressStep, ProjectResult } from './protocol'

type Host = OrcaWorkerApi['host']
type Workspace = HostMethods['workspace.list']['result']['workspaces'][number]
type ListedAgent = HostMethods['agents.list']['result']['agents'][number]

export type Project = { id: string; name: string; path: string; kind: 'git' | 'folder' }

export type RunDeps = {
  host: Host
  git: GitRunner
  shell: ShellRunner
  readText: ReadText
  exists: Exists
  /** Pestañas visibles, escribir y cerrar, por la CLI de Orca. */
  terminals: TerminalCli
  /** La lista del plugin Requests, para el brief. */
  requestsFile: string
  log: (message: string) => void
  sleep: (ms: number) => Promise<void>
  now: () => number
  /** Detener: corta git y las instalaciones en marcha y no empieza nada nuevo. */
  signal?: AbortSignal
  /** Los proyectos que se van a procesar, antes de empezar. */
  started?: (projects: Project[]) => void
  /** Cada paso de cada proyecto, para el avance en vivo. */
  report?: (project: Project, step: ProgressStep | 'done') => void
  /** Los terminales de Claude que Monstruito abrió en un proyecto y siguen apuntados. */
  ownAgentTerminals?: (project: Project) => Promise<string[]>
  /** Cada Claude que se abre, para poder cerrarlo al acabar el día. */
  terminalOpened?: (terminal: OpenedTerminal) => void
}

/** Un Claude que abrió Monstruito. */
export type OpenedTerminal = { terminalId: string; project: string }

export type RunInput = {
  selection: string[]
  /** Los proyectos de solo lectura. */
  readOnly: ReadonlySet<string>
  /** Instrucciones que se añaden a cada brief. */
  extra: string
}

/** Cuántos proyectos se preparan a la vez. */
const CONCURRENCY = 4

/** Un agente que espera o ha terminado: se le puede escribir sin interrumpirle. */
export const IDLE = new Set(['waiting', 'done'])

/** Orca escribe la misma ruta con `\` o con `/` según de dónde venga. */
export function normalizePath(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Los proyectos de este equipo, por nombre. */
export async function listLocalProjects(host: Host): Promise<Project[]> {
  const { projects } = await host.call('project.list')
  return projects
    .filter((project) => (project.hostId ?? 'local') === 'local')
    .map((project) => ({ id: project.id, name: project.name, path: project.path, kind: project.kind }))
    .sort((a, b) => a.name.localeCompare(b.name, 'es', { sensitivity: 'base' }))
}

/** La última actividad en Orca de cada proyecto: la más reciente de todos sus workspaces. */
export async function lastUsedByProject(host: Host): Promise<Map<string, number>> {
  const { workspaces } = await host.call('workspace.list', { includeStatus: true })
  const lastUsed = new Map<string, number>()
  for (const workspace of workspaces) {
    const at = workspace.status?.lastActivityAt
    // Orca pone 0, no null, en los workspaces que nunca han tenido actividad.
    if (!workspace.projectId || typeof at !== 'number' || at <= 0) continue
    lastUsed.set(workspace.projectId, Math.max(lastUsed.get(workspace.projectId) ?? 0, at))
  }
  return lastUsed
}

/** El checkout principal de un proyecto: su workspace en su misma carpeta. */
export function mainWorkspace<T extends { projectId?: string | null; path: string }>(
  workspaces: T[],
  project: Project
): T | undefined {
  return workspaces.find(
    (row) => row.projectId === project.id && normalizePath(row.path) === normalizePath(project.path)
  )
}

export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let next = 0
  const lanes = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const index = next++
      results[index] = await fn(items[index])
    }
  })
  await Promise.all(lanes)
  return results
}

/**
 * Orca lista sin `terminalId` los agentes que se abrieron sin pestaña a la vista. A esos se les
 * pone, por orden, uno de los terminales que abrió Monstruito en el proyecto y que ningún otro
 * agente de la lista tiene ya.
 */
export function fillTerminalIds(agents: ListedAgent[], own: string[]): ListedAgent[] {
  const taken = new Set(agents.map((item) => item.terminalId).filter(Boolean))
  const free = own.filter((id) => !taken.has(id))
  return agents.map((item) => (item.terminalId || free.length === 0 ? item : { ...item, terminalId: free.shift()! }))
}

/** Los Claude abiertos en un workspace, con su terminal cuando se sabe. */
export async function openClaudes(deps: Pick<RunDeps, 'host' | 'ownAgentTerminals'>, workspaceId: string, project: Project) {
  const own = (await deps.ownAgentTerminals?.(project).catch(() => [])) ?? []
  const { agents } = await deps.host.call('agents.list', { workspaceId })
  return fillTerminalIds(agents, own).filter((item) => item.agent === 'claude')
}

function shortBranch(branch: string | null): string | null {
  return branch ? branch.replace(/^refs\/heads\//, '') : null
}

/**
 * Abre Claude en una pestaña visible con el brief, o se lo manda si ya está abierto y sin
 * trabajar. Al que trabaja no se le interrumpe. Sin brief (solo lectura), solo lo abre.
 */
async function startClaude(
  deps: RunDeps,
  workspace: Workspace,
  project: Project,
  brief: string | undefined
): Promise<AgentOutcome> {
  const open = await openClaudes(deps, workspace.id, project)
  if (open.length > 0) {
    const idle = brief ? open.find((item) => item.terminalId && IDLE.has(item.state)) : undefined
    if (!idle?.terminalId || !brief) return { kind: 'already-open' }
    return (await deps.terminals.send(idle.terminalId, brief)) ? { kind: 'briefed' } : { kind: 'already-open' }
  }
  // El brief ya viene sin comillas ni nada que la terminal interprete (ver `shellSafe`).
  const command = brief ? `claude "${brief}"` : 'claude'
  const terminalId = await deps.terminals.open(workspace.path, 'Claude', command)
  deps.terminalOpened?.({ terminalId, project: project.name })
  return { kind: 'launched', brief: brief !== undefined }
}

/** El brief que recibiría un proyecto ahora, antes de empezar: sin lo que hará git. */
export async function previewBrief(
  deps: Pick<RunDeps, 'readText' | 'requestsFile'>,
  project: Project,
  branch: string | null,
  extra: string
): Promise<string> {
  const requests = await openRequests(deps.readText, deps.requestsFile, project.name).catch(() => [])
  return buildBrief({ project: project.name, branch: shortBranch(branch), git: null, failures: [], requests, extra })
}

/** El brief de un proyecto: la rutina que acaba de pasar y lo abierto en Requests. */
async function prepareBrief(
  deps: RunDeps,
  project: Project,
  workspace: Workspace,
  result: ProjectResult,
  extra: string
): Promise<string> {
  const requests = await openRequests(deps.readText, deps.requestsFile, project.name).catch(() => [])
  return buildBrief({
    project: project.name,
    branch: shortBranch(workspace.branch),
    git: result.git,
    failures: failuresOf(result),
    requests,
    extra
  })
}

/** Abre Claude o le manda el brief, reintentando una vez si Orca lo rechaza al empezar. */
async function openClaude(
  deps: RunDeps,
  workspace: Workspace,
  project: Project,
  brief: string | undefined
): Promise<AgentOutcome> {
  const attempt = () => startClaude(deps, workspace, project, brief)
  try {
    return await attempt().catch(async (error) => {
      // Orca a veces rechaza la primera llamada ("not enabled with current consent") y la
      // siguiente pasa: se reintenta una vez.
      if (!/consent/i.test(errorMessage(error)) || deps.signal?.aborted) throw error
      deps.log(`${project.name}: Orca refused to open Claude (${errorMessage(error)}); trying again`)
      await deps.sleep(3000)
      return attempt()
    })
  } catch (error) {
    deps.log(`${project.name}: Claude did not start: ${errorMessage(error)}`)
    return { kind: 'failed', message: errorMessage(error) }
  }
}

/**
 * Manda a Claude el brief revisado de un proyecto del último arranque. El texto puede venir
 * cambiado desde el panel: se limpia otra vez para que la terminal no lo interprete.
 */
export async function sendBrief(deps: RunDeps, result: ProjectResult, text: string): Promise<ProjectResult> {
  const projects = await listLocalProjects(deps.host)
  const project = projects.find((item) => item.id === result.projectId)
  const { workspaces } = await deps.host.call('workspace.list')
  const main = project && mainWorkspace(workspaces, project)
  if (!project || !main) return { ...result, agent: { kind: 'no-workspace' } }
  const brief = clipBrief(shellSafe(text))
  if (!brief) return result
  const sentAt = deps.now()
  const agent = await openClaude(deps, main, project, brief)
  const sent = agent.kind === 'briefed' || agent.kind === 'launched'
  return { ...result, agent, prompt: brief, ...(sent ? { brief: { sentAt } } : {}) }
}

async function runProject(
  deps: RunDeps,
  project: Project,
  workspaces: Workspace[],
  input: RunInput
): Promise<ProjectResult> {
  const main = mainWorkspace(workspaces, project)
  const signal = deps.signal
  const stopped = () => signal?.aborted === true
  const git: GitRunner = (cwd, args, timeoutMs) => deps.git(cwd, args, timeoutMs, signal)
  const step = (name: ProgressStep) => deps.report?.(project, name)
  const readOnly = input.readOnly.has(project.id)

  const result: ProjectResult = {
    projectId: project.id,
    name: project.name,
    path: project.path,
    readOnly,
    git: { kind: 'skipped' },
    agent: { kind: 'cancelled' },
    deps: []
  }
  // Detener: lo que ya se hizo se cuenta; lo que falta, no se empieza.
  const cancelled = (): ProjectResult => {
    deps.log(`${project.name}: stopped`)
    return result
  }
  if (stopped()) return { ...result, git: { kind: 'cancelled' } }

  let changedFiles: string[] = []
  if (project.kind === 'git') {
    step('git')
    try {
      const synced = await syncProject(git, project.path, {
        mode: 'pull',
        fetchAll: false,
        skipIfDirty: false,
        updateSubmodules: false,
        rebaseIfDiverged: true,
        reportAhead: true,
        // Sin la señal de Detener: un rebase no se corta a medias.
        steady: (cwd, args, timeoutMs) => deps.git(cwd, args, timeoutMs),
        stopped
      })
      result.git = synced.outcome
      changedFiles = synced.changedFiles
    } catch (error) {
      result.git = { kind: 'failed', step: 'git', message: errorMessage(error) }
    }
    if (stopped()) {
      // Un git cortado a medias falla; se cuenta como detenido salvo que ya hubiera avanzado.
      if (result.git.kind !== 'updated') result.git = { kind: 'cancelled' }
      return cancelled()
    }
  }

  // Dependencias: las que cambió git y las que faltan, cada una una sola vez.
  if (!readOnly) {
    const installs = new Set<string>()
    if (result.git.kind === 'updated') {
      for (const command of await installCommands(changedFiles, project.path, deps.readText)) installs.add(command)
    }
    for (const command of await missingInstallCommands(project.path, deps.exists, deps.readText)) installs.add(command)
    if (installs.size > 0) {
      step('deps')
      result.deps = await runInstalls(deps.shell, project.path, [...installs], signal)
      if (stopped()) return cancelled()
    }
  }

  step('agent')
  if (!main) {
    result.agent = { kind: 'no-workspace' }
  } else if (readOnly) {
    result.agent = await openClaude(deps, main, project, undefined)
  } else {
    // El brief no se manda todavía: se enseña en el panel y sale cuando se pulsa Send.
    try {
      result.prompt = await prepareBrief(deps, project, main, result, input.extra)
      result.agent = { kind: 'review' }
    } catch (error) {
      result.agent = { kind: 'failed', message: errorMessage(error) }
    }
  }

  deps.log(`${project.name}: git ${result.git.kind}, Claude ${result.agent.kind}`)
  return result
}

export async function runProjects(
  deps: RunDeps,
  input: RunInput
): Promise<{ results: ProjectResult[]; missing: string[] }> {
  const projects = await listLocalProjects(deps.host)
  const byId = new Map(projects.map((project) => [project.id, project]))
  const chosen = input.selection.flatMap((id) => byId.get(id) ?? [])
  const missing = input.selection.filter((id) => !byId.has(id))
  const { workspaces } = await deps.host.call('workspace.list')

  deps.started?.(chosen)
  const results = await mapLimit(chosen, CONCURRENCY, async (project) => {
    try {
      return await runProject(deps, project, workspaces, input)
    } finally {
      deps.report?.(project, 'done')
    }
  })
  return { results, missing }
}
