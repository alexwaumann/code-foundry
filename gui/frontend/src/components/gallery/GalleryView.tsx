import { useCallback, useMemo } from "react";
import { DefaultView } from "@/components/plugin/DefaultView";
import { Opening } from "@/components/plugin/PluginSurface";
import type { LocationChange } from "@/pagelib/view";
import { setTabParams } from "@/shell/host";
import { usePluginsStore } from "@/stores/plugins";
import { galleryLocation, galleryPaths, parseGalleryImages } from "@/surfaces/galleryTarget";
import { GalleryTab } from "./GalleryTab";

/**
 * A Gallery tab: the file viewer chosen in Settings when it draws galleries and all of the images
 * (DefaultView), else the built-in file viewer, else the app's own GalleryTab. All images or none,
 * so that one tab never mixes two viewers. `open` is the image its page has open (params.open).
 * Which draws is known once the plugins are: until then neither starts, so that the original does
 * not show for a moment before the built-in.
 *
 * A re-open with other images is another instance of the page (gallery_target.go): DefaultView
 * watches again with the images, and the page goes on to the new instance once it has come.
 */
export function GalleryView({ tabId, base, images: raw, open }: { tabId: string; base: string; images: string; open: string | undefined }) {
  const paths = useMemo(() => galleryPaths(base, parseGalleryImages(raw)), [base, raw]);
  const path = galleryLocation(open, paths)?.path;
  const location = useMemo(() => (path ? { path } : null), [path]);
  const keep = useCallback(
    (change: LocationChange) => {
      if (change.path === undefined) return;
      setTabParams("current", tabId, (now) => {
        const { open: _, ...rest } = now;
        return change.path ? { ...rest, open: change.path } : rest;
      });
    },
    [tabId],
  );
  const loaded = usePluginsStore((s) => s.loaded);
  if (!loaded) return <Opening late />;
  return (
    <DefaultView view="file" tabId={tabId} target={`gallery:${tabId}`} images={paths} location={location} keep={keep}>
      <GalleryTab base={base} images={raw} />
    </DefaultView>
  );
}
