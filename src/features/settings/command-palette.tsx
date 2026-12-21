/* Command palette (Ctrl/Cmd+K): jump to tools/resources/prompts,
 * connect/disconnect, theme, tabs, settings. */

import { useEffect } from 'react'
import {
  FileText,
  History,
  ListTree,
  MessageSquareText,
  Moon,
  Play,
  Plug,
  PlugZap,
  Save,
  Settings2,
  Sun,
  TerminalSquare,
  Wrench,
} from 'lucide-react'
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from '@/components/ui/command'
import { useApp } from '@/features/session/app-context'
import { sessionLists } from '@/features/session/session-state'
import { useTheme } from '@/hooks/use-theme'

export function CommandPalette() {
  const app = useApp()
  const { theme, toggleTheme } = useTheme()
  const session = app.active
  const { tools, resources, prompts } = sessionLists(session)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        app.setPaletteOpen(!app.paletteOpen)
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [app])

  const run = (fn: () => void) => {
    app.setPaletteOpen(false)
    fn()
  }

  return (
    <CommandDialog
      open={app.paletteOpen}
      onOpenChange={app.setPaletteOpen}
      title="Command palette"
      description="Jump to a tool, resource or prompt, or run an action"
    >
      <CommandInput placeholder="Type a tool, resource, prompt or action…" />
      <CommandList>
        <CommandEmpty>No results.</CommandEmpty>

        <CommandGroup heading="Actions">
          {session.status === 'connected' ? (
            <CommandItem onSelect={() => run(() => app.disconnect(session.id))}>
              <PlugZap /> Disconnect {session.label}
            </CommandItem>
          ) : (
            <CommandItem onSelect={() => run(() => void app.connect(session.id))}>
              <Plug /> Connect
            </CommandItem>
          )}
          <CommandItem
            onSelect={() => run(() => void app.connect(session.id, { transport: 'demo' }))}
          >
            <Play /> Connect to demo server
          </CommandItem>
          <CommandItem onSelect={() => run(toggleTheme)}>
            {theme === 'dark' ? <Sun /> : <Moon />}
            Switch to {theme === 'dark' ? 'light' : 'dark'} theme
          </CommandItem>
          <CommandItem onSelect={() => run(() => app.setSettingsOpen(true))}>
            <Settings2 /> Open settings (environments, headers, roots)
          </CommandItem>
        </CommandGroup>

        <CommandSeparator />
        <CommandGroup heading="Go to">
          <CommandItem onSelect={() => run(() => app.setActiveTab('history'))}>
            <History /> History
          </CommandItem>
          <CommandItem onSelect={() => run(() => app.setActiveTab('saved'))}>
            <Save /> Saved calls &amp; bookmarks
          </CommandItem>
          <CommandItem onSelect={() => run(() => app.setActiveTab('log'))}>
            <ListTree /> JSON-RPC log
          </CommandItem>
          <CommandItem onSelect={() => run(() => app.setActiveTab('console'))}>
            <TerminalSquare /> Raw JSON-RPC console
          </CommandItem>
        </CommandGroup>

        {tools.length > 0 && (
          <>
            <CommandSeparator />
            <CommandGroup heading="Tools">
              {tools.map((t) => (
                <CommandItem
                  key={t.name}
                  value={`tool ${t.name} ${t.description || ''}`}
                  onSelect={() =>
                    run(() =>
                      app.patchSession(session.id, { activeTab: 'tools', selectedTool: t.name }),
                    )
                  }
                >
                  <Wrench />
                  <span className="font-mono">{t.name}</span>
                  {t.description && (
                    <span className="text-muted-foreground truncate">{t.description}</span>
                  )}
                </CommandItem>
              ))}
            </CommandGroup>
          </>
        )}

        {resources.length > 0 && (
          <>
            <CommandSeparator />
            <CommandGroup heading="Resources">
              {resources.map((r) => (
                <CommandItem
                  key={r.uri}
                  value={`resource ${r.uri} ${r.name || ''}`}
                  onSelect={() =>
                    run(() =>
                      app.patchSession(session.id, {
                        activeTab: 'resources',
                        selectedResource: r.uri,
                      }),
                    )
                  }
                >
                  <FileText />
                  <span className="font-mono">{r.name || r.uri}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </>
        )}

        {prompts.length > 0 && (
          <>
            <CommandSeparator />
            <CommandGroup heading="Prompts">
              {prompts.map((p) => (
                <CommandItem
                  key={p.name}
                  value={`prompt ${p.name} ${p.description || ''}`}
                  onSelect={() =>
                    run(() =>
                      app.patchSession(session.id, {
                        activeTab: 'prompts',
                        selectedPrompt: p.name,
                      }),
                    )
                  }
                >
                  <MessageSquareText />
                  <span className="font-mono">{p.name}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </>
        )}
      </CommandList>
    </CommandDialog>
  )
}
