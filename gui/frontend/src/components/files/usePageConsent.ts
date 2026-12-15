import { useState } from "react";
import type { PageAccessView } from "@/api/page";
import { answerPage, changePageTrust } from "@/stores/pageAnswers";

/** Bind the question to the entry that asked, including in a lightbox.
 * A manually trusted file needs a separate bridge answer, kept across edits. */
export function usePageConsent(access: PageAccessView | null | undefined) {
  const [askedBy, setAskedBy] = useState("");
  const [answering, setAnswering] = useState(false);
  const consent = access?.trustState === "sandbox" ? undefined : access?.consent;
  const id = access?.documentId || access?.path;
  const asking = !!id && askedBy === id && !access.artifactSdk && consent === "not-asked";
  const ask = () => {
    if (id && consent === "not-asked") setAskedBy(id);
  };
  const answer = (allow: boolean) => {
    if (!access?.path || access.trustState === "sandbox" || answering) return;
    setAnswering(true);
    const result = access.trustState === "manual"
      ? changePageTrust(access, allow ? "allow-bridge" : "deny-bridge")
      : answerPage(access.path, allow);
    void result.finally(() => { setAnswering(false); });
  };
  return { consent, asking, answering, ask, answer };
}
