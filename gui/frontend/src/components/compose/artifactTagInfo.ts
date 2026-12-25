import { namedTagLabel } from "@/lib/namedTags";
import { useArtifact } from "@/stores/artifacts";
import { registerNamedTagInfo } from "./namedTagInfo";

const KIND = { page: "Page", document: "Document", images: "Images" } as const;

/** An artifact's tag: its current title; the tooltip says what it is, and its file. */
registerNamedTagInfo("artifact", (id, label) => {
  const a = useArtifact(id);
  if (!a) {
    const name = namedTagLabel(label, id);
    return { name, known: false, tip: a === null ? "Artifact not found" : "Artifact", detail: "", ariaLabel: `Artifact ${name}${a === null ? ", not found" : ""}` };
  }
  const name = namedTagLabel(a.title, id);
  const file = a.files.length === 1 ? (a.files[0] ?? "") : `${String(a.files.length)} images`;
  return { name, known: true, tip: KIND[a.kind], detail: file, ariaLabel: `${KIND[a.kind]} ${name}` };
});
