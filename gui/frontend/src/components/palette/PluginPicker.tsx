import { createElement, memo, useMemo, useState } from "react";
import { pluginIcon } from "@/components/plugin/icons";
import { pickerHits, type PickerHit } from "@/lib/pickerItems";
import { pickRow, useGotoPickStore } from "@/stores/gotoPick";
import { GotoList, GotoRow, MatchedText, PickLead } from "./GotoList";

/** One row: the plugin's icon (an empty slot without one), its name with the query's match, its muted text on the right, greyed with why when it cannot be picked. */
const PickerItem = memo(function PickerItem({ hit }: { hit: PickerHit }) {
  const { row, match } = hit;
  return (
    <GotoRow
      icon={row.icon !== "" && createElement(pluginIcon(row.icon), { className: "size-4 shrink-0 text-cf-icon-muted", "aria-hidden": true })}
      label={<MatchedText text={row.name} match={match} />}
      {...(row.detail !== "" && { meta: row.detail })}
      dimmed={row.disabled || false}
    />
  );
});

/**
 * A plugin's pick (picker.show, stores/gotoPick pickForCaller): its own rows on the go-to pages'
 * list, under their groups' titles, filtered by name as Go to Thread is (lib/pickerItems). Enter
 * or a click picks the row for the plugin, and a greyed row is not picked, nor highlighted at the
 * start; Escape closes the pick.
 */
export function PluginPicker() {
  const pick = useGotoPickStore((s) => s.pick);
  const [query, setQuery] = useState("");
  const rows = pick?.items;
  const hits = useMemo(() => pickerHits(rows ?? [], query), [rows, query]);
  const grouped = rows?.some((r) => r.group !== "") === true;
  const title = pick?.purpose ?? "";
  return (
    <GotoList<PickerHit>
      page="picker"
      items={hits}
      keyOf={(h) => h.row.id}
      renderItem={(h) => <PickerItem hit={h} />}
      onOpen={(h) => {
        if (h.row.disabled === "") pickRow(h.row.id);
      }}
      pickable={(h) => h.row.disabled === ""}
      query={query}
      onQueryChange={setQuery}
      placeholder={pick?.placeholder || "Search…"}
      label={title || "Pick"}
      empty={query.trim() !== "" ? "Nothing matches." : "Nothing to pick."}
      lead={<PickLead kind="row" caller="" purpose={title} />}
      enter="pick"
      {...(grouped && { groupOf: (h: PickerHit) => h.row.group })}
    />
  );
}
