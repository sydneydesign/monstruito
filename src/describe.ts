// Textos que ven las personas: los usan el panel y el worker (barra de estado, comandos y avisos).
// Sin dependencias de Node, para que el panel también pueda importarlo.
import type {
  AgentOutcome,
  GitOutcome,
  Progress,
  ProgressStep,
  ProjectResult,
  RunRecord,
  StepOutcome,
  WrapRecord,
  WrapResult
} from './protocol'

export type Tone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger'

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`

export function describeGit(git: GitOutcome): string {
  switch (git.kind) {
    case 'updated':
      return git.rebased
        ? `pulled ${plural(git.count, 'new commit', 'new commits')}, rebasing ${plural(git.rebased, 'local commit', 'local commits')}`
        : `pulled ${plural(git.count, 'new commit', 'new commits')}`
    case 'fetched':
      return `${plural(git.count, 'commit', 'commits')} not applied`
    case 'up-to-date':
      return 'already up to date'
    case 'no-upstream':
      return 'no upstream branch, nothing pulled'
    case 'dirty':
      return 'uncommitted changes, nothing pulled'
    case 'failed':
      return git.step === 'fetch'
        ? `fetch failed: ${git.message}`
        : git.step === 'merge'
          ? `could not fast-forward: ${git.message}`
          : git.step === 'rebase'
            ? `rebase failed: ${git.message}`
            : `git error: ${git.message}`
    case 'skipped':
      return 'no git'
    case 'cancelled':
      return 'stopped'
  }
}

export function describeAgent(agent: AgentOutcome): string {
  switch (agent.kind) {
    case 'review':
      return 'brief ready for you to review and send'
    case 'launched':
      return agent.brief ? 'opened Claude with the brief' : 'opened Claude'
    case 'briefed':
      return 'sent the brief to the open Claude'
    case 'already-open':
      return 'Claude already open'
    case 'no-workspace':
      return "Orca does not have this project's main checkout open"
    case 'failed':
      return `Claude did not start: ${agent.message}`
    case 'cancelled':
      return 'Claude not opened: stopped'
  }
}

export function describeStep(step: StepOutcome): string {
  return step.kind === 'ok' ? `${step.command} done` : `${step.command} failed: ${step.message ?? 'no output'}`
}

/** Lo que pasó en un proyecto, en una frase: git, dependencias y Claude. */
export function describeSteps(result: ProjectResult): string {
  const parts = [describeGit(result.git), ...result.deps.map(describeStep), describeAgent(result.agent)]
  const text = parts.join('; ')
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`
}

export function isProblem(result: ProjectResult): boolean {
  return (
    result.git.kind === 'failed' ||
    result.agent.kind === 'failed' ||
    result.agent.kind === 'no-workspace' ||
    result.deps.some((step) => step.kind === 'failed')
  )
}

const STEP_TEXT: Record<ProgressStep, string> = {
  git: 'pulling changes',
  deps: 'installing dependencies',
  agent: 'opening Claude',
  unsaved: 'looking for uncommitted and unpushed work',
  closing: 'closing Claude'
}

export function describeProgress(progress: Progress): { title: string; lines: string[]; percent: number } {
  const what = progress.kind === 'wrap' ? 'Ending the day' : 'Starting the day'
  const title = progress.stopping
    ? 'Stopping…'
    : `${what}: ${progress.done} of ${plural(progress.total, 'project', 'projects')}`
  return {
    title,
    lines: progress.active.map((item) => `${item.name}: ${STEP_TEXT[item.step]}`),
    percent: progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0
  }
}

const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' })
const shortDay = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' })

/** Cuándo pasó algo: «today at 09:12», «yesterday at 18:04» o «27 Nov at 09:12». */
export function timeOf(at: number, now: number): string {
  const day = (time: number) => new Date(time).toDateString()
  const yesterday = new Date(now)
  yesterday.setDate(yesterday.getDate() - 1)
  const date = day(at) === day(now) ? 'today' : day(at) === yesterday.toDateString() ? 'yesterday' : shortDay.format(new Date(at))
  return `${date} at ${clock.format(new Date(at))}`
}

/** Una línea por proyecto, para la barra de estado y el comando. */
export function describeRun(run: RunRecord): string {
  const lines = run.results.map((result) => `${result.name}: ${describeSteps(result)}`)
  if (run.missing.length > 0) {
    lines.push(`${plural(run.missing.length, 'selected project is', 'selected projects are')} no longer in Orca.`)
  }
  if (run.stopped) lines.push('Stopped before finishing.')
  return lines.length > 0 ? lines.join('\n') : 'No projects were selected.'
}

type Status = {
  text: string
  icon: 'refresh' | 'check' | 'warning' | 'error'
  tone: 'accent' | 'success' | 'warning' | 'danger'
  tooltip: string
}

/** La barra de estado de un arranque: cuántos proyectos tiene ya listos Claude. */
export function statusForRun(run: RunRecord, ready: Record<string, number>): Status {
  const briefed = run.results.filter((result) => result.brief)
  const done = briefed.filter((result) => ready[result.projectId])
  const problems = run.results.filter(isProblem).length
  const lines = run.results.map((result) => {
    if (isProblem(result)) return `${result.name}: ${describeSteps(result)}`
    if (result.brief) return ready[result.projectId] ? `${result.name}: ready` : `${result.name}: Claude is getting it ready…`
    return `${result.name}: ${describeSteps(result)}`
  })
  const tooltip = lines.join('\n') || 'No projects were selected.'
  if (run.stopped) return { text: 'Monstruito: stopped', icon: 'warning', tone: 'warning', tooltip }
  const toReview = run.results.filter((result) => result.agent.kind === 'review').length
  if (toReview > 0) {
    return { text: `Monstruito: ${plural(toReview, 'brief', 'briefs')} to review`, icon: 'warning', tone: 'accent', tooltip }
  }
  if (done.length < briefed.length) {
    return { text: `Monstruito: ${done.length} of ${briefed.length} ready`, icon: 'refresh', tone: 'accent', tooltip }
  }
  return problems > 0
    ? { text: 'Monstruito: ready, with problems', icon: 'warning', tone: 'warning', tooltip }
    : { text: 'Monstruito: ready', icon: 'check', tone: 'success', tooltip }
}

/** El único aviso de un arranque: cuando Claude ha terminado en todos, o se acabó la espera. */
export function notificationForRun(run: RunRecord, ready: Record<string, number>): { title: string; body: string } {
  const briefed = run.results.filter((result) => result.brief)
  const done = briefed.filter((result) => ready[result.projectId]).length
  const lines = briefed.map((result) => `${result.name}: ${ready[result.projectId] ? 'ready' : 'not ready yet'}`)
  const problems = run.results.filter(isProblem)
  if (problems.length > 0) lines.push(`Problems: ${problems.map((result) => result.name).join(', ')}`)
  const title = done === briefed.length ? 'Monstruito: ready' : `Monstruito: ${done} of ${briefed.length} ready`
  return { title, body: lines.join('\n') || 'Claude is open in every project.' }
}

// ——— Acabar el día ———

/** Lo que queda en un proyecto al acabar el día, o null si está todo guardado. */
function leftover(result: WrapResult): string | null {
  const left: string[] = []
  if (result.uncommitted) left.push(plural(result.uncommitted, 'uncommitted file', 'uncommitted files'))
  if (result.untracked) left.push(plural(result.untracked, 'new file', 'new files'))
  if (result.unpushed) left.push(plural(result.unpushed, 'unpushed commit', 'unpushed commits'))
  return left.length > 0 ? left.join(', ') : null
}

function describeWrap(result: WrapResult): string {
  const parts = [leftover(result) ?? 'all saved']
  if (result.closed > 0) parts.push(`closed ${plural(result.closed, 'Claude', 'Claudes')}`)
  if (result.left > 0) parts.push(`${result.left} still working, left open`)
  return parts.join('; ')
}

export function describeWrapRun(record: WrapRecord): string {
  const lines = record.projects.map((result) => `${result.name}: ${describeWrap(result)}`)
  if (record.stopped) lines.push('Stopped before finishing.')
  return lines.length > 0 ? lines.join('\n') : 'No projects were selected.'
}

export function statusForWrap(record: WrapRecord): Status {
  const pending = record.projects.filter((result) => leftover(result)).length
  const tooltip = describeWrapRun(record)
  return pending > 0 || record.stopped
    ? { text: `Monstruito: ${plural(pending, 'project', 'projects')} to save`, icon: 'warning', tone: 'warning', tooltip }
    : { text: 'Monstruito: day ended', icon: 'check', tone: 'success', tooltip }
}

export function notificationForWrap(record: WrapRecord): { title: string; body: string } {
  return { title: 'Monstruito: day ended', body: describeWrapRun(record) }
}

// ——— La tarjeta de cada proyecto ———

export type DayStatus = { label: string; tone: Tone; summary?: string }

/**
 * El estado de hoy de un proyecto en una etiqueta: lo primero que se ve en su tarjeta. Manda lo más
 * reciente: el cierre del día si fue después del último arranque, si no ese arranque.
 */
export function dayStatus(input: { result?: ProjectResult; ready?: number; wrap?: WrapResult }): DayStatus {
  const { result, ready, wrap } = input
  if (wrap) {
    const left = leftover(wrap)
    if (wrap.left > 0) return { label: 'Claude still working', tone: 'warning', summary: left ? `Left: ${left}.` : undefined }
    return { label: 'Day ended', tone: left ? 'warning' : 'neutral', summary: left ? `Left: ${left}.` : 'All saved.' }
  }
  if (!result) return { label: 'Not started', tone: 'neutral' }
  if (isProblem(result)) return { label: 'Needs you', tone: 'danger', summary: describeSteps(result) }
  if (result.agent.kind === 'review') return { label: 'Review the brief', tone: 'accent' }
  if (result.brief) {
    if (ready) return { label: 'Ready', tone: 'success', summary: "Claude finished the brief: its summary is in its tab." }
    return { label: 'Claude is getting it ready', tone: 'accent', summary: describeSteps(result) }
  }
  return { label: result.readOnly ? 'Open, read-only' : 'Open', tone: 'success', summary: describeSteps(result) }
}

export type StepRow = { title: string; description: string; icon: 'check' | 'warning' | 'error' | 'stop' }

/** Los pasos de un proyecto, uno por fila: git, dependencias y Claude, cada uno con su estado. */
export function stepRows(result: ProjectResult): StepRow[] {
  const git = result.git
  const gitIcon: StepRow['icon'] =
    git.kind === 'failed' ? 'error' : git.kind === 'cancelled' ? 'stop' : git.kind === 'no-upstream' || git.kind === 'dirty' ? 'warning' : 'check'
  const capital = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`
  const rows: StepRow[] = [{ title: 'Git', description: capital(describeGit(git)), icon: gitIcon }]
  for (const step of result.deps) {
    rows.push({ title: step.command, description: step.kind === 'ok' ? 'Done' : `Failed: ${step.message ?? 'no output'}`, icon: step.kind === 'ok' ? 'check' : 'error' })
  }
  const agent = result.agent
  const agentIcon: StepRow['icon'] =
    agent.kind === 'failed' || agent.kind === 'no-workspace' ? 'error' : agent.kind === 'cancelled' ? 'stop' : 'check'
  rows.push({ title: 'Claude', description: capital(describeAgent(agent)), icon: agentIcon })
  return rows
}

/** Lo que está haciendo ahora un proyecto, para su tarjeta mientras se empieza o se acaba el día. */
export function liveStep(progress: Progress | null, projectId: string): string | null {
  const item = progress?.active.find((entry) => entry.projectId === projectId)
  return item ? `${STEP_TEXT[item.step].charAt(0).toUpperCase()}${STEP_TEXT[item.step].slice(1)}…` : null
}
