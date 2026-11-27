import { useId, useState, type KeyboardEvent, type ReactNode } from "react";

// The Ask tab keeps the module id `decision` (ADR-0018): a file whose remembered tab is `decision` opens on Ask.
type TabId = "explore" | "data" | "decision" | "3d";
const TABS: { id: TabId; label: string }[] = [
  { id: "explore", label: "Explore" },
  { id: "data", label: "Data" },
  { id: "3d", label: "3D" },
  { id: "decision", label: "Ask" },
];

interface PerFile {
  active: TabId;
  visited: readonly TabId[];
}

/**
 * Explore | Data | 3D | Ask for a POSTERIOR file (Data only when `data` is given). An accessible tab list (arrow keys, Home, End); the chosen tab
 * is remembered per file, and a tab's content is mounted the first time it is shown and then only hidden,
 * so a running question is not lost when the user looks at the Explore tab again.
 */
export default function PostTabs({
  path,
  explore,
  data,
  decision,
  view3d,
}: {
  path: string;
  explore: ReactNode;
  /** The observed data with the prior and posterior data (the data browser); no tab when absent. */
  data?: ReactNode;
  /** The Ask tab (module id `decision`). */
  decision: ReactNode;
  view3d: ReactNode;
}) {
  const [state, setState] = useState<Record<string, PerFile>>({});
  const base = useId();
  const tabs = data === undefined ? TABS.filter((t) => t.id !== "data") : TABS;
  const current: PerFile = state[path] ?? { active: "explore", visited: ["explore"] };

  function choose(id: TabId, focus = false) {
    setState((s) => {
      const prev = s[path] ?? { active: "explore", visited: ["explore"] };
      return { ...s, [path]: { active: id, visited: prev.visited.includes(id) ? prev.visited : [...prev.visited, id] } };
    });
    if (focus) document.getElementById(`${base}-tab-${id}`)?.focus();
  }

  function onKeyDown(event: KeyboardEvent) {
    const i = tabs.findIndex((t) => t.id === current.active);
    let next = -1;
    if (event.key === "ArrowRight") next = (i + 1) % tabs.length;
    else if (event.key === "ArrowLeft") next = (i + tabs.length - 1) % tabs.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = tabs.length - 1;
    if (next < 0) return;
    event.preventDefault();
    const target = tabs[next];
    if (target !== undefined) choose(target.id, true);
  }

  const content: Record<TabId, ReactNode> = { explore, data, decision, "3d": view3d };
  return (
    <div className="post-tabs">
      <div role="tablist" aria-label="View of this posterior" className="tablist" onKeyDown={onKeyDown}>
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`${base}-tab-${t.id}`}
            aria-selected={current.active === t.id}
            aria-controls={`${base}-panel-${t.id}`}
            tabIndex={current.active === t.id ? 0 : -1}
            className="tab"
            onClick={() => choose(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>
      {tabs.map((t) =>
        current.visited.includes(t.id) ? (
          <div
            key={t.id}
            role="tabpanel"
            id={`${base}-panel-${t.id}`}
            aria-labelledby={`${base}-tab-${t.id}`}
            hidden={current.active !== t.id}
            className="tabpanel"
          >
            {content[t.id]}
          </div>
        ) : null,
      )}
    </div>
  );
}
