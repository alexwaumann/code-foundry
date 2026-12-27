/** Ember's fixtures, for the tests of the rest of the app that show Ember beside what they test. */
export { EMBER_THREAD, EmberWorld, putEmberThread, setEmberEnabled } from "./test/emberBoard";
export type { EmberBoardView } from "./api/ember";
export { watchEmberBoard } from "./api/ember";
export { messageQuote, workQuote } from "./lib/emberReply";
/** Ember's reset api as a module, for a test that spies on what the reset section calls. */
export * as emberResetApi from "./api/emberReset";
