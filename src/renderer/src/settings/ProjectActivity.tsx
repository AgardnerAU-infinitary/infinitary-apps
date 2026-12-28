import * as m from "@shared/i18n/messages.generated";
import { useState } from "react";
import { useProjectFocus } from "../app/projectFocus";
import { Button } from "../design";
import { RowTitle } from "./RowTitle";

/**
 * Whether the project is in the top bar's row or in Inactive at its end, and
 * the one press that changes it (design skill `components/projects/ProjectPage`,
 * "Active or Inactive"). It reads the board the top bar reads, so the two
 * never disagree, and draws nothing until that board is read.
 */
export function ProjectActivity({ projectId }: { projectId: string }) {
  const { pills } = useProjectFocus();
  const [saving, setSaving] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const project = pills?.projects.find((each) => each.id === projectId);
  if (!project) return null;
  const inactive = project.inactive === true;

  const move = () => {
    setSaving(true);
    setRefusal(null);
    window.infinitary.projects
      .setInactive(projectId, !inactive)
      .catch((caught: unknown) =>
        setRefusal(caught instanceof Error ? caught.message : String(caught)),
      )
      .finally(() => setSaving(false));
  };

  return (
    <div
      data-project-activity={inactive ? "inactive" : "active"}
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 12,
        padding: "10px 0",
        borderTop: "1px solid var(--line-1)",
        flexWrap: "wrap",
      }}
    >
      <div style={{ minWidth: 0, flex: 1 }}>
        <RowTitle
          title={inactive ? m.settingsProjectsInactive() : m.settingsProjectsActive()}
          note={m.settingsProjectsInactiveNote()}
        />
        {refusal && (
          <div
            role="alert"
            style={{ fontSize: "var(--text-xs)", color: "var(--danger)", paddingTop: 4 }}
          >
            {refusal}
          </div>
        )}
      </div>
      <Button variant="secondary" size="sm" disabled={saving} onClick={move}>
        {inactive ? m.shellProjectRestore() : m.shellProjectMoveInactive()}
      </Button>
    </div>
  );
}
