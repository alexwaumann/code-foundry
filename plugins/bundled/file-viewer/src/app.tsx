import { useState } from "react";
import { createRoot } from "react-dom/client";
import { useView, view as page, type GalleryImage, type GalleryLocation } from "@cf/view";
import { Gallery } from "./gallery.js";
import { Viewer } from "./viewer.js";

// The app may give this page another file while it is up. Another instance is another file, and
// the key drops all that belongs to the one before. What outlives it is in the reader's shared
// choices, or in a draft, which the app keeps with the file.
function App() {
  const view = useView();
  if (view?.model.images) {
    const location = view.location as GalleryLocation | null | undefined;
    return <GalleryTab key={view.instance} instance={view.instance} title={view.model.title ?? ""} images={view.model.images} location={location} />;
  }
  if (!view?.model.path) return null;
  return <Viewer key={view.instance} model={view.model} path={view.model.path} location={view.location ?? null} />;
}

// The app's Gallery tab keeps the image open, so that it is there again after a restart; a page
// that the app shows without one (undefined) keeps it here.
function GalleryTab({ instance, title, images, location }: { instance: string; title: string; images: readonly GalleryImage[]; location: GalleryLocation | null | undefined }) {
  const [own, setOwn] = useState<string | null>(null);
  const inApp = location !== undefined;
  const open = inApp ? (location?.path ?? null) : own;
  const onOpen = (path: string | null) => {
    if (inApp) page.setLocation?.({ path }, instance);
    else setOwn(path);
  };
  return <Gallery title={title} images={images} open={open} onOpen={onOpen} />;
}

createRoot(document.getElementById("app")!).render(<App />);
