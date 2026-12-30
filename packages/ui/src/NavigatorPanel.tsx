import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  ChevronRight,
  FileText,
  FileWarning,
  FolderGit2,
  FolderTree,
  GitFork,
  Info,
  Layers,
  List,
  Maximize2,
  Package,
  PanelLeftClose,
  Search,
  X,
} from "lucide-react";
import { InsightAccordionGroup } from "./InsightAccordionGroup.js";
import { computeGraphInsights, type InsightItem } from "./rail-insights.js";
import {
  computeRailCategories,
  getDefaultTaxonomyMode,
  getSelectedScopeFileIds,
  toRailFilterValue,
  type RailTaxonomyMode,
} from "./rail-taxonomy.js";
import { SummaryCoverageFilterBar } from "./SummaryCoverageFilter.js";
import type { SummaryCoverageFilter } from "./summary-resolution.js";
import type { PrototypeDataset } from "./types.js";

export type NavigatorTab = "entries" | "roles";

interface NavigatorPanelProps {
  open: boolean;
  tab: NavigatorTab;
  search: string;
  dataset: PrototypeDataset;
  activeModuleId: string | null;
  activeEntryPointId: string | null;
  activeRoleFilter: string | null;
  summaryCoverageFilter?: SummaryCoverageFilter;
  selectedNodeId: string | null;
  insightsRequestKey?: number;
  onTabChange: (tab: NavigatorTab) => void;
  onSearchChange: (value: string) => void;
  onOpenChange: (open: boolean) => void;
  onClearModuleFilter: () => void;
  onSelectEntryPoint: (entryPointId: string) => void;
  onRoleFilterChange: (role: string | null) => void;
  onSummaryCoverageFilterChange?: (filter: SummaryCoverageFilter) => void;
  onHoverFile?: (fileId: string | null) => void;
  onSelectFile?: (fileId: string) => void;
  onSelectInsight: (item: InsightItem) => void;
  className?: string;
}

type EntryPoint = PrototypeDataset["entryPoints"][number];

const METHOD_CHIP_CLASSES: Record<string, string> = {
  GET: "bg-emerald-500/15 text-emerald-300",
  POST: "bg-sky-500/15 text-sky-300",
  PUT: "bg-amber-500/15 text-amber-300",
  PATCH: "bg-amber-500/15 text-amber-300",
  DELETE: "bg-rose-500/15 text-rose-300",
  CRON: "bg-white/[0.06] text-zinc-300",
};

function SectionHeading({ title, icon, meta, actions }: {
  title: string;
  icon?: ReactNode;
  meta?: string | number;
  actions?: ReactNode;
}) {
  return (
    <div className="flex h-8 shrink-0 items-center justify-between border-b border-white/[0.08] bg-white/[0.02] px-4 text-[0.6875rem] font-medium text-zinc-400">
      <span className="flex min-w-0 items-center gap-1.5">
        {icon}
        <span className="truncate">{title}</span>
      </span>
      <span className="flex shrink-0 items-center gap-2">
        {meta !== undefined && (
          <span className="font-mono text-[0.6875rem] tabular-nums text-zinc-500">{meta}</span>
        )}
        {actions}
      </span>
    </div>
  );
}

function UnderlineTabs({ tab, showInsights, insightsCount, onSelectTab, onSelectInsights }: {
  tab: NavigatorTab;
  showInsights: boolean;
  insightsCount: number;
  onSelectTab: (next: NavigatorTab) => void;
  onSelectInsights: () => void;
}) {
  const items = [
    { key: "entries", label: "Entries", active: !showInsights && tab === "entries", onClick: () => onSelectTab("entries") },
    { key: "roles", label: "Files", active: !showInsights && tab === "roles", onClick: () => onSelectTab("roles") },
    { key: "insights", label: "Insights", active: showInsights, count: insightsCount, onClick: onSelectInsights },
  ];

  return (
    <div className="flex items-center">
      {items.map((item) => (
        <button
          key={item.key}
          type="button"
          onClick={item.onClick}
          className={`relative mr-4 flex items-center gap-1.5 py-2 text-[0.8125rem] font-medium transition-colors active:scale-[0.98] ${
            item.active ? "text-zinc-100" : "text-zinc-500 hover:text-zinc-300"
          }`}
        >
          <span>{item.label}</span>
          {item.count !== undefined && (
            <span className="font-mono text-[0.6875rem] tabular-nums text-zinc-500">{item.count}</span>
          )}
          {item.active && <span className="absolute inset-x-0 -bottom-px h-0.5 bg-cyan-400" />}
        </button>
      ))}
    </div>
  );
}

function splitMeaningfulRouteSegments(path: string): string[] {
  const segs = path.split("/").filter(Boolean);
  return segs.length > 1 && /^(api|v\d+)$/i.test(segs[0]!) ? segs.slice(1) : segs;
}

function formatGroupedRoutePath(path: string, groupKey: string): string {
  const meaningful = splitMeaningfulRouteSegments(path);
  if (meaningful[0] !== groupKey) return path;
  return meaningful.length > 1 ? `/${meaningful.slice(1).join("/")}` : "/";
}

function EntryRow({ ep, displayPath, isActive, indented, onSelect }: {
  ep: EntryPoint;
  displayPath?: string;
  isActive: boolean;
  indented?: boolean;
  onSelect: (id: string) => void;
}) {
  const methodKey = ep.method.toUpperCase();
  const chipClass = METHOD_CHIP_CLASSES[methodKey] ?? "bg-white/[0.06] text-zinc-300";
  const chipLabel = methodKey === "MIDDLEWARE" ? "MW" : ep.method;
  return (
    <button
      type="button"
      title={ep.path}
      onClick={() => onSelect(ep.id)}
      className={`group flex h-8 w-full items-center gap-2.5 border-b border-white/[0.06] text-left transition-colors active:scale-[0.98] ${
        indented ? "pl-7 pr-4" : "px-4"
      } ${isActive ? "bg-cyan-500/10 text-zinc-100" : "text-zinc-300 hover:bg-white/[0.04]"}`}
    >
      <span
        title={ep.method}
        className={`min-w-11 shrink-0 rounded-sm px-1.5 py-0.5 text-center font-mono text-[0.6875rem] font-medium uppercase ${chipClass}`}
      >
        {chipLabel}
      </span>
      <span className="tf-scroll-x-hover min-w-0 flex-1 font-mono text-xs">{displayPath ?? ep.path}</span>
      {isActive && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-cyan-400" />}
    </button>
  );
}



/**
 * Docked left navigator sidebar (Entries, Files, Insights) matching DetailLedger.
 */
export function NavigatorSidebar({
  open,
  tab,
  search,
  dataset,
  activeModuleId,
  activeEntryPointId,
  activeRoleFilter,
  summaryCoverageFilter = "all",
  selectedNodeId,
  insightsRequestKey = 0,
  onTabChange,
  onSearchChange,
  onOpenChange,
  onClearModuleFilter,
  onSelectEntryPoint,
  onRoleFilterChange,
  onSummaryCoverageFilterChange,
  onHoverFile,
  onSelectFile,
  onSelectInsight,
  className,
}: NavigatorPanelProps) {
  const defaultMode = useMemo(() => getDefaultTaxonomyMode(dataset), [dataset]);
  const [taxonomyMode, setTaxonomyMode] = useState<RailTaxonomyMode>(defaultMode);
  const [showInsights, setShowInsights] = useState(false);
  const [entriesView, setEntriesView] = useState<"flat" | "folder">("flat");
  const [collapsedFolders, setCollapsedFolders] = useState<Record<string, boolean>>({});
  const [hoveredCatId, setHoveredCatId] = useState<string | null>(null);

  useEffect(() => {
    setShowInsights(false);
  }, [tab]);

  useEffect(() => {
    if (insightsRequestKey > 0) {
      setShowInsights(true);
    }
  }, [insightsRequestKey]);

  const filteredEntries = useMemo(() => {
    const q = search.trim().toLowerCase();
    return dataset.entryPoints.filter((ep) => {
      if (activeModuleId && ep.moduleId !== activeModuleId) return false;
      if (!q) return true;
      return (
        ep.path.toLowerCase().includes(q) ||
        ep.method.toLowerCase().includes(q) ||
        ep.moduleId.toLowerCase().includes(q)
      );
    });
  }, [dataset.entryPoints, activeModuleId, search]);

  const { groupedFolders, ungroupedEntries } = useMemo(() => {
    if (entriesView !== "folder") return { groupedFolders: [] as [string, EntryPoint[]][], ungroupedEntries: [] as EntryPoint[] };
    const groups = new Map<string, EntryPoint[]>();
    const ungrouped: EntryPoint[] = [];
    for (const ep of filteredEntries) {
      const meaningful = splitMeaningfulRouteSegments(ep.path);
      if (meaningful.length <= 1) { ungrouped.push(ep); continue; }
      const groupKey = meaningful[0]!;
      const list = groups.get(groupKey);
      if (list) list.push(ep);
      else groups.set(groupKey, [ep]);
    }
    return { groupedFolders: Array.from(groups.entries()), ungroupedEntries: ungrouped };
  }, [entriesView, filteredEntries]);

  const scopeFileIds = useMemo(
    () => getSelectedScopeFileIds(dataset, selectedNodeId),
    [dataset, selectedNodeId],
  );

  const categories = useMemo(
    () => computeRailCategories(dataset, taxonomyMode, scopeFileIds),
    [dataset, taxonomyMode, scopeFileIds],
  );

  const categoryTotals = useMemo(() => {
    const values = categories.map((cat) => cat.matchingCount ?? cat.count);
    return { values, total: values.reduce((sum, v) => sum + v, 0) };
  }, [categories]);

  const insights = useMemo(() => computeGraphInsights(dataset), [dataset]);

  if (!open) return null;

  const handleModeChange = (nextMode: RailTaxonomyMode) => {
    if (nextMode === taxonomyMode) return;
    setTaxonomyMode(nextMode);
    if (activeRoleFilter) onRoleFilterChange(null);
  };

  const insightSections = [
    { title: "Zero-import files", icon: <FileWarning className="h-3 w-3 text-zinc-400" />, items: insights.zeroImportFiles },
    { title: "Heavily depended-on", icon: <Layers className="h-3 w-3 text-emerald-400" />, items: insights.heavilyDependedOn },
    { title: "Import cycles", icon: <GitFork className="h-3 w-3 text-amber-400" />, items: insights.cycles },
    { title: "Unusually large files", icon: <Maximize2 className="h-3 w-3 text-sky-400" />, items: insights.unusuallyLargeFiles },
    { title: "Unresolvable refs", icon: <AlertTriangle className="h-3 w-3 text-rose-400" />, items: insights.unresolvableRefs },
    { title: "Dynamic calls", icon: <Info className="h-3 w-3 text-amber-400" />, items: insights.dynamicRefs },
    { title: "External boundaries", icon: <Package className="h-3 w-3 text-zinc-400" />, items: insights.externalRefs, defaultExpanded: false },
    { title: "Missing JSDoc", icon: <FileText className="h-3 w-3 text-zinc-400" />, items: insights.missingJsdoc, defaultExpanded: false },
  ];

  return (
    <aside
      className={`flex h-full w-72 shrink-0 flex-col border-r border-white/[0.08] bg-[#0b0d11] text-zinc-100${
        className ? ` ${className}` : ""
      }`}
    >
      {/* Header bar */}
      <div className="flex h-10 shrink-0 items-center justify-between border-b border-white/[0.08] px-4">
        <UnderlineTabs
          tab={tab}
          showInsights={showInsights}
          insightsCount={insights.totalCount}
          onSelectTab={(next) => {
            setShowInsights(false);
            onTabChange(next);
          }}
          onSelectInsights={() => setShowInsights(true)}
        />
        <button
          type="button"
          onClick={() => onOpenChange(false)}
          aria-label="Hide sidebar"
          title="Hide sidebar"
          className="rounded p-1 text-zinc-500 transition-colors hover:bg-white/[0.06] hover:text-zinc-200 active:scale-[0.98]"
        >
          <PanelLeftClose className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Entries tab */}
      {!showInsights && tab === "entries" && (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="shrink-0 border-b border-white/[0.08] px-4 py-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-zinc-500" />
              <input
                type="text"
                value={search}
                onChange={(e) => onSearchChange(e.target.value)}
                placeholder="Filter entry points"
                className="h-7 w-full rounded border border-white/[0.08] bg-white/[0.02] pl-7 pr-7 font-mono text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-cyan-400/50 focus:outline-none"
              />
              {search.length > 0 && (
                <button
                  type="button"
                  onClick={() => onSearchChange("")}
                  aria-label="Clear filter"
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-zinc-500 transition-colors hover:text-zinc-200 active:scale-[0.98]"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          </div>

          {activeModuleId && (
            <div className="group flex h-8 shrink-0 items-center justify-between border-b border-cyan-500/25 bg-cyan-500/[0.07] px-4 font-mono text-xs text-cyan-300">
              <span className="tf-scroll-x-hover min-w-0">Module: {activeModuleId.replace(/^module:/, "")}</span>
              <button
                type="button"
                onClick={onClearModuleFilter}
                aria-label="Clear module filter"
                title="Clear module filter"
                className="ml-2 shrink-0 rounded p-0.5 text-cyan-300/80 transition-colors hover:bg-cyan-500/20 hover:text-cyan-200 active:scale-[0.98]"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          )}

          <SectionHeading
            title="Entry points"
            meta={filteredEntries.length}
            actions={
              <div className="inline-flex rounded border border-white/[0.08] bg-white/[0.02] p-0.5">
                <button
                  type="button"
                  onClick={() => setEntriesView("flat")}
                  aria-label="Flat list view"
                  title="Flat list"
                  className={`rounded-sm p-1 transition-colors active:scale-[0.98] ${
                    entriesView === "flat" ? "bg-white/[0.1] text-zinc-100" : "text-zinc-500 hover:text-zinc-300"
                  }`}
                >
                  <List className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={() => setEntriesView("folder")}
                  aria-label="Folder tree view"
                  title="Group by route folder"
                  className={`rounded-sm p-1 transition-colors active:scale-[0.98] ${
                    entriesView === "folder" ? "bg-white/[0.1] text-zinc-100" : "text-zinc-500 hover:text-zinc-300"
                  }`}
                >
                  <FolderTree className="h-3 w-3" />
                </button>
              </div>
            }
          />

          <div className="min-h-0 flex-1 overflow-y-auto">
            {filteredEntries.length === 0 ? (
              <div className="border-b border-white/[0.06] px-4 py-6 text-center font-mono text-xs text-zinc-500">
                No matching entry points
              </div>
            ) : entriesView === "flat" ? (
              filteredEntries.map((ep) => (
                <EntryRow key={ep.id} ep={ep} isActive={activeEntryPointId === ep.id} onSelect={onSelectEntryPoint} />
              ))
            ) : (
              <>
                {groupedFolders.map(([groupKey, eps]) => {
                  const isExpanded = !collapsedFolders[groupKey];
                  return (
                    <div key={groupKey}>
                      <button
                        type="button"
                        onClick={() => setCollapsedFolders((prev) => ({ ...prev, [groupKey]: !prev[groupKey] }))}
                        className="group flex h-8 w-full items-center justify-between gap-2 border-b border-white/[0.06] bg-white/[0.015] px-4 text-left transition-colors hover:bg-white/[0.04] active:scale-[0.98]"
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          <ChevronRight className={`h-3 w-3 shrink-0 text-zinc-500 transition-transform duration-150 ${isExpanded ? "rotate-90" : ""}`} />
                          <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                          <span className="tf-scroll-x-hover min-w-0 font-mono text-xs text-zinc-200">{groupKey}</span>
                        </span>
                        <span className="shrink-0 font-mono text-[0.6875rem] tabular-nums text-zinc-500">{eps.length}</span>
                      </button>
                      {isExpanded && eps.map((ep) => <EntryRow key={ep.id} ep={ep} displayPath={formatGroupedRoutePath(ep.path, groupKey)} isActive={activeEntryPointId === ep.id} indented onSelect={onSelectEntryPoint} />)}
                    </div>
                  );
                })}
                {ungroupedEntries.length > 0 && <div className={groupedFolders.length > 0 ? "mt-2.5 border-t border-white/[0.06]" : undefined}>
                  {ungroupedEntries.map((ep) => <EntryRow key={ep.id} ep={ep} isActive={activeEntryPointId === ep.id} onSelect={onSelectEntryPoint} />)}
                </div>}
              </>
            )}
          </div>
        </div>
      )}

      {/* Files tab */}
      {!showInsights && tab === "roles" && (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex h-9 shrink-0 items-center justify-between border-b border-white/[0.08] px-4">
            <div className="inline-flex rounded border border-white/[0.08] bg-white/[0.02] p-0.5">
              <button
                type="button"
                onClick={() => handleModeChange("role")}
                className={`rounded-sm px-2 py-0.5 text-xs font-medium transition-colors active:scale-[0.98] ${
                  taxonomyMode === "role" ? "bg-white/[0.08] text-zinc-100" : "text-zinc-500 hover:text-zinc-300"
                }`}
              >
                By role
              </button>
              <button
                type="button"
                onClick={() => handleModeChange("extension")}
                className={`rounded-sm px-2 py-0.5 text-xs font-medium transition-colors active:scale-[0.98] ${
                  taxonomyMode === "extension" ? "bg-white/[0.08] text-zinc-100" : "text-zinc-500 hover:text-zinc-300"
                }`}
              >
                By ext
              </button>
            </div>
            {activeRoleFilter && (
              <button
                type="button"
                onClick={() => onRoleFilterChange(null)}
                className="text-xs font-medium text-cyan-400 transition-colors hover:text-cyan-300 active:scale-[0.98]"
              >
                Reset
              </button>
            )}
          </div>

          {scopeFileIds && (
            <div className="flex h-8 shrink-0 items-center justify-between border-b border-white/[0.08] bg-cyan-500/[0.05] px-4 text-xs">
              <span className="text-cyan-300">Selection scope</span>
              <span className="font-mono tabular-nums text-cyan-200">{scopeFileIds.size} files</span>
            </div>
          )}

          <div className="min-h-0 flex-1 overflow-y-auto">
            <div className="border-b border-white/[0.08] px-4 py-3">
              <div className="flex h-2 w-full gap-px overflow-hidden rounded-full bg-white/[0.06]">
                {categories.map((cat, idx) => {
                  const value = categoryTotals.values[idx] ?? 0;
                  if (value <= 0 || categoryTotals.total <= 0) return null;
                  const pct = (value / categoryTotals.total) * 100;
                  const filterValue = toRailFilterValue(taxonomyMode, cat.id);
                  const isActive = activeRoleFilter === filterValue;
                  const dimmed =
                    hoveredCatId !== null ? hoveredCatId !== cat.id : activeRoleFilter !== null && !isActive;

                  return (
                    <button
                      key={cat.id}
                      type="button"
                      aria-label={`${cat.label}: ${value} (${pct.toFixed(1)}%)`}
                      title={`${cat.label} · ${pct.toFixed(1)}% (${value})`}
                      style={{ width: `${pct}%` }}
                      onClick={() => onRoleFilterChange(isActive ? null : filterValue)}
                      onMouseEnter={() => setHoveredCatId(cat.id)}
                      onMouseLeave={() => setHoveredCatId(null)}
                      className={`h-full min-w-[2px] ${cat.dotClass} transition-[width,opacity] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none ${
                        dimmed ? "opacity-30" : "opacity-100"
                      }`}
                    />
                  );
                })}
              </div>
            </div>

            {categories.map((cat, idx) => {
              const value = categoryTotals.values[idx] ?? 0;
              const pct = categoryTotals.total > 0 ? (value / categoryTotals.total) * 100 : 0;
              const pctLabel = pct === 0 || pct >= 10 ? Math.round(pct).toString() : pct.toFixed(1);
              const filterValue = toRailFilterValue(taxonomyMode, cat.id);
              const isActive = activeRoleFilter === filterValue;
              const isHovered = hoveredCatId === cat.id;
              const countLabel = cat.matchingCount !== null ? `${cat.matchingCount}/${cat.count}` : `${cat.count}`;
              const rowClass = isActive
                ? "bg-cyan-500/10 text-zinc-100"
                : isHovered
                  ? "bg-white/[0.06] text-zinc-100"
                  : "text-zinc-300 hover:bg-white/[0.04]";

              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => onRoleFilterChange(isActive ? null : filterValue)}
                  onMouseEnter={() => setHoveredCatId(cat.id)}
                  onMouseLeave={() => setHoveredCatId(null)}
                  className={`flex h-8 w-full items-center justify-between gap-2 border-b border-white/[0.06] px-4 text-left transition-colors active:scale-[0.98] ${rowClass}`}
                >
                  <span className="flex items-center gap-2">
                    <span className={`h-2 w-2 shrink-0 rounded-full ${cat.dotClass}`} />
                    <span className="font-mono text-xs">{cat.label}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-2">
                    <span className="font-mono text-[0.6875rem] tabular-nums text-zinc-500">{pctLabel}%</span>
                    <span className="font-mono text-xs tabular-nums text-zinc-400">{countLabel}</span>
                  </span>
                </button>
              );
            })}

            <SummaryCoverageFilterBar
              dataset={dataset}
              activeFilter={summaryCoverageFilter}
              activeRoleFilter={activeRoleFilter}
              onChange={onSummaryCoverageFilterChange}
              onHoverFile={onHoverFile}
              onSelectFile={onSelectFile}
            />
          </div>
        </div>
      )}

      {/* Insights tab */}
      {showInsights && (
        <div className="min-h-0 flex-1 overflow-y-auto">
          {insightSections.map((sec) => (
            <InsightAccordionGroup key={sec.title} {...sec} selectedNodeId={selectedNodeId} onSelectInsight={onSelectInsight} />
          ))}
        </div>
      )}
    </aside>
  );
}
