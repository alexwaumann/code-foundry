/**
 * Ember's names and state for the rest of the app: which thread is Ember's chat, whether Ember is
 * on, what its row and view are called, what it wants of the user. Nothing here draws.
 */
export { EMBER_INTERRUPTIONS, emberAttention, interruptions, type Interruptions } from "./lib/emberAttention";
export { splitTaskLinks } from "./lib/ember";
export {
  EMBER_ENABLED,
  emberThreadOf,
  getEmberAttentionId,
  getQuotedRequest,
  holdEmberBoard,
  useEmberEnabled,
  useEmberStore,
  useFlameState,
  useIsEmberThread,
  useShownEmberThreadId,
} from "./stores/ember";
export { EMBER_VIEW } from "./surfaces/emberTarget";
