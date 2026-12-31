# plugin: the example plugin Checklist (plugins/examples/checklist), installed and enabled.
once() {
	cf plugin install "$t/plugins/checklist" --enable --yes --follow=false >/dev/null
}
