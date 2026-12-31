import { DialogDescription, DialogHeader, DialogSubtitle, DialogTitle } from "@/components/ui/dialog";
import { RepoRef } from "./RepoRef";

/**
 * The pull request dialogs' header, three lines: what the dialog does ("Merge pull request"), then
 * the pull request, `owner/repo #number` muted and its title in the text's colour, which reads as
 * the name of what is acted on. `testId` prefixes each line's test id: `-title`, `-repo`,
 * `-pr-title`.
 */
export function PrDialogHeading({ heading, slug, number, prTitle, testId }: { heading: string; slug: string; number: number; prTitle: string; testId: string }) {
  return (
    <DialogHeader>
      <DialogTitle data-testid={`${testId}-title`}>{heading}</DialogTitle>
      <DialogSubtitle>
        <span data-testid={`${testId}-repo`}>
          <RepoRef slug={slug} number={number} />
        </span>
        <DialogDescription className="text-cf-text" data-testid={`${testId}-pr-title`}>
          {prTitle}
        </DialogDescription>
      </DialogSubtitle>
    </DialogHeader>
  );
}
