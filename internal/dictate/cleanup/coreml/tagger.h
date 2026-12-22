#include <stdbool.h>
#include <stdint.h>

// Each returns false (NULL) on failure, with *error a message to free().

// Compiles the .mlpackage at package into compiled, which must not exist.
bool cf_tagger_compile(const char *package, const char *compiled, char **error);

// Loads the compiled model at compiled. The caller releases it.
void *cf_tagger_load(const char *compiled, char **error);

// Runs the model over n token ids. heads[i] receives n * widths[i] floats.
bool cf_tagger_run(void *tagger, const int32_t *ids, int n, float *const heads[5], const int widths[5], char **error);

void cf_tagger_release(void *tagger);
