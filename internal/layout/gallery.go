package layout

// GalleryOpenParam is the param of a Gallery tab with the image that a plugin's page has open
// (gui/frontend/src/components/gallery/GalleryView.tsx).
const GalleryOpenParam = "open"

// keepGalleryOpen gives req the image that the open Gallery tab same has open: a thread that
// opens the gallery again with one image more leaves the user on the image they were at. The
// window shows it only while it is one of the new images.
func keepGalleryOpen(same, req *Tab) {
	if same.Kind != "gallery" || req.Params == nil {
		return
	}
	if open := same.Params[GalleryOpenParam]; open != "" && req.Params[GalleryOpenParam] == "" {
		req.Params[GalleryOpenParam] = open
	}
}
