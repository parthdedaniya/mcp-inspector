/* MCP Inspector v2 — React + TypeScript + shadcn/ui.
 *
 * Layout: masthead (Signal heartbeat, session tabs) → connect panel →
 * server info → workspace tabs (tools / resources / prompts / console /
 * history / saved / log). Multiple simultaneous server sessions, each
 * preserving its own lists, selection and log.
 */

import {
  FileText,
  History,
  ListTree,
  MessageSquareText,
  Save,
  TerminalSquare,
  Wrench,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent } from '@/components/ui/card'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { TooltipProvider } from '@/components/ui/tooltip'
import { Toaster } from '@/components/ui/sonner'
import { ConnectPanel } from '@/features/connect/connect-panel'
import { Hero, ServerInfoCard } from '@/features/connect/hero'
import { ConsolePanel } from '@/features/console/console-panel'
import { HistoryPanel } from '@/features/history/history-panel'
import { LogPanel } from '@/features/log/log-panel'
import { PromptsPanel } from '@/features/prompts/prompts-panel'
import { ResourcesPanel } from '@/features/resources/resources-panel'
import { SavedPanel } from '@/features/saved/saved-panel'
import { CapabilitiesDialog } from '@/features/settings/capabilities-dialog'
import { CommandPalette } from '@/features/settings/command-palette'
import { ServerRequestDialogs } from '@/features/settings/server-request-dialogs'
import { SettingsDialog } from '@/features/settings/settings-dialog'
import { AppProvider, useApp } from '@/features/session/app-context'
import { Header } from '@/features/session/header'
import type { WorkspaceTab } from '@/features/session/session-state'
import { ToolsPanel } from '@/features/tools/tools-panel'
import { ThemeProvider } from '@/hooks/use-theme'
import { APP_VERSION } from '@/lib/mcp-client'

export default function App() {
  return (
    <ThemeProvider>
      <AppProvider>
        <TooltipProvider>
          <Shell />
          <Toaster richColors closeButton />
          <CommandPalette />
          <SettingsDialog />
          <CapabilitiesDialog />
          <ServerRequestDialogs />
        </TooltipProvider>
      </AppProvider>
    </ThemeProvider>
  )
}

function Shell() {
  const app = useApp()
  const session = app.active
  const showWorkspace = session.status === 'connected' || !!session.cachedLists
  const counts = {
    tools: session.info?.tools.length ?? session.cachedLists?.tools.length ?? 0,
    resources: session.info?.resources.length ?? session.cachedLists?.resources.length ?? 0,
    prompts: session.info?.prompts.length ?? session.cachedLists?.prompts.length ?? 0,
  }

  return (
    <div className="flex min-h-screen flex-col">
      <Header />
      <main className="mx-auto w-full max-w-6xl flex-1 space-y-4 px-4 py-4 sm:px-6">
        <ConnectPanel session={session} />
        {session.info && <ServerInfoCard session={session} />}
        {!showWorkspace && <Hero session={session} />}

        {showWorkspace && (
          <Card className="py-4">
            <CardContent className="px-4 sm:px-6">
              <Tabs
                value={session.activeTab}
                onValueChange={(v) => app.setActiveTab(v as WorkspaceTab)}
              >
                <TabsList className="h-auto w-full flex-wrap justify-start sm:w-fit">
                  <TabsTrigger value="tools">
                    <Wrench /> Tools <CountBadge n={counts.tools} />
                  </TabsTrigger>
                  <TabsTrigger value="resources">
                    <FileText /> Resources <CountBadge n={counts.resources} />
                  </TabsTrigger>
                  <TabsTrigger value="prompts">
                    <MessageSquareText /> Prompts <CountBadge n={counts.prompts} />
                  </TabsTrigger>
                  <TabsTrigger value="console">
                    <TerminalSquare /> Console
                  </TabsTrigger>
                  <TabsTrigger value="history">
                    <History /> History <CountBadge n={app.history.length} />
                  </TabsTrigger>
                  <TabsTrigger value="saved">
                    <Save /> Saved <CountBadge n={app.savedCalls.length} />
                  </TabsTrigger>
                  <TabsTrigger value="log">
                    <ListTree /> Log <CountBadge n={session.log.length} />
                  </TabsTrigger>
                </TabsList>

                <TabsContent value="tools" className="pt-4">
                  <ToolsPanel session={session} />
                </TabsContent>
                <TabsContent value="resources" className="pt-4">
                  <ResourcesPanel session={session} />
                </TabsContent>
                <TabsContent value="prompts" className="pt-4">
                  <PromptsPanel session={session} />
                </TabsContent>
                <TabsContent value="console" className="pt-4">
                  <ConsolePanel session={session} />
                </TabsContent>
                <TabsContent value="history" className="pt-4">
                  <HistoryPanel session={session} />
                </TabsContent>
                <TabsContent value="saved" className="pt-4">
                  <SavedPanel session={session} />
                </TabsContent>
                <TabsContent value="log" className="pt-4">
                  <LogPanel session={session} />
                </TabsContent>
              </Tabs>
            </CardContent>
          </Card>
        )}
      </main>
      <footer className="border-t">
        <div className="text-muted-foreground mx-auto flex w-full max-w-6xl flex-wrap gap-2 px-4 py-3 text-xs sm:px-6">
          <span>
            MCP Inspector v{APP_VERSION} — React + TypeScript + shadcn/ui. Tokens and data
            never leave this browser except to the servers you connect to.
          </span>
          <a
            className="hover:text-signal ml-auto underline-offset-4 hover:underline"
            href="https://github.com/parthdedaniya/mcp-inspector"
            target="_blank"
            rel="noreferrer"
          >
            GitHub
          </a>
        </div>
      </footer>
    </div>
  )
}

function CountBadge({ n }: { n: number }) {
  if (!n) return null
  return (
    <Badge variant="secondary" className="px-1.5 py-0 font-mono text-[10px]">
      {n}
    </Badge>
  )
}
