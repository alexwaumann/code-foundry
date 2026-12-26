import { jsx as _jsx } from "react/jsx-runtime";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { useView, view as page } from "@cf/view";
import { Gallery } from "./gallery.js";
import { Viewer } from "./viewer.js";
// The app may give this page another file while it is up. Another instance is another file, and
// the key drops all that belongs to the one before. What outlives it is in the reader's shared
// choices, or in a draft, which the app keeps with the file.
function App() {
    const view = useView();
    if (view?.model.images) {
        const location = view.location;
        return _jsx(GalleryTab, { instance: view.instance, title: view.model.title ?? "", images: view.model.images, location: location }, view.instance);
    }
    if (!view?.model.path)
        return null;
    return _jsx(Viewer, { model: view.model, path: view.model.path, location: view.location ?? null }, view.instance);
}
// The app's Gallery tab keeps the image open, so that it is there again after a restart; a page
// that the app shows without one (undefined) keeps it here.
function GalleryTab({ instance, title, images, location }) {
    const [own, setOwn] = useState(null);
    const inApp = location !== undefined;
    const open = inApp ? (location?.path ?? null) : own;
    const onOpen = (path) => {
        if (inApp)
            page.setLocation?.({ path }, instance);
        else
            setOwn(path);
    };
    return _jsx(Gallery, { title: title, images: images, open: open, onOpen: onOpen });
}
createRoot(document.getElementById("app")).render(_jsx(App, {}));
