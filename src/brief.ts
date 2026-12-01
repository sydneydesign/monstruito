// El brief que Monstruito le da a Claude para dejar un proyecto listo después de la rutina (git y
// dependencias). Va tal cual en la orden que abre Claude, `claude "<brief>"`, sin archivos de por
// medio: por eso es una sola línea y no lleva nada que una terminal pueda interpretar.
import type { GitOutcome, ProjectResult } from './protocol'
import type { OpenRequest } from './requests'

export type BriefContext = {
  project: string
  branch: string | null
  /** Lo que hizo git; null en la vista previa, antes de empezar el día. */
  git: GitOutcome | null
  /** Lo que falló en la rutina, ya explicado. */
  failures: string[]
  /** Lo que sigue abierto en Requests para este proyecto. */
  requests: OpenRequest[]
  /** El prompt de los ajustes, como instrucciones de más. */
  extra: string
}

const MAX = 4000
const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)
const oneLine = (text: string) => text.replace(/\s*\r?\n\s*/g, ' ').replace(/\s+/g, ' ').trim()

function gitLine(git: GitOutcome | null): string {
  if (!git) return '[what git did goes here when the day starts]'
  switch (git.kind) {
    case 'updated':
      return `I pulled ${plural(git.count, 'new commit', 'new commits')} from ${git.upstream}${git.rebased ? ', rebasing your local commits on top' : ''}`
    case 'fetched':
      return `${git.upstream} has ${plural(git.count, 'new commit', 'new commits')}, fetched but not in the branch yet`
    case 'up-to-date':
      return `the branch was already up to date with ${git.upstream}`
    case 'no-upstream':
      return 'the branch has no upstream, so nothing was pulled'
    case 'dirty':
      return 'there are uncommitted changes, so nothing was pulled'
    case 'failed':
      return `git failed (${clip(git.message, 160)})`
    case 'skipped':
      return 'git was left alone'
    case 'cancelled':
      return 'git was stopped'
  }
}

/** Lo que falló en la rutina de un proyecto, para que el agente lo arregle. */
export function failuresOf(result: ProjectResult): string[] {
  const failures: string[] = []
  if (result.git.kind === 'failed') failures.push(`git (${clip(result.git.message, 160)})`)
  for (const step of result.deps) {
    if (step.kind === 'failed') failures.push(`${step.command} (${clip(step.message ?? 'failed', 160)})`)
  }
  return failures
}

const STATUS_TEXT: Record<OpenRequest['status'], string> = {
  need: 'needs me',
  run: 'in progress',
  queue: 'queued'
}

/**
 * Quita lo que PowerShell, cmd o bash interpretarían dentro de comillas dobles: comillas, `$`,
 * acentos graves, `%`, `!`, `^` y barras invertidas. Y los saltos de línea, que mandarían la orden
 * a medias.
 */
export function shellSafe(text: string): string {
  return oneLine(
    text
      .replace(/["`]/g, "'")
      .replace(/\\/g, '/')
      .replace(/[$%!^]/g, '')
      .replace(/[\u0000-\u001f\u007f]/g, ' ')
  )
}

export function buildBrief(context: BriefContext): string {
  const where = context.branch ? `${context.project} on ${context.branch}` : context.project
  const failed =
    context.failures.length > 0 ? `These steps failed: ${context.failures.join('; ')}.` : 'Nothing failed.'
  const requests =
    context.requests.length > 0
      ? `Start from the open requests for this project: ${context.requests.map((item) => `[${item.id}] ${item.title} (${STATUS_TEXT[item.status]})`).join('; ')}.`
      : 'Look at open branches, TODOs and recent commits.'
  const extra = context.extra.trim() ? ` Also: ${context.extra.trim()}` : ''
  const text = [
    `Monstruito just prepared ${where}: ${gitLine(context.git)}. ${failed}`,
    'Get this project ready for me to pick up the next item, then stop and wait for me.',
    "1) Upgrade the dependencies to the newest versions their declared ranges allow, design systems, fonts and UI libraries included, and run the project's checks or build if it has them; roll back any upgrade that breaks something.",
    '2) Update the plugins the project uses (for example Claude Code, framework or design tool plugins) with their own update commands.',
    "3) Clean up only what the tools regenerate, such as caches and build output, with the project's own scripts.",
    '4) Fix what failed above, if you can.',
    `5) Find the next item. ${requests}`,
    'Never delete my files, commit, push, reset or stash without asking me first. Do not write reports or notes to files.',
    `When you are done, tell me here in a few lines what you updated, what you fixed, what is left, and the next item.${extra}`
  ].join(' ')
  return clipBrief(shellSafe(text))
}

/** El brief nunca pasa de 4000 caracteres: cabe de sobra en la orden de cualquier terminal. */
export const clipBrief = (text: string) => clip(text, MAX)
