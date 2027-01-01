import { useRef, useState } from "react";
import { FolderOpen, FolderPlus } from "lucide-react";
import { errorMessage, isAbort } from "@/api/stream";
import { GithubMark } from "@/components/icons/GithubMark";
import { DialogContent, DialogDescription, DialogHeader, DialogStep, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { notify } from "@/lib/notify";
import { useBeforeClose, useDialogShown, type DialogRenderProps } from "@/lib/openDialog";
import { runAsked, type AskedAnswer, type AskedRun } from "@/stores/askedOpenDialog";
import { selectAddedProject, type AddProjectTab, type FolderChoiceAsk } from "@/stores/addProject";
import { showWorkspacePage } from "@/stores/projectsPage";
import { deleteCreatedProject } from "@/stores/publish";
import { FolderChoiceStep } from "./FolderChoice";
import { GitHubTab } from "./GitHubTab";
import { LocalFolderTab } from "./LocalFolderTab";
import { NewTab } from "./NewTab";
import { RefusedPublishStep } from "./RefusedPublishStep";
import { AddProjectSessionContext, type Added, type AddProjectSession, type NewProjectStep } from "./session";

const tabs: { id: AddProjectTab; label: string; icon: typeof FolderPlus }[] = [
  { id: "new", label: "New", icon: FolderPlus },
  { id: "local", label: "On this Mac", icon: FolderOpen },
  { id: "github", label: "GitHub", icon: GithubMark as typeof FolderPlus },
];

export interface AddProjectProps {
  /** The tab it opens on. */
  tab: AddProjectTab;
  /**
   * Opened by project.add's intent (a page's click, a thread or the CLI): what it adds is not shown
   * on the Projects page, so the window stays where it is, and a toast says what was added.
   */
  stay: boolean;
  /** The repository the GitHub tab opens on, looked up. */
  repo: string | null;
  /** The caller's project.add with ask that waits for what the user adds (stores/askedOpenDialog.ts); null for none. */
  asked: AskedAnswer | null;
}

/**
 * The Add Project dialog (project.add's presenter): New, On this Mac, GitHub, and the two
 * questions that can follow, as steps of the same dialog: a publish that GitHub refused, and how
 * to add a folder that holds repositories. Each opening starts fresh. Closing it cancels a clone
 * in flight and keeps a project the New tab made. It cannot close while the New tab creates,
 * publishes or deletes.
 */
export function AddProjectDialog({ props, resolve, cancel }: DialogRenderProps<AddProjectProps, void>) {
  const { stay, repo, asked } = props;
  const [tab, setTab] = useState<AddProjectTab>(props.tab);
  const [step, setStepState] = useState<NewProjectStep>({ created: null, busy: null, refused: null });
  const [folderChoice, setFolderChoice] = useState<FolderChoiceAsk | null>(null);
  // What a close reads at once, before the next render: Escape right after Create still finds it busy.
  const now = useRef(step);
  const shown = useDialogShown();

  const setStep = (next: Partial<NewProjectStep>) => {
    if (!shown()) return;
    now.current = { ...now.current, ...next };
    setStepState(now.current);
  };
  // What was added shows, also once the dialog has gone (the user closed it while the daemon added):
  // only the close is the dialog's.
  const show = ({ what, notice }: Added) => {
    if (stay) notify({ level: "success", ...notice });
    if (shown()) resolve();
    if (stay) return;
    if ("project" in what) selectAddedProject(what.project);
    // Its cursor on the new card, once the card is there.
    else showWorkspacePage(what.workspace);
  };
  const answerOf = ({ what }: Added) => ("project" in what ? `project:${what.project}` : `workspace:${what.workspace}`);
  const adding: AddProjectSession["adding"] = async (run, failed) => {
    const end = await runAsked(
      asked,
      async (): Promise<AskedRun<Added>> => {
        try {
          return { ok: true, value: await run() };
        } catch (err) {
          return { ok: false, refusal: isAbort(err) ? null : errorMessage(err) };
        }
      },
      { shows: shown, failed, answer: answerOf },
    );
    if (end.ok) {
      show(end.value);
      return null;
    }
    return shown() ? end.refusal : null;
  };
  // The New tab cannot be closed while it creates, so its project is answered here, not by a
  // runAsked; one that finishes after the dialog was taken back says nothing.
  const finishNew: AddProjectSession["finishNew"] = (project, description) => {
    if (!shown()) return;
    const a: Added = { what: { project: project.id }, notice: { title: `Created ${project.name}`, ...(description ? { description } : {}) } };
    asked?.answer("done", answerOf(a));
    show(a);
  };
  const session: AddProjectSession = {
    ...step,
    repo,
    folderChoice,
    setStep,
    setFolderChoice,
    working: (on) => {
      asked?.working(on);
    },
    adding,
    refusalGone: () => {
      asked?.showing(null);
    },
    finishNew,
    deleteCreated: async (project) => {
      setStep({ busy: "delete" });
      try {
        await deleteCreatedProject(project.id);
      } finally {
        setStep({ busy: null });
      }
      if (shown()) {
        // Nothing was added: the caller hears that, and the close keeps nothing.
        asked?.answer("declined");
        resolve();
      }
      notify({ level: "info", title: `Deleted ${project.name}`, description: "Its folder is in the Trash." });
    },
    close: cancel,
  };

  // Escape, the overlay and Cancel all come here, on every step. A project the New tab made (its
  // publish refused) stays on this Mac, as Keep it on this Mac does: closing never deletes it, so
  // nothing has to ask, and the caller hears that it was added.
  useBeforeClose(() => {
    const { busy, created } = now.current;
    if (busy !== null) return false;
    if (created) {
      finishNew(created);
      // finishNew closed it, with what was made as its answer.
      return false;
    }
    return true;
  });

  const refused = step.refused !== null;
  const choosing = folderChoice !== null;
  return (
    <AddProjectSessionContext.Provider value={session}>
      <DialogContent width="md" data-testid="add-project-dialog" data-tab={tab} data-step={refused ? "refused" : choosing ? "folder" : "tabs"}>
        <DialogHeader>
          <DialogTitle>Add project</DialogTitle>
          <DialogDescription className="sr-only">Start a new project, add a folder on this Mac, or clone a repository from GitHub.</DialogDescription>
        </DialogHeader>
        <DialogStep shown={!refused && !choosing}>
          <Tabs
            value={tab}
            onValueChange={(v) => {
              setTab(v as AddProjectTab);
            }}
            className="mt-4 gap-4"
          >
            <TabsList className="w-full" data-testid="add-project-tabs">
              {tabs.map(({ id, label, icon: Icon }) => (
                <TabsTrigger key={id} value={id} data-testid={`add-project-tab-${id}`}>
                  <Icon aria-hidden />
                  {label}
                </TabsTrigger>
              ))}
            </TabsList>
            {/* Kept mounted when hidden, so what was typed survives a tab switch; inert, so that ⌘Enter finds the main button that shows. */}
            <TabsContent value="new" forceMount inert={tab !== "new"} className="data-[state=inactive]:hidden">
              <NewTab active={tab === "new"} />
            </TabsContent>
            <TabsContent value="local">
              <LocalFolderTab active={tab === "local"} />
            </TabsContent>
            {/* Kept mounted when hidden, so switching tabs does not cancel a clone. */}
            <TabsContent value="github" forceMount inert={tab !== "github"} className="data-[state=inactive]:hidden">
              <GitHubTab active={tab === "github"} />
            </TabsContent>
          </Tabs>
        </DialogStep>
        <DialogStep shown={refused} data-testid="add-project-refused-step">
          <RefusedPublishStep />
        </DialogStep>
        <DialogStep
          shown={choosing}
          onBack={() => {
            setFolderChoice(null);
          }}
          data-testid="add-project-choice-step"
        >
          <FolderChoiceStep />
        </DialogStep>
      </DialogContent>
    </AddProjectSessionContext.Provider>
  );
}
