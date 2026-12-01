// Settings > Models: the one roles table (R98.6), each role's harness,
// model and, for the worker, agent. Saved as `roles` in
// .avoozl.json (src/app/agents/role-table.ts); a save drops the older `models`,
// `harnesses` and Delivery agent and model keys. Issue Radar crews pick
// their own model. Free of JSX so node can test it.
import type { AppApi } from '@kirocrew/app-sdk'
import { COMMAND_PATH } from './workspace-api.ts'

// Every role, in page order. `agent` marks the roles whose agent is picked
// here too, `model` the roles whose model is, and `fallback` the one role
// with a fallback harness after a quota limit.
export const ROLES = [
  { key: 'worker', label: 'Worker', line: 'Codes each ready task. A task’s manifest may pin another.', agent: true, model: true, fallback: true },
  { key: 'checkDecide', label: 'Check decide', line: 'Answers whether a plugin check is needed for a task.', agent: false, model: true, fallback: false },
  // These pick only a harness and run on its agent's own model.
  { key: 'reviewer', label: 'Reviewer', line: 'Reads each task’s head and tries to find what is wrong with it.', agent: false, model: false, fallback: false },
  { key: 'responder', label: 'Responder', line: 'Answers a labeled GitHub issue or discussion.', agent: false, model: false, fallback: false },
  { key: 'assist', label: 'Assistant', line: 'Answers from the page’s Open chat buttons when Kiro Crew is not running. Read-only.', agent: false, model: false, fallback: false },
  { key: 'retro', label: 'Retro', line: 'Runs the retros Avoozl starts on a slow pace and every few landed tasks. Proposes only.', agent: false, model: false, fallback: false },
] as const
export type Role = (typeof ROLES)[number]['key']
export interface RoleRow {
  harness?: string
  agent?: string
  model?: string
  // The worker's harness after a quota limit.
  fallback?: string
}
export type RoleTable = Partial<Record<Role, RoleRow>>
// What each role may do to files: the worker writes code; the others only
// read.
export const ROLE_ACCESS: Record<Role, 'write' | 'read'> = {
  worker: 'write',
  checkDecide: 'read',
  reviewer: 'read',
  responder: 'read',
  assist: 'read',
  retro: 'read',
}
// The Kiro Crew chat; any other harness is a supervisor child.
export const KIROCREW_HARNESS = 'kirocrew'
// The agent each agent role opens on when none is picked.
export const DEFAULT_AGENTS: Partial<Record<Role, string>> = { worker: 'kirocrew-worker' }
const AGENT = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/

export interface HarnessDefinition {
  name: string
  approved: boolean
  // The file was approved once and its bytes differ now.
  changed?: boolean
  // The file sets `model`, so a session can name one.
  model?: boolean
  // Why it cannot run a read-only role (it names no resultAllow), or null.
  readRoles?: string | null
  // Why it cannot start on this machine's server (program missing, or its sign-in check failed), or null.
  startProblem?: string | null
  // The file names a sign-in check, and its last answer at this hash, or null when none ran.
  probes?: boolean
  probe?: { ok: boolean; message: string | null; at: string } | null
  // The role classes a live proof ran it in.
  proved?: ('read' | 'write')[]
}

export interface ModelSettings {
  filename: string
  exists: boolean
  hash: string
  roles: RoleTable
  // This machine's harness definition files.
  harnessDefinitions?: HarnessDefinition[]
}

// The form back to `roles`: auto and blank fields, then empty rows, are
// left out, so each role's default applies.
export function toRoles(form: RoleTable): RoleTable {
  const table: RoleTable = {}
  for (const [role, row] of Object.entries(form) as [Role, RoleRow][]) {
    const kept = Object.fromEntries(
      Object.entries(row ?? {})
        .map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v])
        .filter(([, v]) => v && v !== 'auto'),
    ) as RoleRow
    if (Object.keys(kept).length) table[role] = kept
  }
  return table
}

// The harness choices: the repository's default, the Kiro Crew chat, then this
// machine's definitions. A saved name with no file here still shows.
// A definition that cannot run a read-only role is not offered for one.
export function harnessOptions(definitions: HarnessDefinition[], current: string, access: 'read' | 'write' = 'write', host?: string) {
  const options = [
    { value: 'auto', label: 'auto (repository default)' },
    { value: KIROCREW_HARNESS, label: host === 'standalone' ? 'Kiro Crew chat (Needs Kiro Crew)' : 'Kiro Crew chat' },
    ...definitions
      .filter((d) => d.name !== KIROCREW_HARNESS && d.name !== 'auto')
      .filter((d) => access === 'write' || !d.readRoles || d.name === current)
      .map((d) => ({ value: d.name, label: d.approved ? d.name : `${d.name} (not approved)` })),
  ]
  if (current && !options.some((o) => o.value === current)) options.push({ value: current, label: `${current} (not on this machine)` })
  return options
}

// The fallback choices: none, then the same harnesses a write role may pick.
// Avoozl refuses one that would loosen the worker's sandbox when it is needed.
export function fallbackOptions(definitions: HarnessDefinition[], current: string, host?: string) {
  return [{ value: 'auto', label: 'none' }, ...harnessOptions(definitions, current, 'write', host).slice(1)]
}

export function modelsClient(api: AppApi) {
  const run = <T>(workspaceId: string, operation: string, input: Record<string, unknown> = {}) =>
    api.post<{ result: T }>(COMMAND_PATH, { operation, input, workspaceId }).then((reply) => reply.result)
  return {
    get: (workspaceId: string) => run<ModelSettings>(workspaceId, 'models.settings.get'),
    save: (workspaceId: string, roles: RoleTable, expectedHash: string) => run<ModelSettings>(workspaceId, 'models.settings.update', { roles: toRoles(roles), expectedHash }),
    approveHarness: (workspaceId: string, name: string) => run<{ name: string; path: string; hash: string }>(workspaceId, 'harness.approve', { name }),
    probeHarness: (workspaceId: string, name: string) => run<{ name: string; ok: boolean; message: string | null }>(workspaceId, 'harness.probe', { name }),
    list: () => api.get<unknown>('/api/models').then(parseModels),
  }
}

const isSet = (value?: string) => Boolean(value?.trim()) && value !== 'auto'

// A role runs on the default until a harness, agent, model or fallback is set for it here.
export function roleIsSet(role: Role, form: RoleTable): boolean {
  const row = form[role] ?? {}
  return isSet(row.harness) || isSet(row.agent) || isSet(row.model) || isSet(row.fallback)
}

// Whether a harness can take a model: auto, the Kiro Crew chat and any
// harness that is not on this machine are given the benefit of the doubt.
export function harnessTakesModel(harness: string | undefined, definitions: HarnessDefinition[]): boolean {
  if (!isSet(harness) || harness === KIROCREW_HARNESS) return true
  const found = definitions.find((d) => d.name === harness)
  return found ? Boolean(found.model) : true
}

// Why a role's choice cannot be saved, or null.
export function roleProblem(role: Role, form: RoleTable, definitions: HarnessDefinition[]): string | null {
  const row = form[role] ?? {}
  const agent = row.agent?.trim()
  if (agent && !AGENT.test(agent)) return 'The agent is an agent name: letters, digits, . _ : or -.'
  if (isSet(row.model) && !harnessTakesModel(row.harness, definitions)) return `${row.harness} takes no model. Set the model to auto.`
  const picked = definitions.find((d) => d.name === row.harness)
  if (ROLE_ACCESS[role] === 'read' && picked?.readRoles) return picked.readRoles
  return null
}

// What a definition's list entry says about its proofs, per role class.
export function provedLine(d: HarnessDefinition): string {
  const proved = d.proved ?? []
  return (['read', 'write'] as const).map((c) => `${c}: ${proved.includes(c) ? 'proved' : 'not proved'}`).join(', ')
}

// What a definition's list entry says about its sign-in check. A failed
// check shows as its start problem instead.
export function probeLine(d: HarnessDefinition): string | null {
  if (!d.probes || !d.approved) return null
  if (!d.probe) return 'Sign-in not checked yet.'
  return d.probe.ok ? `Sign-in checked ${d.probe.at.slice(0, 10)}.` : null
}

// The approval badge.
export function approvalLabel(d: HarnessDefinition): string {
  return d.approved ? 'hash approved' : d.changed ? 'changed since approval' : 'not approved'
}

// What the approval badge means, for its info tooltip.
export function approvalTip(d: HarnessDefinition): string {
  if (d.approved) return 'You approved this exact file. If it changes outside Avoozl, it won’t start until you approve it again.'
  if (d.changed) return 'This file changed after you approved it. It won’t start until you approve it again.'
  return 'You have not approved this file yet. It won’t start until you approve it.'
}

// What the proved line means, for its info tooltip.
export const PROVED_TIP =
  'The harness file says its sandbox was tested for read-only roles (reviewer) and editing roles (worker). This comes from the file, not a test run on this computer.'

// Kiro Crew's /api/models answer, in any of the shapes its backends give:
// a list, or {models: [...]}, of names or {model_name|id|model_id, display_name|name}.
function parseModels(body: unknown): { value: string; label: string }[] {
  const list = Array.isArray(body) ? body : Array.isArray((body as { models?: unknown })?.models) ? (body as { models: unknown[] }).models : []
  const out: { value: string; label: string }[] = []
  for (const entry of list) {
    const row = entry as Record<string, unknown>
    const value = typeof entry === 'string' ? entry : String(row?.model_name ?? row?.model_id ?? row?.id ?? '')
    if (!value || value === 'auto' || out.some((o) => o.value === value)) continue
    const label = typeof entry === 'string' ? entry : String(row?.display_name ?? row?.name ?? value)
    out.push({ value, label })
  }
  return out
}

// The model choices for a picker: auto first, then Kiro Crew's, and a saved
// value Kiro Crew no longer offers, kept and marked.
export function modelOptions(models: { value: string; label: string }[], current: string) {
  const options = [{ value: 'auto', label: 'auto (Kiro Crew picks)' }, ...models]
  if (current && !options.some((o) => o.value === current)) options.push({ value: current, label: `${current} (not offered now)` })
  return options
}
