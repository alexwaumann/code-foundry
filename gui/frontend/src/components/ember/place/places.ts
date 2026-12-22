/** What decides where Ember lives, read from the stores when it is asked for. */
export interface Now {
  /** Ember is on and has its thread. */
  on: boolean;
  /** Its chat is the selected one. */
  chat: boolean;
  /** The composer the user is writing in, by the id of its place. */
  typing: string | null;
}

interface Kind {
  /** In the sidebar, where Ember lives while its chat is not selected. It leaves coals there. */
  home: boolean;
  /** How much Ember would like to be here now. 0 is not at all, and the highest one wins. */
  rank: (now: Now, id: string) => number;
}

/**
 * Every place Ember can live in. A new one is a line here and an <EmberPlace> of that
 * name where it is drawn: the flight, the crouch and the handing over come with it.
 */
export const PLACES = {
  row: { home: true, rank: () => 1 },
  rail: { home: true, rank: () => 1 },
  header: { home: false, rank: ({ chat }) => chat ? 2 : 0 },
  /** The top edge of its chat's composer, while the user writes there. */
  composer: { home: false, rank: ({ chat, typing }, id) => chat && typing === id ? 3 : 0 },
  perch: { home: false, rank: ({ chat }) => chat ? 4 : 0 },
} satisfies Record<string, Kind>;

export type PlaceName = keyof typeof PLACES;

/** One place on the page. Two panes can each have a header of the same chat. */
export interface Place {
  readonly id: string;
  readonly name: PlaceName;
  readonly el: HTMLElement;
  /** Its pane has the focus. */
  focused: boolean;
}

export const isHome = (name: PlaceName) => PLACES[name].home;

export interface Choice {
  /** Where Ember should be, of the places there are. */
  goal: Place | null;
  /** Its chat is selected and has no place for it yet. The goal is only where it waits. */
  awaited: boolean;
}

/**
 * The place for Ember now. Of two alike it is the focused pane's, then the one Ember has
 * already. `fits` is only asked about a place that would win, since it may measure the page.
 */
export function choose(places: Iterable<Place>, now: Now, at: Place | null, fits: (place: Place) => boolean = () => true): Choice {
  if (!now.on) return { goal: null, awaited: false };
  let goal: Place | null = null;
  let best = 0;
  for (const place of places) {
    // The preference between two alike stays below the step from one rank to the next.
    const rank = PLACES[place.name].rank(now, place.id);
    const score = rank && rank + (place.focused ? .5 : 0) + (place.id === at?.id ? .25 : 0);
    if (score <= best || !fits(place)) continue;
    best = score;
    goal = place;
  }
  return { goal, awaited: now.chat && (!goal || isHome(goal.name)) };
}

/**
 * Whether Ember flies from one to the other. Between the row and the rail the sidebar
 * itself changes, and a perch comes after the chat's other places only when a reset has
 * emptied the chat: Ember comes up new there.
 */
export function flies(from: PlaceName, to: PlaceName): boolean {
  return !(isHome(from) && isHome(to)) && !(to === "perch" && !isHome(from));
}
