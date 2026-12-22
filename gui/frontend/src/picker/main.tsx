/** The page of the picker of recent dictations (Picker.tsx), a Vite input of its own. */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../index.css";
import { onPickerData, type PickerData } from "@/api/picker";
import { getPublishedTheme } from "@/api/ui";
import { setPageTheme } from "@/lib/pageTheme";
import { Picker } from "./Picker";

/** How long the panel may wait for the theme: one that is a change behind beats a late panel. */
const THEME_WAIT_MS = 250;

document.body.style.background = "transparent";

const el = document.getElementById("root");
if (!el) throw new Error("missing #root");
const root = createRoot(el);

const show = (data: PickerData | null) => {
  root.render(
    <StrictMode>
      <Picker data={data} />
    </StrictMode>,
  );
};

const theme = () =>
  getPublishedTheme().then(setPageTheme, (err: unknown) => {
    console.warn("picker theme", err);
  });
let latest: PickerData | null = null;
let shown = 0;

// Ready for the first opening, then read again at each: the user may have picked another theme.
void theme();
onPickerData((data) => {
  latest = data;
  if (data === null || data.round === shown) {
    show(data);
    return;
  }
  shown = data.round;
  const late = new Promise((resolve) => setTimeout(resolve, THEME_WAIT_MS));
  void Promise.race([theme(), late]).then(() => {
    show(latest);
  });
});
