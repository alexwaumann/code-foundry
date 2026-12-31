import type { InstalledSkillView } from "@/api/skill";
import {
  Dialog,
  DialogBody,
  DialogButton,
  DialogButtons,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { runConfirmedSkill } from "@/stores/skillConfirm";
import { confirmCopy, type ConfirmAction } from "./model";

/**
 * Asks before Uninstall with the restart warning, then runs the command without the daemon
 * asking again (stores/skillConfirm.ts).
 */
export function ConfirmSkillDialog({ action, row, onClose }: { action: ConfirmAction; row: InstalledSkillView; onClose: () => void }) {
  const copy = confirmCopy(action, row);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent width={448} data-testid="skill-confirm" data-action={action}>
        <DialogHeader>
          <DialogTitle className="break-words">{copy.title}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <DialogDescription className="break-words">{copy.body}</DialogDescription>
        </DialogBody>
        <DialogButtons>
          <DialogButton onClick={onClose} data-testid="skill-confirm-cancel">Cancel</DialogButton>
          <DialogButton
            main
            destructive
            onClick={() => {
              onClose();
              void runConfirmedSkill(action, row);
            }}
            data-testid="skill-confirm-ok"
          >
            {copy.label}
          </DialogButton>
        </DialogButtons>
      </DialogContent>
    </Dialog>
  );
}
