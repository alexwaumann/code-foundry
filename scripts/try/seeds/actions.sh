# actions: the app project's actions: Test, which fails and has run once, and Serve, which runs
# until it is stopped.
# needs: projects
once() {
	local app
	app=$(sample_repo sample/app)
	cf action add Test --project app --icon test --mode background \
		--command 'echo "running 4 tests"; echo "3 passed, 1 failed: sidebar filter keeps its text"; exit 1' >/dev/null
	cf action add Serve --project app --icon play --mode terminal \
		--command 'echo "Serving on http://127.0.0.1:8080"; sleep 3600' >/dev/null
	cf action run Test --worktree "$app" --mode background --wait >/dev/null 2>&1 || true
}
