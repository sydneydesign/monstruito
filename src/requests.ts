// Lee, sin tocarla, la lista del plugin Requests (~/.requests/requests.json): lo que sigue abierto
// en cada proyecto va en el brief, para que Claude sepa cuál es el siguiente trabajo.
import os from 'node:os'
import path from 'node:path'
import type { ReadText } from './deps'

/** El archivo de Requests: el mismo que usa ese plugin. */
export function requestsFile(env: Record<string, string | undefined> = process.env): string {
  return env.REQUESTS_FILE || path.join(os.homedir(), '.requests', 'requests.json')
}

export type OpenRequest = { id: string; title: string; status: 'need' | 'run' | 'queue' }

const STATUS_ORDER: OpenRequest['status'][] = ['need', 'run', 'queue']
const key = (value: unknown) => (typeof value === 'string' ? value.trim().toLowerCase() : '')

/** Lo que sigue abierto en Requests para un proyecto (por su nombre): primero lo que espera por ti. */
export async function openRequests(read: ReadText, file: string, projectName: string): Promise<OpenRequest[]> {
  const text = await read(file)
  if (!text) return []
  let data: { threads?: unknown; items?: unknown }
  try {
    data = JSON.parse(text)
  } catch {
    return []
  }
  if (!Array.isArray(data?.threads) || !Array.isArray(data?.items)) return []
  const threads = new Set(
    data.threads
      .filter((thread) => key((thread as { project?: unknown })?.project) === key(projectName))
      .map((thread) => (thread as { id?: unknown }).id)
  )
  return data.items
    .flatMap((raw): OpenRequest[] => {
      const item = raw as { id?: unknown; thread?: unknown; title?: unknown; status?: unknown }
      const status = item?.status
      if (!threads.has(item?.thread) || typeof item.id !== 'string' || typeof item.title !== 'string') return []
      if (status !== 'need' && status !== 'run' && status !== 'queue') return []
      return [{ id: item.id, title: item.title.slice(0, 140), status }]
    })
    .sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status))
    .slice(0, 5)
}
