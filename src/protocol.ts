// El contrato entre el panel (src/panel.tsx) y el worker (src/worker.ts), declarado una sola vez.

export type GitOutcome =
  /** La rama avanzó con estos commits. */
  | {
      kind: 'updated'
      upstream: string
      count: number
      commits: string[]
      submodules?: { ok: boolean; message?: string }
      /** Avanzó con rebase: cuántos commits locales se pusieron encima de la remota. */
      rebased?: number
      /** Commits locales que no están en la remota. */
      ahead?: number
    }
  /** Descargado sin mover la rama: estos commits están sin aplicar. */
  | { kind: 'fetched'; upstream: string; count: number; commits: string[]; ahead?: number }
  | { kind: 'up-to-date'; upstream: string; ahead?: number }
  | { kind: 'no-upstream' }
  | { kind: 'dirty' }
  | { kind: 'failed'; step: 'fetch' | 'merge' | 'rebase' | 'git'; message: string; ahead?: number }
  /** Una carpeta sin git. */
  | { kind: 'skipped' }
  /** Se pulsó Detener antes de acabar. */
  | { kind: 'cancelled' }

export type AgentOutcome =
  /** El brief está listo y espera a que lo revises y lo mandes desde el panel. */
  | { kind: 'review' }
  /** Se abrió Claude en una pestaña; `brief`: con el brief para dejar el proyecto listo. */
  | { kind: 'launched'; brief: boolean }
  /** Claude ya estaba abierto y sin trabajar: se le escribió el brief. */
  | { kind: 'briefed' }
  /** Claude ya estaba abierto y trabajando, o es de solo lectura: no se le toca. */
  | { kind: 'already-open' }
  | { kind: 'no-workspace' }
  | { kind: 'failed'; message: string }
  | { kind: 'cancelled' }

/** Instalar dependencias. */
export type StepOutcome = {
  command: string
  kind: 'ok' | 'failed'
  message?: string
}

export type ProjectResult = {
  projectId: string
  name: string
  path: string
  /** Solo se trae git y se abre Claude, sin brief. */
  readOnly: boolean
  git: GitOutcome
  agent: AgentOutcome
  deps: StepOutcome[]
  /** Se le mandó a Claude el brief: desde entonces se espera a que termine. */
  brief?: { sentAt: number }
  /** El brief: el que espera revisión, o el texto exacto que recibió Claude. */
  prompt?: string
}

export type RunRecord = {
  trigger: 'startup' | 'manual'
  startedAt: number
  finishedAt: number
  results: ProjectResult[]
  /** Proyectos marcados que Orca ya no lista (borrados o en otro equipo). */
  missing: string[]
  /** Se pulsó Detener. */
  stopped?: boolean
}

export type ProgressStep =
  | 'git'
  | 'deps'
  | 'agent'
  /** Cierre: mirando lo que queda sin commitear o sin subir. */
  | 'unsaved'
  /** Cierre: cerrando los Claude que no trabajan. */
  | 'closing'

/** Lo que está haciendo ahora el arranque o el cierre. */
export type Progress = {
  kind: 'run' | 'wrap'
  total: number
  done: number
  active: { projectId: string; name: string; step: ProgressStep }[]
  stopping: boolean
}

/** El cierre del día de un proyecto: lo que queda sin guardar y los Claude que se cerraron. */
export type WrapResult = {
  projectId: string
  name: string
  /** Archivos versionados con cambios sin commitear; null si no es git o falló. */
  uncommitted: number | null
  /** Archivos nuevos sin versionar. */
  untracked: number | null
  /** Commits locales sin subir; null sin rama remota. */
  unpushed: number | null
  /** Claude que se cerraron. */
  closed: number
  /** Claude que se quedaron abiertos: trabajando, o que no se pudieron cerrar. */
  left: number
}

export type WrapRecord = {
  startedAt: number
  finishedAt: number
  projects: WrapResult[]
  stopped?: boolean
}

export type ProjectRow = {
  id: string
  name: string
  path: string
  selected: boolean
  readOnly: boolean
  /** Última actividad en Orca de cualquiera de sus workspaces; null si no consta ninguna. */
  lastUsedAt: number | null
}

export type PanelState = {
  projects: ProjectRow[]
  running: boolean
  wrapping: boolean
  progress: Progress | null
  lastRun: RunRecord | null
  /** Cuándo terminó Claude el brief en cada proyecto del último arranque, si ya terminó. */
  ready: Record<string, number>
  lastWrap: WrapRecord | null
  /** Primera vez: preguntar si arrancar al abrir Orca o solo a mano. */
  askStartup: boolean
  runOnStartup: boolean
  /** Instrucciones que se añaden a cada brief. */
  extra: string
  /** El brief que recibiría ahora cada proyecto elegido que no es de solo lectura. */
  preview: Record<string, string>
}

declare module 'orca' {
  interface PluginRequests {
    /** Proyectos, ajustes y el último arranque y cierre. Pregunta a Orca cada vez. */
    'state.get': { output: PanelState }
    /** Marca o desmarca uno o varios proyectos, por ejemplo una carpeta entera. */
    'selection.set': { input: { projectIds: string[]; selected: boolean }; output: PanelState }
    /** Solo lectura: se trae git y se abre Claude, sin brief. */
    'readOnly.set': { input: { projectId: string; readOnly: boolean }; output: PanelState }
    'settings.set': { input: { runOnStartup?: boolean; extra?: string }; output: PanelState }
    /** Empieza el arranque y responde enseguida, sin esperar a que acabe. */
    'run.start': { output: PanelState }
    /** Manda a Claude el brief revisado de uno o varios proyectos; `texts` trae el texto de cada uno. */
    'brief.send': { input: { texts: Record<string, string> }; output: PanelState }
    /** Empieza el cierre del día y responde enseguida. */
    'wrap.start': { output: PanelState }
    /** Detiene el arranque o el cierre en marcha. */
    'run.stop': { output: PanelState }
    /** La respuesta a «¿arrancar al abrir Orca?» del primer uso. */
    'startup.answer': { input: { runOnStartup: boolean }; output: PanelState }
  }
  interface PluginPanelEvents {
    /** Se envía a cada panel abierto cuando cambia algo. */
    'state.changed': PanelState
    /** Avance del arranque o el cierre en marcha; null al terminar. Más ligero que el estado. */
    'progress.changed': { progress: Progress | null }
  }
}
