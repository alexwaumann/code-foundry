import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { TAG_NODE } from "./tagContext";
import "./tagLanding.css";

/** Only explicit picks set this meta to the new atom's position. Undo and draft loads don't. */
export const tagLandingKey = new PluginKey<DecorationSet>("tagLanding");

export const TagLanding = Extension.create({
  name: "tagLanding",
  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key: tagLandingKey,
        state: {
          init: () => DecorationSet.empty,
          apply(tr, previous) {
            const pos = tr.getMeta(tagLandingKey) as number | null | undefined;
            if (pos === null) return DecorationSet.empty;
            if (pos !== undefined && tr.doc.nodeAt(pos)?.type.name === TAG_NODE) {
              return DecorationSet.create(tr.doc, [Decoration.node(pos, pos + 1, { class: "cf-tag-landing" }, {})]);
            }
            const mapped = previous.map(tr.mapping, tr.doc);
            const { from, to, empty } = tr.selection;
            return !empty && mapped.find(from, to).some((d) => d.from < to && d.to > from) ? DecorationSet.empty : mapped;
          },
        },
        props: {
          decorations: (state) => tagLandingKey.getState(state),
        },
        view() {
          let timer: ReturnType<typeof setTimeout>;
          return {
            update(view, prev) {
              // Mapping through typing keeps the same decoration spec. Only a new pick restarts the clock.
              const tag = tagLandingKey.getState(view.state)?.find()[0];
              if (tag?.spec === tagLandingKey.getState(prev)?.find()[0]?.spec) return;
              clearTimeout(timer);
              if (!tag) return;
              const reduced = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
              timer = setTimeout(() => {
                view.dispatch(view.state.tr.setMeta(tagLandingKey, null));
              }, reduced ? 300 : 320);
            },
            destroy() {
              clearTimeout(timer);
            },
          };
        },
      }),
    ];
  },
});
