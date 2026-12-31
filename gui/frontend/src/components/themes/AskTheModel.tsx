import { useState } from "react";
import { WandSparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { askForTheme } from "@/stores/themeCards";
import { editorDirty, leaveEditor } from "@/stores/themeEditor";

/**
 * "Ask the model" in the Themes page's control bar: it opens a new thread's composer in no
 * project, filled in to ask for a theme (composer.open), where the user goes on in their words,
 * attaches a picture if they like, and sends. The thread is where they refine it. A failure is
 * toasted by the command, and the page stays.
 */
export function AskTheModel() {
  const [opening, setOpening] = useState(false);
  const ask = async () => {
    if (opening) return;
    setOpening(true);
    try {
      // The composer opens in place of the page, and the model never sees the draft: unsaved edits are asked about first.
      if (editorDirty() && !(await leaveEditor("They are not saved, and the model does not see them: asking opens a new thread and leaves the editor."))) return;
      await askForTheme();
    } finally {
      setOpening(false);
    }
  };
  return (
    <Button
      variant="ghost"
      size="sm"
      className="ml-auto text-cf-text-muted"
      disabled={opening}
      data-testid="themes-ask"
      onClick={() => {
        void ask();
      }}
    >
      <WandSparkles aria-hidden />
      Ask the model
    </Button>
  );
}
