// El panel: Start my day y End my day, una tarjeta por proyecto elegido con lo que recibió Claude,
// la lista para elegir proyectos y dos ajustes.
// Sin paso de compilación: Orca quita los tipos y compila el JSX al cargarlo.
import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  Checkbox,
  Collapsible,
  Heading,
  IconButton,
  Input,
  List,
  ListItem,
  plugin,
  Progress as ProgressBar,
  read,
  Row,
  Separator,
  set,
  Spinner,
  Stack,
  Switch,
  Text,
  Textarea,
  update,
  type PanelContext
} from 'orca'
import { dayStatus, describeProgress, liveStep, stepRows, timeOf } from './describe'
import type { PanelState, ProjectRow, Progress as RunProgress } from './protocol'
import { buildTree, folderOf, matchesQuery, sortByRecency, usedAgo } from './tree'

// ——— Estado del panel ———

/** Lo que el worker respondió por última vez; null hasta la primera respuesta. */
const state = atom<PanelState | null>(null)
/** El avance llega por su cuenta, más a menudo que el estado completo. */
const progress = atom<RunProgress | null>(null)
const query = atom('')
const failure = atom<string | null>(null)
/** Si se ve la lista para elegir proyectos; null hasta que la persona la abre o cierra. */
const pickerOpen = atom<boolean | null>(null)
const settingsOpen = atom(false)
/** Los briefs que se están revisando, con lo que se haya cambiado, por proyecto. */
const briefDrafts = atom<Record<string, string>>({})
/** Las instrucciones de más mientras se escriben, antes de guardarlas. */
const extraDraft = atom<string | null>(null)

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function setState(next: PanelState): void {
  set(state, next)
  set(progress, next.progress)
}

/** Pide algo al worker y enseña el estado que devuelve, o el error. */
async function ask(request: () => Promise<PanelState>): Promise<boolean> {
  try {
    setState(await request())
    set(failure, null)
    return true
  } catch (error) {
    set(failure, errorText(error))
    return false
  }
}

const load = () => ask(() => plugin.request('state.get'))

async function reload(): Promise<void> {
  set(query, '')
  await load()
}

async function choose(projectIds: string[], selected: boolean): Promise<void> {
  const ids = new Set(projectIds)
  update(state, (current) =>
    current && {
      ...current,
      projects: current.projects.map((project) => (ids.has(project.id) ? { ...project, selected } : project))
    }
  )
  if (!(await ask(() => plugin.request('selection.set', { projectIds, selected })))) await load()
}

const setReadOnly = (projectId: string, readOnly: boolean) =>
  ask(() => plugin.request('readOnly.set', { projectId, readOnly }))
async function runNow(): Promise<void> {
  // Las tarjetas son donde se ve lo que pasa y donde se revisa el brief.
  set(pickerOpen, false)
  await ask(() => plugin.request('run.start'))
}

/** Los briefs por revisar del último arranque, con lo que se haya cambiado en el panel. */
function reviewTexts(current: PanelState, only?: string): Record<string, string> {
  const drafts = read(briefDrafts)
  const texts: Record<string, string> = {}
  for (const result of current.lastRun?.results ?? []) {
    if (result.agent.kind !== 'review' || (only && result.projectId !== only)) continue
    texts[result.projectId] = drafts[result.projectId] ?? result.prompt ?? ''
  }
  return texts
}

async function sendBriefs(texts: Record<string, string>): Promise<void> {
  if (await ask(() => plugin.request('brief.send', { texts }))) {
    update(briefDrafts, (drafts) => {
      const next = { ...drafts }
      for (const id of Object.keys(texts)) delete next[id]
      return next
    })
  }
}
const wrapNow = () => ask(() => plugin.request('wrap.start'))
const stopNow = () => ask(() => plugin.request('run.stop'))
const answerStartup = (runOnStartup: boolean) => ask(() => plugin.request('startup.answer', { runOnStartup }))
const setRunOnStartup = (runOnStartup: boolean) => ask(() => plugin.request('settings.set', { runOnStartup }))

async function saveExtra(): Promise<void> {
  const extra = read(extraDraft)
  if (extra === null) return
  if (await ask(() => plugin.request('settings.set', { extra }))) set(extraDraft, null)
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(plugin.on('state.changed', (next) => setState(next)))
  ctx.subscriptions.push(plugin.on('progress.changed', (next) => set(progress, next.progress)))
  void load()
}

// ——— Elegir proyectos ———

/**
 * Una sola lista: arriba los elegidos, debajo el resto de más reciente a más antiguo. Cada uno dice
 * en qué carpeta está, así que no hace falta abrir carpetas.
 */
function Picker({ current }: { current: PanelState }) {
  const search = read(query)
  const base = buildTree(current.projects).base
  const now = Date.now()
  const shown = current.projects.filter((project) => matchesQuery(project, search))
  const selected = sortByRecency(shown.filter((project) => project.selected))
  const rest = sortByRecency(shown.filter((project) => !project.selected))
  const item = (project: ProjectRow) => {
    const used = project.lastUsedAt === null ? 'not used in Orca' : `used ${usedAgo(project.lastUsedAt, now)}`
    const folder = folderOf(project.path, base)
    return (
      <Checkbox
        key={project.id}
        label={project.name}
        description={folder ? `${folder} · ${used}` : `${used.charAt(0).toUpperCase()}${used.slice(1)}`}
        checked={project.selected}
        onChange={(checked) => void choose([project.id], checked)}
      />
    )
  }
  return (
    <Stack gap="md">
      <Row gap="xs" align="center">
        <Box grow>
          <Input
            type="search"
            label="Search projects"
            labelHidden
            placeholder="Search projects"
            value={search}
            onChange={(value) => set(query, value)}
          />
        </Box>
        <IconButton icon="refresh" label="Reload projects" variant="ghost" onPress={reload} />
      </Row>
      {selected.length > 0 ? (
        <Stack gap="xs">
          <Text muted size="xs" weight="medium">
            {`SELECTED · ${selected.length}`}
          </Text>
          {selected.map(item)}
        </Stack>
      ) : null}
      <Stack gap="xs">
        <Text muted size="xs" weight="medium">
          {rest.length > 0 ? 'ALL PROJECTS, MOST RECENT FIRST' : search ? 'NO OTHER PROJECT MATCHES' : 'ALL PROJECTS ARE SELECTED'}
        </Text>
        {rest.map(item)}
      </Stack>
    </Stack>
  )
}

// ——— Hoy ———

/** La tarjeta de un proyecto elegido: cómo está, sus pasos, lo que recibió Claude y si es de solo lectura. */
function ProjectCard({ project, current, live }: { project: ProjectRow; current: PanelState; live: RunProgress | null }) {
  const run = current.lastRun
  const result = run?.results.find((item) => item.projectId === project.id)
  const wrapRecord = current.lastWrap && current.lastWrap.finishedAt > (run?.finishedAt ?? 0) ? current.lastWrap : null
  const wrap = wrapRecord?.projects.find((item) => item.projectId === project.id)
  const status = dayStatus({ result, ready: current.ready[project.id], wrap })
  const now = liveStep(live, project.id)
  // El borde se tiñe cuando hay algo que mirar: trabajando, listo o pide algo.
  const border = now ? 'accent' : status.tone === 'neutral' || status.tone === 'warning' ? true : status.tone
  const showSteps = result && !wrap && !now
  return (
    <Box border={border} radius="md" padding="sm" gap="xs" background="card">
      <Row gap="xs" align="center">
        <Box grow>
          <Text weight="semibold" truncate>
            {project.name}
          </Text>
        </Box>
        <Badge tone={now ? 'accent' : status.tone}>{now ? 'Working' : status.label}</Badge>
      </Row>
      {now ? (
        <Text tone="accent" size="sm">
          {now}
        </Text>
      ) : null}
      {wrap && status.summary ? (
        <Text muted size="xs">
          {status.summary}
        </Text>
      ) : null}
      {showSteps ? (
        <List label={`Steps for ${project.name}`}>
          {stepRows(result).map((step) => (
            <ListItem key={step.title} icon={step.icon} title={step.title} description={step.description} />
          ))}
        </List>
      ) : null}
      {result && !now && run ? (
        <Text muted size="xs">
          {`${run.trigger === 'startup' ? 'Started when Orca opened' : 'Started'} ${timeOf(run.startedAt, Date.now())}`}
        </Text>
      ) : null}
      {result?.agent.kind === 'review' ? (
        <Stack gap="xs">
          <Textarea
            label="Brief for Claude"
            rows={8}
            maxLength={4000}
            value={read(briefDrafts)[project.id] ?? result.prompt ?? ''}
            onChange={(value) => update(briefDrafts, (drafts) => ({ ...drafts, [project.id]: value }))}
          />
          <Row gap="xs">
            <Button size="sm" icon="play" onPress={() => void sendBriefs(reviewTexts(current, project.id))}>
              Send to Claude
            </Button>
          </Row>
        </Stack>
      ) : result?.prompt ? (
        <Collapsible title="What Claude got" description="The exact brief, as sent">
          <Text size="xs">{result.prompt}</Text>
        </Collapsible>
      ) : current.preview[project.id] ? (
        <Collapsible title="What Claude will get" description="The brief for Start my day; git fills in the bracket">
          <Text size="xs">{current.preview[project.id]}</Text>
        </Collapsible>
      ) : project.readOnly ? (
        <Text muted size="xs">
          Read-only: Claude opens with no brief.
        </Text>
      ) : null}
      <Switch
        label="Read-only: pull and open Claude, no brief"
        checked={project.readOnly}
        onChange={(checked) => void setReadOnly(project.id, checked)}
      />
    </Box>
  )
}

function Today({ current, live }: { current: PanelState; live: RunProgress | null }) {
  const selected = sortByRecency(current.projects.filter((project) => project.selected))
  const reviewing = Object.keys(reviewTexts(current)).length > 0
  // Con briefs por revisar, las tarjetas se ven siempre: ahí está el brief.
  const open = !reviewing && (read(pickerOpen) ?? selected.length === 0)
  return (
    <Stack gap="md">
      <Row justify="between" align="center">
        <Text weight="semibold">{selected.length > 0 ? `Your projects · ${selected.length}` : 'Your projects'}</Text>
        <Button size="sm" variant="ghost" icon={open ? 'check' : 'edit'} disabled={reviewing} onPress={() => set(pickerOpen, !open)}>
          {open ? 'Done' : 'Choose projects'}
        </Button>
      </Row>
      {open ? <Picker current={current} /> : selected.map((project) => <ProjectCard key={project.id} project={project} current={current} live={live} />)}
    </Stack>
  )
}

function Settings({ current }: { current: PanelState }) {
  const draft = read(extraDraft)
  const extra = draft ?? current.extra
  return (
    <Stack gap="md">
      <Switch label="Start my day when Orca opens" checked={current.runOnStartup} onChange={(checked) => void setRunOnStartup(checked)} />
      <Stack gap="xs">
        <Textarea
          label="Extra instructions for every brief"
          placeholder="For example: use pnpm, not npm."
          rows={4}
          maxLength={4000}
          value={extra}
          onChange={(value) => set(extraDraft, value)}
          onSubmit={() => void saveExtra()}
        />
        <Row gap="xs">
          <Button size="sm" disabled={draft === null || draft === current.extra} onPress={saveExtra}>
            Save
          </Button>
        </Row>
      </Stack>
    </Stack>
  )
}

/** Primera vez: arrancar al abrir Orca, o solo a mano. */
function StartupQuestion() {
  return (
    <Callout tone="accent" title="Start my day when Orca opens?">
      <Stack gap="sm">
        <Text size="sm">You can change it later in Settings.</Text>
        <Row gap="xs" wrap>
          <Button size="sm" onPress={() => void answerStartup(true)}>
            When Orca opens
          </Button>
          <Button size="sm" variant="outline" onPress={() => void answerStartup(false)}>
            Only by hand
          </Button>
        </Row>
      </Stack>
    </Callout>
  )
}

/** La barra de avance: lo que hace cada proyecto se ve en su tarjeta. */
function ProgressView({ value }: { value: RunProgress }) {
  const shown = describeProgress(value)
  return <ProgressBar label={shown.title} value={shown.percent} />
}

// ——— Panel ———

export default function Panel() {
  const current = read(state)
  const error = read(failure)
  if (!current) {
    return (
      <Stack gap="md">
        <Heading>Monstruito</Heading>
        {error ? (
          <Callout tone="danger" title="Could not load the projects">
            {error}
          </Callout>
        ) : (
          <Spinner label="Loading projects" />
        )}
      </Stack>
    )
  }

  const selectedCount = current.projects.filter((project) => project.selected).length
  const live = read(progress)
  const busy = current.running || current.wrapping || live !== null
  const showSettings = read(settingsOpen)

  return (
    <Stack gap="md">
      <Row justify="between" align="center">
        <Heading>Monstruito</Heading>
        <IconButton
          icon="settings"
          label="Settings"
          variant={showSettings ? 'solid' : 'ghost'}
          tone={showSettings ? 'accent' : 'neutral'}
          onPress={() => update(settingsOpen, (isOpen) => !isOpen)}
        />
      </Row>
      {error ? <Callout tone="danger">{error}</Callout> : null}
      {current.askStartup ? <StartupQuestion /> : null}
      <Stack gap="xs">
        <Row gap="xs" align="center" wrap>
          <Button icon="play" disabled={busy || selectedCount === 0} onPress={runNow}>
            Start my day
          </Button>
          <Button icon="flag" variant="outline" disabled={busy || selectedCount === 0} onPress={wrapNow}>
            End my day
          </Button>
          {busy ? (
            <Button icon="stop" variant="ghost" tone="danger" disabled={live?.stopping === true} onPress={stopNow}>
              Stop
            </Button>
          ) : null}
        </Row>
        <Text muted size="sm">
          {selectedCount === 0
            ? 'Choose the projects you work on.'
            : 'Start my day pulls, installs and asks Claude to get each project ready. End my day shows unsaved work and closes Claude where it is idle.'}
        </Text>
      </Stack>
      {live ? <ProgressView value={live} /> : null}
      {!busy && Object.keys(reviewTexts(current)).length > 0 ? (
        <Callout tone="accent" title="Review the briefs">
          <Stack gap="sm">
            <Text size="sm">Git and the installs are done. Read each brief below, change it if you want, then send it.</Text>
            <Row>
              <Button size="sm" icon="play" onPress={() => void sendBriefs(reviewTexts(current))}>
                {`Send all (${Object.keys(reviewTexts(current)).length})`}
              </Button>
            </Row>
          </Stack>
        </Callout>
      ) : null}
      <Separator />
      {showSettings ? <Settings current={current} /> : <Today current={current} live={live} />}
    </Stack>
  )
}
