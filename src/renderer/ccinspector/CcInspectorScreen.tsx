// v0.8.0 Custom Content Browser & Library Inspector screen (docs/plan/v0.8.0-cc-inspector.md §5-§8).
// Gated behind CC_INSPECTOR_READY in App.tsx. Never auto-builds on mount; all changes go through fix:apply with Undo.
import { RefreshCw } from 'lucide-react'
import { useRef } from 'react'
import { Alert, AlertDescription, AlertTitle } from '../components/ui/alert.tsx'
import { Button } from '../components/ui/button.tsx'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card.tsx'
import { Progress as ProgressBar } from '../components/ui/progress.tsx'
import { useNav } from '../nav.tsx'
import { TownieFixerCard } from '../towniefixer/index.tsx'
import { ItemsTab } from './parts/ItemsTab.tsx'
import { LibraryTab } from './parts/LibraryTab.tsx'
import { SetAsideDialog } from './parts/SetAsideDialog.tsx'
import { progressLabel } from './screen-logic.ts'
import { useCcInspector } from './useCcInspector.ts'

export function CcInspectorScreen() {
  const { go } = useNav()
  const containerRef = useRef<HTMLDivElement | null>(null)
  const {
    notReady,
    building,
    buildProgress,
    buildMessage,
    needsScan,
    summary,
    tab,
    setTab,
    page,
    prevPage,
    nextPage,
    searchText,
    kindFilter,
    healthFilter,
    notInTrayOnly,
    weightFilter,
    sort,
    setSearch,
    setKind,
    toggleHealth,
    toggleNotInTray,
    setWeight,
    setSortBy,
    itemsTotal,
    items,
    packagesById,
    selectedItem,
    setSelectedItem,
    trayItems,
    selectedTrayId,
    openTray,
    closeTray,
    trayDetail,
    confirmPkg,
    setConfirmPkg,
    actionBusy,
    actionBanner,
    thumbs,
    totalPages,
    meshNotice,
    trayNotice,
    startBuild,
    cancelBuild,
    confirmSetAsideFile,
    reloadAfterChange
  } = useCcInspector(containerRef)

  if (notReady) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Custom content &amp; Library</CardTitle>
          <CardDescription>This screen is not turned on yet.</CardDescription>
        </CardHeader>
      </Card>
    )
  }

  return (
    <div ref={containerRef} className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Custom content &amp; Library</h1>
          <p className="text-sm text-muted-foreground">
            See your custom content with pictures, see what each saved Sim, lot, or room uses, and set unwanted files aside safely.
          </p>
        </div>
        {summary && !building && (
          <Button variant="outline" size="sm" onClick={() => void startBuild(true)}>
            <RefreshCw className="mr-1.5 size-4" />
            Refresh
          </Button>
        )}
      </div>

      {actionBanner && (
        <Alert variant={actionBanner.variant === 'ok' ? 'ok' : 'warn'}>
          <AlertDescription>{actionBanner.text}</AlertDescription>
        </Alert>
      )}

      {building && (
        <Card>
          <CardHeader>
            <CardTitle>Looking through your custom content...</CardTitle>
            <CardDescription>{progressLabel(buildProgress).label}</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <ProgressBar value={progressLabel(buildProgress).pct ?? 20} />
            <div>
              <Button variant="outline" size="sm" onClick={() => void cancelBuild()}>
                Stop
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Mounted outside the summary block so its "Done ... Undo" card survives the snapshot clearing after a change. */}
      {!building && <TownieFixerCard summary={summary} onChanged={reloadAfterChange} />}

      {!summary && !building && (
        <Card>
          <CardHeader>
            <CardTitle>Ready when you are</CardTitle>
            <CardDescription>
              Sims Helper only reads your Mods and Library folders here. Nothing in your saves or Library is ever changed.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            {needsScan && (
              <Alert variant="info">
                <AlertTitle>Run a check-up first</AlertTitle>
                <AlertDescription>
                  Sims Helper needs a check-up from this session so it knows where your Mods folder is.
                </AlertDescription>
              </Alert>
            )}
            {buildMessage && (
              <Alert variant="info">
                <AlertDescription>{buildMessage}</AlertDescription>
              </Alert>
            )}
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => void startBuild(false)}>Look at my custom content</Button>
              {needsScan && (
                <Button variant="outline" onClick={() => go({ screen: 'check-up' })}>
                  Run a check-up
                </Button>
              )}
            </div>
          </CardContent>
        </Card>
      )}

      {summary && !building && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div role="tablist" aria-label="Custom content views" className="flex gap-1">
              <Button
                role="tab"
                aria-selected={tab === 'items'}
                variant={tab === 'items' ? 'default' : 'outline'}
                size="sm"
                onClick={() => setTab('items')}
              >
                My custom content ({summary.items.toLocaleString()})
              </Button>
              <Button
                role="tab"
                aria-selected={tab === 'library'}
                variant={tab === 'library' ? 'default' : 'outline'}
                size="sm"
                onClick={() => setTab('library')}
              >
                My Library ({summary.trayItems.toLocaleString()})
              </Button>
            </div>
            <div className="text-xs text-muted-foreground">
              {summary.packages.toLocaleString()} files checked
              {summary.skipped > 0 ? ` · ${summary.skipped.toLocaleString()} skipped` : ''}
            </div>
          </div>

          {(meshNotice || trayNotice) && (
            <Alert variant="info">
              <AlertDescription className="flex flex-col gap-1">
                {meshNotice && <p>{meshNotice}</p>}
                {trayNotice && <p>{trayNotice}</p>}
              </AlertDescription>
            </Alert>
          )}

          {tab === 'items' && (
            <ItemsTab
              summary={summary}
              searchText={searchText}
              kindFilter={kindFilter}
              healthFilter={healthFilter}
              notInTrayOnly={notInTrayOnly}
              weightFilter={weightFilter}
              sort={sort}
              onSearch={setSearch}
              onKind={setKind}
              onToggleHealth={toggleHealth}
              onToggleNotInTray={toggleNotInTray}
              onWeight={setWeight}
              onSort={setSortBy}
              items={items}
              itemsTotal={itemsTotal}
              page={page}
              totalPages={totalPages}
              onPrev={prevPage}
              onNext={nextPage}
              packagesById={packagesById}
              thumbs={thumbs}
              selectedItem={selectedItem}
              onSelect={setSelectedItem}
              onCloseDetail={() => setSelectedItem(null)}
              onSetAside={(pkg) => setConfirmPkg(pkg)}
            />
          )}

          {tab === 'library' && (
            <LibraryTab
              trayItems={trayItems}
              selectedTrayId={selectedTrayId}
              trayDetail={trayDetail}
              thumbs={thumbs}
              onOpenTray={openTray}
              onBack={closeTray}
              onSetAside={(pkg) => setConfirmPkg(pkg)}
            />
          )}
        </>
      )}

      <SetAsideDialog
        pkg={confirmPkg}
        busy={actionBusy}
        onCancel={() => setConfirmPkg(null)}
        onConfirm={() => void confirmSetAsideFile()}
      />
    </div>
  )
}
