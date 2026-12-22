/* Masthead + multi-server session tab bar. */

import { Command, Maximize2, Moon, Plus, Settings2, Sun, X } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Heartbeat, StatusLamp } from '@/components/signal'
import { useApp } from '@/features/session/app-context'
import { isSidePanel, openFullPage } from '@/extension/runtime'
import { useTheme } from '@/hooks/use-theme'
import { APP_VERSION } from '@/lib/mcp-client'
import { cn } from '@/lib/utils'

export function Header() {
  const app = useApp()
  const { theme, toggleTheme } = useTheme()
  const session = app.active
  const anyConnected = app.sessions.some((s) => s.status === 'connected')

  return (
    <header className="masthead-glow border-b">
      <div className="mx-auto w-full max-w-6xl px-4 pt-4 sm:px-6">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-3">
            <span
              aria-hidden="true"
              className="border-signal-line bg-signal-dim flex size-10 items-center justify-center rounded-lg border"
            >
              <svg viewBox="0 0 32 32" className="size-6">
                <path
                  d="M3 16h6l3-8 4 16 3-8h10"
                  fill="none"
                  stroke="var(--signal)"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </span>
            <div>
              <h1 className="text-lg leading-tight font-semibold tracking-tight">
                MCP Inspector
              </h1>
              <p className="text-muted-foreground text-xs">v{APP_VERSION} · Postman for MCP servers</p>
            </div>
          </div>

          <Badge
            variant="outline"
            className={cn(
              'ml-1 gap-2 rounded-full px-3 py-1 font-normal',
              session.status === 'connected' && 'border-signal-line text-signal',
              session.status === 'connecting' && 'border-amber-signal/50 text-amber-signal',
            )}
            role="status"
          >
            <StatusLamp status={session.status} />
            <span className="max-w-56 truncate sm:max-w-none">{session.statusLabel}</span>
          </Badge>

          <div className="ml-auto flex items-center gap-1.5">
            {app.environments.length > 0 && (
              <Select
                value={app.activeEnvironment?.id || 'none'}
                onValueChange={(v) => app.setActiveEnvironmentId(v === 'none' ? '' : v)}
              >
                <SelectTrigger aria-label="Active environment" className="h-9 w-36">
                  <SelectValue placeholder="Environment" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">No environment</SelectItem>
                  {app.environments.map((e) => (
                    <SelectItem key={e.id} value={e.id}>
                      {e.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            {isSidePanel && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label="Open full page"
                    onClick={openFullPage}
                  >
                    <Maximize2 />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Open full page</TooltipContent>
              </Tooltip>
            )}
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label="Command palette (Ctrl+K)"
                  onClick={() => app.setPaletteOpen(true)}
                >
                  <Command />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Command palette (Ctrl/⌘ K)</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label="Settings"
                  onClick={() => app.setSettingsOpen(true)}
                >
                  <Settings2 />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Environments, headers, roots</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
                  onClick={toggleTheme}
                >
                  {theme === 'dark' ? <Sun /> : <Moon />}
                </Button>
              </TooltipTrigger>
              <TooltipContent>{theme === 'dark' ? 'Light theme' : 'Dark theme'}</TooltipContent>
            </Tooltip>
          </div>
        </div>

        <Heartbeat connected={anyConnected} className="mt-2" />
        <SessionTabs />
      </div>
    </header>
  )
}

function SessionTabs() {
  const app = useApp()
  return (
    <div className="flex items-end gap-1 overflow-x-auto pt-1" role="tablist" aria-label="Server sessions">
      {app.sessions.map((s) => {
        const active = s.id === app.activeId
        return (
          <div
            key={s.id}
            className={cn(
              'group flex shrink-0 items-center gap-2 rounded-t-lg border border-b-0 px-3 py-2 text-sm transition-colors',
              active
                ? 'bg-background text-foreground'
                : 'text-muted-foreground hover:text-foreground border-transparent',
            )}
          >
            <button
              type="button"
              role="tab"
              aria-selected={active}
              className="flex items-center gap-2"
              onClick={() => app.activateSession(s.id)}
            >
              <StatusLamp status={s.status} />
              <span className="max-w-40 truncate">{s.label}</span>
            </button>
            {app.sessions.length > 1 && (
              <button
                type="button"
                aria-label={`Close session ${s.label}`}
                className="text-muted-foreground hover:text-destructive rounded p-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus:opacity-100"
                onClick={() => app.closeSession(s.id)}
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>
        )
      })}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="text-muted-foreground mb-1 shrink-0"
        onClick={() => app.addSession()}
      >
        <Plus /> New server
      </Button>
    </div>
  )
}
