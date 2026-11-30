// The page's top-level views. Kept free of JSX so node can
// test it directly.

// The nav row: Insights, Specs, Graph, In flight, Needs you, Activity,
// Settings. Insights is the page's home. In flight's key is 'delivery' and
// Specs' is 'plans'.
export const TABS = [
  { key: 'insights', label: 'Insights' },
  { key: 'plans', label: 'Specs' },
  { key: 'graph', label: 'Graph' },
  { key: 'delivery', label: 'In flight' },
  { key: 'waiting', label: 'Needs you' },
  { key: 'activity', label: 'Activity' },
  { key: 'settings', label: 'Settings' },
] as const

export type NavTab = (typeof TABS)[number]['key']
export type Tab = NavTab

// The sub-pages of a nav section that has them. Settings' own list is
// SETTINGS_TABS (SettingsView.tsx). Each is a page of its own, shown by the
// left nav, never by a tab bar in the content.
export type WaitingSection = 'decisions'
export const WAITING_SECTIONS: { key: WaitingSection; title: string; line: string }[] = [
  { key: 'decisions', title: 'Decisions', line: 'A worker handed work back, a spec or issue was edited by hand, or a task needs your choice.' },
]
// In flight's sub-pages: the live sessions (with claims and integration
// branches), and the lanes (this machine's lanes and the task board). The
// address keeps the pick as ?flight=.
export type FlightSection = 'sessions' | 'lanes'
export const FLIGHT_SECTIONS: { key: FlightSection; title: string }[] = [
  { key: 'sessions', title: 'Sessions' },
  { key: 'lanes', title: 'Lanes' },
]
export const FLIGHT_KEYS: readonly FlightSection[] = FLIGHT_SECTIONS.map((x) => x.key)

export const tabLabel = (key: Tab) => TABS.find((t) => t.key === key)?.label ?? key
