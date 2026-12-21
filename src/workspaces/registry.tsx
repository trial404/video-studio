import React, { Suspense, lazy } from "react";
import { BookOpen, Factory, Film, Sparkles } from "lucide-react";
import type { WorkspaceTab } from "../state/useStudioStore";

const BatchFactoryWorkspace = lazy(() =>
  import("./batch/BatchFactoryWorkspace").then((m) => ({ default: m.BatchFactoryWorkspace }))
);
const EditorWorkspace = lazy(() =>
  import("./editor/EditorWorkspace").then((m) => ({ default: m.EditorWorkspace }))
);
const FinishColorWorkspace = lazy(() =>
  import("./finish/FinishColorWorkspace").then((m) => ({ default: m.FinishColorWorkspace }))
);
const ReferenceVaultWorkspace = lazy(() =>
  import("./references/ReferenceVaultWorkspace").then((m) => ({ default: m.ReferenceVaultWorkspace }))
);

function TabFallback({ label }: { label: string }) {
  return (
    <div className="flex-1 flex items-center justify-center text-xs text-slate-400">
      Loading {label}…
    </div>
  );
}

export interface WorkspaceTabDescriptor {
  id: WorkspaceTab;
  label: string;
  icon?: React.ReactNode;
  /** Keep mounted (CSS hidden) after first visit so scroll/video/form state persists. */
  keepMounted: boolean;
  /** Show as a primary button in the top navigation bar. */
  inNavBar: boolean;
  render: (isActive: boolean) => React.ReactNode;
}

/**
 * Single declarative registry for all Studio workspaces.
 * Each workspace is code-split via React.lazy() so heavy tabs (e.g. Editor / Remotion)
 * only load on demand.
 *
 * To add Tab 4..20 without modifying App.tsx layout logic:
 *   1. Add the tab ID to WorkspaceTab in src/state/useStudioStore.ts
 *   2. Add one lazy descriptor entry here.
 */
export const WORKSPACE_TABS: WorkspaceTabDescriptor[] = [
  {
    id: "batch",
    label: "1. Batch Factory",
    icon: <Factory className="w-3.5 h-3.5" />,
    keepMounted: true,
    inNavBar: true,
    render: () => (
      <Suspense fallback={<TabFallback label="Batch Factory" />}>
        <BatchFactoryWorkspace />
      </Suspense>
    ),
  },
  {
    id: "editor",
    label: "2. Editor",
    icon: <Film className="w-3.5 h-3.5" />,
    keepMounted: true,
    inNavBar: true,
    render: () => (
      <Suspense fallback={<TabFallback label="Editor" />}>
        <EditorWorkspace />
      </Suspense>
    ),
  },
  {
    id: "finish",
    label: "3. Color & FX (Finish)",
    icon: <Sparkles className="w-3.5 h-3.5" />,
    keepMounted: true,
    inNavBar: true,
    render: (isActive) => (
      <Suspense fallback={<TabFallback label="Color & FX" />}>
        <FinishColorWorkspace isActive={isActive} />
      </Suspense>
    ),
  },
  {
    id: "references",
    label: "Reference Vault",
    icon: <BookOpen className="w-3.5 h-3.5" />,
    keepMounted: false,
    inNavBar: true,
    render: () => (
      <Suspense fallback={<TabFallback label="Reference Vault" />}>
        <ReferenceVaultWorkspace />
      </Suspense>
    ),
  },
];
