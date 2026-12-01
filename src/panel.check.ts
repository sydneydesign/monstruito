// `orca plugin check` dibuja el panel una vez por escenario, con el worker sobre un Orca de
// mentira. "Start my day when Orca opens" va apagado para que el worker no lance git de verdad.
import { defineCheck } from 'orca/testing'

const projects = {
  projects: [
    { id: 'p1', name: 'api', kind: 'git', hostId: 'local', path: 'D:/Proyectos/Empresa/api' },
    { id: 'p2', name: 'web', kind: 'git', hostId: 'local', path: 'D:/Proyectos/Empresa/web' },
    { id: 'p3', name: 'blog', kind: 'git', hostId: 'local', path: 'D:/Proyectos/Astro/blog' },
    { id: 'p4', name: 'tienda', kind: 'git', hostId: 'local', path: 'D:/Proyectos/Astro/tienda' },
    { id: 'p5', name: 'apuntes', kind: 'folder', hostId: 'local', path: 'D:/Proyectos/apuntes' }
  ],
  truncated: false
}

const workspace = (projectId: string, path: string, lastActivityAt: number | null) => ({
  id: `${projectId}::${path}`,
  kind: 'worktree',
  name: 'main',
  projectId,
  path,
  branch: 'main',
  hostId: 'local',
  status: { state: 'inactive', unread: false, terminalCount: 1, lastActivityAt }
})

const workspaces = {
  workspaces: [
    workspace('p1', 'D:/Proyectos/Empresa/api', Date.now() - 60 * 60 * 1000),
    workspace('p2', 'D:/Proyectos/Empresa/web', null),
    workspace('p3', 'D:/Proyectos/Astro/blog', Date.now() - 3 * 24 * 60 * 60 * 1000),
    workspace('p4', 'D:/Proyectos/Astro/tienda', null),
    workspace('p5', 'D:/Proyectos/apuntes', Date.now() - 26 * 60 * 60 * 1000)
  ],
  truncated: false
}

const results = {
  'project.list': projects,
  'workspace.list': workspaces,
  'agents.list': { agents: [] },
  'statusBar.update': { ok: true }
}

export default defineCheck({
  vacio: {
    settings: { runOnStartup: false },
    results
  },
  conArranque: {
    settings: { runOnStartup: false },
    results,
    storage: {
      startupAsked: true,
      chosen: ['p1', 'p2', 'p3'],
      readOnly: ['p3'],
      run: {
        trigger: 'manual',
        startedAt: Date.now() - 2 * 60 * 60 * 1000 - 90_000,
        finishedAt: Date.now() - 2 * 60 * 60 * 1000,
        missing: [],
        results: [
          {
            projectId: 'p1',
            name: 'api',
            path: 'D:/Proyectos/Empresa/api',
            readOnly: false,
            git: { kind: 'updated', upstream: 'origin/main', count: 2, commits: ['a1 Uno', 'b2 Dos'] },
            agent: { kind: 'launched', brief: true },
            deps: [{ command: 'npm install', kind: 'ok' }],
            brief: { sentAt: Date.now() - 2 * 60 * 60 * 1000 },
            prompt:
              'Monstruito just prepared api on main: I pulled 2 new commits from origin/main. Nothing failed. Get this project ready for me to pick up the next item, then stop and wait for me.'
          },
          {
            projectId: 'p2',
            name: 'web',
            path: 'D:/Proyectos/Empresa/web',
            readOnly: false,
            git: { kind: 'failed', step: 'merge', message: 'fatal: Not possible to fast-forward, aborting.' },
            agent: { kind: 'already-open' },
            deps: []
          },
          {
            projectId: 'p3',
            name: 'blog',
            path: 'D:/Proyectos/Astro/blog',
            readOnly: true,
            git: { kind: 'up-to-date', upstream: 'origin/develop' },
            agent: { kind: 'launched', brief: false },
            deps: []
          }
        ]
      }
    }
  }
})
