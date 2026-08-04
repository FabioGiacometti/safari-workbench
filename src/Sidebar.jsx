import { SECTIONS, GROUPS, sectionMeta } from './nav-config.js'

// ---------------------------------------------------------------------------
// Sidebar — persistent left-hand navigation.
//
// Pure presentational component: receives the active section id and a
// navigate callback, renders top-level items and grouped items, and shows
// operator identity + sign-out. No fetching, no section-specific logic.
// ---------------------------------------------------------------------------

function NavItem({ label, active, onClick, indent, testId }) {
  return (
    <button
      onClick={onClick}
      data-testid={testId}
      aria-current={active ? 'page' : undefined}
      className={[
        'w-full text-left px-3 py-1.5 rounded text-sm transition-colors',
        indent ? 'pl-6' : '',
        active
          ? 'bg-gray-900 text-white font-medium'
          : 'text-gray-600 hover:bg-gray-100',
      ].join(' ')}
    >
      {label}
    </button>
  )
}

export default function Sidebar({ activeSection, onNavigate, session, onSignOut, collapsed, onToggleCollapsed }) {
  const topLevelSections = SECTIONS.filter(s => s.topLevel)

  return (
    <div
      className={[
        'flex flex-col border-r border-gray-200 bg-white flex-shrink-0 h-full overflow-hidden',
        collapsed ? 'w-14' : 'w-56',
        'transition-all',
      ].join(' ')}
      data-testid="sidebar"
    >
      <div className="flex items-center gap-2 px-3 py-3 border-b border-gray-200 flex-shrink-0">
        {!collapsed && <span className="text-sm font-bold text-gray-900 truncate">Safari Workbench</span>}
        <button
          onClick={onToggleCollapsed}
          className="ml-auto text-gray-400 hover:text-gray-700 text-xs px-1"
          title={collapsed ? 'Expandir menú' : 'Contraer menú'}
          data-testid="sidebar-toggle"
        >
          {collapsed ? '»' : '«'}
        </button>
      </div>

      <nav className="flex-1 overflow-y-auto px-2 py-3 space-y-3">
        {/* Top-level, ungrouped sections (Dashboard, Events) */}
        <div className="space-y-0.5">
          {topLevelSections.map(s => (
            <NavItem
              key={s.id}
              label={collapsed ? s.label.slice(0, 1) : s.label}
              active={activeSection === s.id}
              onClick={() => onNavigate(s.id)}
              testId={`nav-${s.id}`}
            />
          ))}
        </div>

        {/* Grouped sections (Venues, Calidad de datos) */}
        {GROUPS.map(g => (
          <div key={g.id}>
            {!collapsed && (
              <p className="px-3 text-[10px] uppercase tracking-widest text-gray-400 font-semibold mb-1">
                {g.label}
              </p>
            )}
            <div className="space-y-0.5">
              {g.items.map(itemId => {
                const meta = sectionMeta(itemId)
                if (!meta) return null
                return (
                  <NavItem
                    key={itemId}
                    label={collapsed ? meta.label.slice(0, 1) : meta.label}
                    active={activeSection === itemId}
                    onClick={() => onNavigate(itemId)}
                    indent={!collapsed}
                    testId={`nav-${itemId}`}
                  />
                )
              })}
            </div>
          </div>
        ))}
      </nav>

      <div className="border-t border-gray-200 px-3 py-3 flex-shrink-0">
        {!collapsed && session?.user?.email && (
          <p className="text-xs text-gray-400 truncate mb-1" title={session.user.email}>
            {session.user.email}
          </p>
        )}
        {onSignOut && (
          <button
            onClick={onSignOut}
            className="text-xs text-gray-400 hover:text-gray-700"
            data-testid="sign-out"
          >
            {collapsed ? '⏻' : 'Cerrar sesión'}
          </button>
        )}
      </div>
    </div>
  )
}
