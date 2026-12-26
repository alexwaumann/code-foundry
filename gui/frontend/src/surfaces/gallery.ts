import { createElement } from "react";
import { Images } from "lucide-react";
import { GalleryView } from "@/components/gallery/GalleryView";
import { GALLERY_KIND } from "./galleryTarget";
import type { SurfaceSpec } from "./types";

/**
 * Gallery: a set of images a thread shows, as a grid that opens one image over a filmstrip, drawn
 * by the file viewer (components/gallery/GalleryView.tsx). Never listed and no hotkey: the daemon
 * opens its tab, for file.open --images one per title and for artifact.open one per artifact:
 * params { title, images, project, base, artifact } (surfaces/galleryTarget.ts), and open, the
 * image that a plugin's page has open (GalleryView).
 */
export const gallerySurface: SurfaceSpec = {
  kind: GALLERY_KIND,
  title: "Gallery",
  icon: Images,
  available: () => "hidden",
  render: (tab) => createElement(GalleryView, { tabId: tab.id, base: tab.params.base ?? "", images: tab.params.images ?? "", open: tab.params.open }),
  openDefault: () => null,
};
