import { useEffect, useRef, useState } from "react";
import { SearchIcon } from "lucide-react";
import { errorMessage } from "@/api/stream";
import { PathSuggestions, PickFolderButton } from "@/components/palette/pathCompletion";
import { usePathCompletion } from "@/components/palette/usePathListing";
import { Command, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { DialogButton, DialogButtons, DialogNotice } from "@/components/ui/dialog";
import { descendInto, entryPath, HOME_PREFIX, homeDisplay, homeRelative } from "@/palette/paths";
import { folderOfRepos, registerFolder } from "@/stores/addProject";
import { useAddProjectSession } from "./session";

/**
 * cmdk always highlights an item (the first, after each keystroke). This hidden one comes
 * first and stands for "no folder highlighted": Enter on it adds the typed path.
 */
const TYPED = "__typed";

/**
 * On this Mac: a path under home with the palette's folder completion (Tab, `/`, the
 * folder picker), added with project.add. The input's "~/" is permanent: what is
 * typed, pasted or picked is taken relative to home (homeRelative). A git repository adds
 * that repository, any other folder a project without git.
 *
 * A click on a folder (or Tab, or `/` on the highlighted one) opens it. Enter on a highlighted
 * folder adds it, as a row of the palette is picked; with none highlighted only ⌘Enter and Add
 * project add the typed path, as in every dialog.
 *
 * A folder that is not a git repository but has git repositories directly inside it is
 * not added at once: the dialog's next step asks how (FolderChoice), as a workspace of those
 * repositories (workspace.new --root) or as one plain project.
 */
export function LocalFolderTab({ active }: { active: boolean }) {
  const [path, setPath] = useState(HOME_PREFIX);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const session = useAddProjectSession();
  const choosing = session.folderChoice !== null;
  const rootRef = useRef<HTMLDivElement>(null);

  // Focus the path when the tab is shown (a click on the tab, or the dialog opening,
  // focuses something else first).
  useEffect(() => {
    if (!active) return;
    const raf = requestAnimationFrame(() => {
      rootRef.current?.querySelector("input")?.focus();
    });
    return () => {
      cancelAnimationFrame(raf);
    };
  }, [active]);

  // Whatever the line said goes: a refusal of the last Add too, which a caller's close then no longer answers with.
  const clearError = () => {
    setError(null);
    session.refusalGone();
  };

  const change = (v: string) => {
    setPath(homeRelative(v));
    clearError();
  };
  const { paths, host, handleKey, chooseFolder } = usePathCompletion({
    query: path,
    enabled: !busy && !choosing,
    rootRef,
    replace: (from, next) => {
      setPath((cur) => (cur === from ? homeRelative(next) : cur));
      clearError();
    },
  });

  const submit = async (value: string) => {
    const p = homeRelative(value.trim());
    if (homeDisplay(p) === "" || busy) {
      if (homeDisplay(p) === "") {
        clearError();
        setError("Type a folder path, or pick one.");
      }
      return;
    }
    setBusy(true);
    clearError();
    const folder = await folderOfRepos(p);
    if (folder) {
      setPath(p);
      session.setFolderChoice({ typed: p, repos: folder.childRepos.length });
      setBusy(false);
      return;
    }
    const refusal = await session.adding(async () => {
      const project = await registerFolder(p);
      return { what: { project: project.id }, notice: { title: `Added ${project.name}` } };
    }, "Could not add the folder");
    if (refusal !== null) {
      setError(refusal);
      setBusy(false);
    }
  };

  const focusInput = () => {
    rootRef.current?.querySelector("input")?.focus();
  };

  const open = (name: string) => {
    setPath(homeRelative(descendInto(path, name)));
    clearError();
    focusInput();
  };

  const pickFolder = async () => {
    try {
      const picked = await chooseFolder();
      if (picked) change(picked);
    } catch (err) {
      clearError();
      setError(errorMessage(err));
    }
    focusInput();
  };

  const typed = homeDisplay(path);
  /** The value of the row cmdk highlights: TYPED when no folder is. */
  const highlighted = () => rootRef.current?.querySelector("[cmdk-item][data-selected=true]")?.getAttribute("data-value") ?? TYPED;
  return (
    <div data-testid="add-project-local">
      <Command
        ref={rootRef}
        shouldFilter={false}
        loop
        defaultValue={TYPED}
        className="rounded-md border"
        onKeyDown={(e) => {
          handleKey(e);
          // Plain Enter with no folder highlighted adds nothing: ⌘Enter does, or Add project.
          if (e.key === "Enter" && !e.metaKey && !e.defaultPrevented && highlighted() === TYPED) e.preventDefault();
        }}
      >
        <CommandInput
          value={typed}
          onValueChange={change}
          disabled={busy}
          placeholder="path/to/folder"
          aria-label="Folder path under your home directory"
          className="-ml-2 font-mono"
          data-testid="add-project-local-input"
          data-path={path}
          leading={
            <>
              <SearchIcon className="size-4 shrink-0 opacity-50" aria-hidden />
              <span className="shrink-0 text-body font-mono text-cf-text-muted select-none" aria-hidden data-testid="add-project-local-prefix">
                {HOME_PREFIX}
              </span>
            </>
          }
          trailing={
            host ? (
              <PickFolderButton
                onClick={() => {
                  void pickFolder();
                }}
              />
            ) : undefined
          }
        />
        <CommandList className="max-h-64">
          <CommandItem
            value={TYPED}
            className="hidden"
            data-testid="add-project-local-typed"
            onSelect={() => {
              void submit(path);
            }}
          />
          <PathSuggestions
            paths={paths}
            onPick={(name) => {
              void submit(entryPath(path, name));
            }}
            onOpen={open}
          />
        </CommandList>
      </Command>
      {error && (
        <DialogNotice tone="error" className="whitespace-pre-wrap" data-testid="add-project-local-message">
          {error}
        </DialogNotice>
      )}
      <DialogButtons>
        <DialogButton disabled={busy} onClick={session.close} data-testid="add-project-local-cancel">
          Cancel
        </DialogButton>
        <DialogButton main disabled={typed === ""} pending={busy} pendingLabel="Adding…" onClick={() => void submit(path)} data-testid="add-project-local-submit">
          Add project
        </DialogButton>
      </DialogButtons>
    </div>
  );
}
