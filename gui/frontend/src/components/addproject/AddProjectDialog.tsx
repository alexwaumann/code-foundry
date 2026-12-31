import { FolderOpen, FolderPlus } from "lucide-react";
import { GithubMark } from "@/components/icons/GithubMark";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogStep, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { closeAddProject, setAddProjectTab, setFolderChoice, useAddProjectStore, type AddProjectTab } from "@/stores/addProject";
import { FolderChoiceStep } from "./FolderChoice";
import { GitHubTab } from "./GitHubTab";
import { LocalFolderTab } from "./LocalFolderTab";
import { NewTab } from "./NewTab";
import { RefusedPublishStep } from "./RefusedPublishStep";

const tabs: { id: AddProjectTab; label: string; icon: typeof FolderPlus }[] = [
  { id: "new", label: "New", icon: FolderPlus },
  { id: "local", label: "On this Mac", icon: FolderOpen },
  { id: "github", label: "GitHub", icon: GithubMark as typeof FolderPlus },
];

/**
 * The Add Project dialog (project.add's presenter): New, On this Mac, GitHub, and the two
 * questions that can follow, as steps of the same dialog: a publish that GitHub refused, and how
 * to add a folder that holds repositories. Each opening starts fresh. Closing it cancels a clone
 * in flight and keeps a project the New tab made. It cannot close while the New tab creates,
 * publishes or deletes.
 */
export function AddProjectDialog() {
  const open = useAddProjectStore((s) => s.open);
  const tab = useAddProjectStore((s) => s.tab);
  const seq = useAddProjectStore((s) => s.seq);
  const refused = useAddProjectStore((s) => s.refused !== null);
  const choosing = useAddProjectStore((s) => s.folderChoice !== null);
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) closeAddProject();
      }}
    >
      <DialogContent width={560} data-testid="add-project-dialog" data-tab={tab} data-step={refused ? "refused" : choosing ? "folder" : "tabs"}>
        <DialogHeader>
          <DialogTitle>Add project</DialogTitle>
          <DialogDescription className="sr-only">Start a new project, add a folder on this Mac, or clone a repository from GitHub.</DialogDescription>
        </DialogHeader>
        <DialogStep shown={!refused && !choosing}>
          <Tabs
            key={seq}
            value={tab}
            onValueChange={(v) => {
              setAddProjectTab(v as AddProjectTab);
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
              <NewTab active={open && tab === "new"} />
            </TabsContent>
            <TabsContent value="local">
              <LocalFolderTab active={open && tab === "local"} />
            </TabsContent>
            {/* Kept mounted when hidden, so switching tabs does not cancel a clone. */}
            <TabsContent value="github" forceMount inert={tab !== "github"} className="data-[state=inactive]:hidden">
              <GitHubTab active={open && tab === "github"} />
            </TabsContent>
          </Tabs>
        </DialogStep>
        <DialogStep shown={refused} data-testid="add-project-refused-step">
          <RefusedPublishStep key={seq} />
        </DialogStep>
        <DialogStep
          shown={choosing}
          onBack={() => {
            setFolderChoice(null);
          }}
          data-testid="add-project-choice-step"
        >
          <FolderChoiceStep key={seq} />
        </DialogStep>
      </DialogContent>
    </Dialog>
  );
}
