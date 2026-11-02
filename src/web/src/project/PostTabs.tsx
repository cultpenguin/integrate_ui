import { useId, useState, type KeyboardEvent, type ReactNode } from "react";

type TabId = "explore" | "decision" | "3d";
const TABS: { id: TabId; label: string }[] = [
  { id: "explore", label: "Explore" },
  { id: "decision", label: "Decision" },
  { id: "3d", label: "3D" },
];

interface PerFile {
  active: TabId;
  visited: readonly TabId[];
}

/**
 * Explore | Decision | 3D for a POSTERIOR file. An accessible tab list (arrow keys, Home, End); the chosen tab
 * is remembered per file, and a tab's content is mounted the first time it is shown and then only hidden,
 * so a running question is not lost when the user looks at the Explore tab again.
 */
export default function PostTabs({
  path,
  explore,
  decision,
  view3d,
}: {
  path: string;
  explore: ReactNode;
  decision: ReactNode;
  view3d: ReactNode;
}) {
  const [state, setState] = useState<Record<string, PerFile>>({});
  const base = useId();
  const current: PerFile = state[path] ?? { active: "explore", visited: ["explore"] };

  function choose(id: TabId, focus = false) {
    setState((s) => {
      const prev = s[path] ?? { active: "explore", visited: ["explore"] };
      return { ...s, [path]: { active: id, visited: prev.visited.includes(id) ? prev.visited : [...prev.visited, id] } };
    });
    if (focus) document.getElementById(`${base}-tab-${id}`)?.focus();
  }

  function onKeyDown(event: KeyboardEvent) {
    const i = TABS.findIndex((t) => t.id === current.active);
    let next = -1;
    if (event.key === "ArrowRight") next = (i + 1) % TABS.length;
    else if (event.key === "ArrowLeft") next = (i + TABS.length - 1) % TABS.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = TABS.length - 1;
    if (next < 0) return;
    event.preventDefault();
    const target = TABS[next];
    if (target !== undefined) choose(target.id, true);
  }

  const content: Record<TabId, ReactNode> = { explore, decision, "3d": view3d };
  return (
    <div className="post-tabs">
      <div role="tablist" aria-label="View of this posterior" className="tablist" onKeyDown={onKeyDown}>
        {TABS.map((t) => (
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
      {TABS.map((t) =>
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
