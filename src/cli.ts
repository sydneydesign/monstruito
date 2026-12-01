// Lo que pasa por la CLI de Orca: abrir Claude en una pestaña visible, escribirle y cerrarla. La
// API de plugins abre los agentes sin pestaña a la vista, no les entrega el prompt y solo deja
// escribir en los terminales del workspace en pantalla; la CLI no tiene esos límites.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

/**
 * La CLI de Orca que viene con esta instalación. El worker corre con el propio ejecutable de
 * Orca, así que la CLI está junto a él: `resources/bin/orca` (o `Resources/bin` en macOS).
 */
export function findOrcaCli(execPath: string, env: Record<string, string | undefined>, exists = existsSync): string | null {
  const fromEnv = env.ORCA_CLI_COMMAND
  if (fromEnv && exists(fromEnv)) return fromEnv
  const name = process.platform === 'win32' ? 'orca.exe' : 'orca'
  const base = dirname(execPath)
  const candidates = [join(base, 'resources', 'bin', name), join(base, '..', 'Resources', 'bin', name)]
  return candidates.find((candidate) => exists(candidate)) ?? null
}

/** Lo que la CLI explica cuando falla: su `error.message` en JSON, o la salida tal cual. */
export function explainCliFailure(stdout: string, stderr: string, fallback: string): string {
  try {
    const parsed = JSON.parse(stdout) as { ok?: boolean; error?: { message?: string } }
    if (parsed?.error?.message) return parsed.error.message.split('\n')[0]
  } catch {
    // No era JSON.
  }
  const text = (stderr || stdout).trim().split(/\r?\n/)[0]
  return text || fallback
}

/**
 * El entorno para la CLI. Orca arranca el worker sin APPDATA, y sin él la CLI no encuentra Orca
 * ("APPDATA is not set"). En Windows se rehacen desde la carpeta del usuario.
 */
export function cliEnv(
  env: Record<string, string | undefined>,
  platform: string = process.platform,
  home: string = homedir()
): Record<string, string | undefined> {
  if (platform !== 'win32') return env
  return {
    ...env,
    USERPROFILE: env.USERPROFILE || home,
    APPDATA: env.APPDATA || join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: env.LOCALAPPDATA || join(home, 'AppData', 'Local')
  }
}

/** Ejecuta la CLI de Orca con `--json` y resuelve con su `result`, o falla con su mensaje. */
export type OrcaCli = (args: string[], timeoutMs?: number) => Promise<unknown>

export function createOrcaCli(execPath = process.execPath): OrcaCli {
  return (args, timeoutMs = 60_000) =>
    new Promise((resolve, reject) => {
      const cli = findOrcaCli(execPath, process.env)
      if (!cli) {
        reject(new Error("Can't find the Orca CLI."))
        return
      }
      execFile(cli, args, { timeout: timeoutMs, windowsHide: true, env: cliEnv(process.env) }, (error, stdout, stderr) => {
        const out = String(stdout ?? '')
        let parsed: { ok?: boolean; result?: unknown } | null = null
        try {
          parsed = JSON.parse(out)
        } catch {
          // Sin JSON: manda el código de salida.
        }
        if (!error && parsed?.ok !== false) resolve(parsed?.result ?? null)
        else reject(new Error(explainCliFailure(out, String(stderr ?? ''), error?.message ?? 'the Orca CLI failed')))
      })
    })
}

/**
 * Terminales por la CLI de Orca. La API de plugins abre los agentes sin pestaña a la vista, no les
 * entrega el prompt y solo deja escribir en los terminales del workspace en pantalla; la CLI abre
 * una pestaña visible y escribe en cualquier terminal.
 */
export type TerminalCli = {
  /** Abre una pestaña visible en el workspace de `path` que ejecuta `command`. Devuelve su terminal. */
  open: (path: string, title: string, command: string) => Promise<string>
  /** Escribe `text` y pulsa Enter. */
  send: (terminalId: string, text: string) => Promise<boolean>
  close: (terminalId: string) => Promise<void>
}

export function parseTerminalHandle(result: unknown): string {
  const handle = (result as { terminal?: { handle?: unknown } } | null)?.terminal?.handle
  if (typeof handle !== 'string' || !handle) throw new Error('Orca did not say which terminal it opened.')
  return handle
}

export function createTerminalCli(cli: OrcaCli): TerminalCli {
  return {
    open: async (path, title, command) =>
      parseTerminalHandle(
        await cli(['terminal', 'create', '--worktree', `path:${path}`, '--title', title, '--command', command, '--json'])
      ),
    send: async (terminalId, text) => {
      const result = (await cli(['terminal', 'send', '--terminal', terminalId, '--text', text, '--enter', '--json'])) as {
        send?: { accepted?: boolean }
      } | null
      return result?.send?.accepted !== false
    },
    close: async (terminalId) => {
      await cli(['terminal', 'close', '--terminal', terminalId, '--json'])
    }
  }
}
