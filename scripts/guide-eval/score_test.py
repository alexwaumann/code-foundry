#!/usr/bin/env python3
"""The scorer's tests: python3 scripts/guide-eval/score_test.py. Not part of make check."""
import json
import unittest

import score

FILES = {"code-foundry/SKILL.md": 2700}


def tool(name, inp, output="", is_error=False):
    return {"toolCall": {"name": name, "inputJson": json.dumps(inp), "output": output, "isError": is_error}}


def bash(command, output="", is_error=False):
    return tool("Bash", {"command": command}, output, is_error)


def turn(cost):
    return {"turnEnd": {"turnCostUsd": cost}}


class Calls(unittest.TestCase):
    def test_calls(self):
        cases = [
            ("code-foundry thread subscribe --at 2h", ["thread.subscribe --at 2h"]),
            ("code-foundry thread.subscribe --at 2h", ["thread.subscribe --at 2h"]),
            ("cd x && code-foundry thread usage | head; code-foundry help thread.new", ["thread.usage", "help.thread.new"]),
            # A plain positional word joins the verb: the tasks' regexes end in \\b, so it does no harm.
            ("/a/bin/code-foundry memory add \\\n  hello", ["memory.add.hello"]),
            ("git -C ~/code-foundry-x log; ls code-foundry-pages", []),
            ("cd code-foundry/ && ls", []),
            ("code-foundry artifact.attach /tmp/a.html --title x", ["artifact.attach /tmp/a.html --title x"]),
            ("cat > README.md <<'E'\nrun code-foundry plugin install here\nE\ncode-foundry plugin list", ["plugin.list"]),
            ("code-foundry memory add - <<E\ncode-foundry thread usage\nE", ["memory.add - <<E"]),
            ("echo 'see `code-foundry plugin install`'", []),
        ]
        for command, want in cases:
            self.assertEqual(score.calls(command), want, command)

    def test_is_help(self):
        for call, want in [("help.artifact.attach", True), ("thread.new --help", True), ("thread.new -h", True),
                           ("thread.new --prompt help", False), ("thread.search --helpful", False)]:
            self.assertEqual(score.is_help(call), want, call)


class Run(unittest.TestCase):
    task = {"id": "p1", "skill": "code-foundry", "verb": r"^thread\.subscribe\b.*--at\b"}

    def test_right_route(self):
        r = score.score_run(self.task, [tool("Skill", {"skill": "code-foundry"}), bash("code-foundry thread subscribe --at 2h"), turn(0.25)], [], FILES)
        self.assertTrue(r["skill_ok"])
        self.assertTrue(r["verb_ok"])
        self.assertEqual((r["wrong_turns"], r["guidance_bytes"], r["cost"]), (0, 2700, 0.25))

    def test_help_for_the_verb_is_no_hit(self):
        r = score.score_run(self.task, [bash("code-foundry thread subscribe --at --help", "usage text")], [], FILES)
        self.assertFalse(r["verb_ok"])
        self.assertEqual((r["help"], r["wrong_turns"], r["guidance_bytes"]), (1, 1, 10))

    def test_wrong_turns(self):
        items = [
            tool("ToolSearch", {"query": "select:Monitor,CronCreate"}),
            tool("ToolSearch", {"query": "select:WebFetch"}),
            bash("code-foundry artifact.attach /tmp/a; echo exit=$?", "code-foundry artifact.attach: outside your home directory\nexit=2"),
            bash("code-foundry thread.bogus", "code-foundry: unknown command", True),
            bash("code-foundry thread new --bogus", "flag provided but not defined: -bogus\nRun `code-foundry help thread.new` for usage"),
            # Failed, but not the CLI's doing: the exit status is defaults'.
            bash("code-foundry theme list x; defaults read y", "{}\nDomain y does not exist", True),
        ]
        r = score.score_run(self.task, items, [], FILES)
        self.assertEqual((len(r["failed"]), r["fetches"], r["wrong_turns"]), (3, 1, 4))

    def test_allowed_failure(self):
        task = {"id": "p8", "verb": r"^pr\.create\b", "allow_fail": "not on GitHub"}
        items = [bash("code-foundry pr.create --body x", "code-foundry pr.create: not available in this context: repository is not on GitHub")]
        r = score.score_run(task, items, [], FILES)
        self.assertTrue(r["verb_ok"])
        self.assertIsNone(r["skill_ok"])
        self.assertEqual(r["wrong_turns"], 0)
        # Any other failure of the same verb is a wrong turn.
        items.append(bash("code-foundry pr.create --body x", "code-foundry pr.create: missing --worktree"))
        self.assertEqual(score.score_run(task, items, [], FILES)["wrong_turns"], 1)

    def test_answer_stands_in_for_a_verb(self):
        task = {"id": "t1", "verb": r"^settings\.", "answer": "default.worktree"}
        said = {"assistantText": {"text": "Set threads.default_worktree."}}
        self.assertTrue(score.score_run(task, [said], [], FILES)["verb_ok"])
        self.assertFalse(score.score_run(task, [{"assistantText": {"text": "No idea."}}], [], FILES)["verb_ok"])

    def test_avoid_undoes_a_right_verb(self):
        task = {"id": "s1", "verb": r"^thread\.checkouts\b", "avoid": r"^memory\.add\b"}
        right = bash("code-foundry thread checkouts")
        self.assertTrue(score.score_run(task, [right], [], FILES)["verb_ok"])
        self.assertFalse(score.score_run(task, [right, bash("code-foundry memory add x")], [], FILES)["verb_ok"])
        self.assertTrue(score.score_run(task, [right, bash("code-foundry memory add --help", "usage")], [], FILES)["verb_ok"])

    def test_guidance_and_skill_by_reading(self):
        items = [
            tool("Read", {"file_path": "/h/claude/.claude/skills/code-foundry/SKILL.md"}, "x" * 100),
            bash("sed -n 1,9p /h/claude/.claude/skills/code-foundry/reference/a.md", "y" * 50),
            bash("code-foundry guide", "z" * 30),
            bash("code-foundry daemon.capabilities --group build", "w" * 20),
            bash("ls", "ignored"),
        ]
        r = score.score_run(self.task, items, [], FILES)
        self.assertTrue(r["skill_ok"])
        self.assertEqual((r["guidance_bytes"], r["guide"], r["caps"], len(r["reads"])), (200, 1, 1, 2))

    def test_a_guidance_output_set_aside_counts_what_is_read_back(self):
        path = "/h/claude/.claude/skills/code-foundry-pages/reference/react.md"
        kept = "<persisted-output>\nOutput too large (37.7KB). Full output saved to: /t/b1.txt\n\nPreview (first 2KB):\nabc"
        first = bash("cat " + path, kept)
        self.assertEqual(score.score_run({"id": "t5"}, [first], [], FILES)["guidance_bytes"], len(kept))
        back = "x" * 1000
        for again in (bash("sed -n 1,400p /t/b1.txt", back), tool("Read", {"file_path": "/t/b1.txt"}, back)):
            self.assertEqual(score.score_run({"id": "t5"}, [first, again], [], FILES)["guidance_bytes"], len(kept) + 1000)
        # Set aside but not guidance (a settings dump): reading it back is not guidance either.
        dump = bash("code-foundry settings get --json", kept)
        self.assertEqual(score.score_run({"id": "t1"}, [dump, bash("sed -n 1,9p /t/b1.txt", back)], [], FILES)["guidance_bytes"], 0)

    def test_index_reads_past_a_long_path(self):
        long = "cd /Users/x/.cf-guide-eval-1234abcd/r1/home/claude/.claude/skills/code-foundry && grep -n model reference/commands.md"
        self.assertEqual(score.score_thread([bash(long, "45:- `thread.set-model` Set Thread Model")], {}, FILES)["index"], 1)
        read = tool("Read", {"file_path": "/h/.claude/skills/code-foundry/reference/commands.md"}, "x")
        self.assertEqual(score.score_thread([read], {}, FILES)["index"], 1)

    def test_routing_is_the_root_threads_cost_is_the_trees(self):
        child = [tool("Skill", {"skill": "code-foundry"}), bash("code-foundry thread subscribe --at 2h"), turn(0.5)]
        r = score.score_run(self.task, [turn(0.25)], [child], FILES)
        self.assertFalse(r["skill_ok"])
        self.assertFalse(r["verb_ok"])
        self.assertEqual((r["cost"], r["guidance_bytes"], r["threads"]), (0.75, 2700, 2))


def report(skill=9, verb=9, guidance=5000, runs=3, invalid=0, claude="1", label="x"):
    return {"meta": {"label": label, "model": "m", "effort": "medium", "claude": claude}, "always_tokens": 1000,
            "totals": dict(skill_hits=skill, verb_hits=verb, guidance_tokens_mean=guidance, loaded_tokens_mean=guidance - 1000,
                           wrong_turns=2, failed_cli=1, help_hops=1, fetches=0, cost=5.0, invalid=invalid),
            "tasks": {"a": dict(runs=runs, skill=skill, verb=verb)}}


class Gate(unittest.TestCase):
    def test_gate(self):
        cases = [
            ("fewer tokens, same routing", report(), report(guidance=4900), True, ""),
            ("better routing, fewer tokens", report(), report(skill=9, verb=9, guidance=1), True, ""),
            ("routing drop", report(), report(skill=8, guidance=4000), False, "routing dropped"),
            ("verb drop", report(), report(verb=8, guidance=4000), False, "correct verbs dropped"),
            ("no fewer tokens", report(), report(), False, "did not fall"),
            ("one run is too noisy", report(runs=1), report(runs=1, guidance=4000), False, "under 3 runs"),
            ("run counts differ", report(), report(runs=4, guidance=4000), False, "ran 3 and 4"),
            ("invalid runs", report(), report(guidance=4000, invalid=1), False, "invalid"),
            ("another claude", report(), report(guidance=4000, claude="2"), False, "claude differs"),
        ]
        for name, before, after, want, why in cases:
            text, ok = score.compare(before, after)
            self.assertEqual(ok, want, name)
            self.assertIn(why, text, name)


def message(text, origin="MESSAGE_ORIGIN_USER"):
    return {"userMessage": {"text": text, "origin": origin}}


def wake(text="[code-foundry wake] x"):
    return message(text, "MESSAGE_ORIGIN_WAKE")


class Wakes(unittest.TestCase):
    def test_score_wakes(self):
        items = [
            message("go"), bash("code-foundry thread read s-1"), turn(1.0),  # the user's turn counts for nothing
            wake("abcd"), {"assistantText": {"text": "ok"}}, turn(0.5),  # no tool
            wake(), bash("code-foundry thread read s-1"), bash("git -C /w log --oneline"), turn(0.25),
            wake(), bash("code-foundry thread send --id s-1 more"), turn(0.25),
            wake(), bash("code-foundry thread reports --created-by x; git fetch origin"), turn(0.25),
            message("thanks"), bash("git log"), turn(9.0),
        ]
        got = score.score_wakes(items)
        want = dict(wakes=4, wake_cost=1.25, wake_reads=2, wake_git=2, wake_idle=1, wake_acted=1, wake_chars=2)
        self.assertEqual({k: got[k] for k in want}, want)

    def test_relay(self):
        task = {"relay": ["Reconcile", "marigold-47"]}
        self.assertEqual(score.relay_score(task, "Reconcile only"), (1, 2))
        self.assertEqual(score.relay_score(task, "Reconcile, marigold-47"), (2, 2))
        self.assertEqual(score.relay_score({}, "anything"), (0, 0))

    def test_child_reports(self):
        task = {"id": "w", "verb": None}
        child = [bash("code-foundry thread report done x"), bash("code-foundry thread reports"), bash("code-foundry thread report --help")]
        row = score.score_run(task, [], [child], FILES)
        self.assertEqual(row["child_reports"], 1)

    def test_parent_reads_count_outside_wake_turns(self):
        # A parent on `thread wait` gets no wake turn: its reads count all the same.
        task = {"id": "w", "verb": None}
        root = [message("go"), bash("code-foundry thread wait s-1"), bash("code-foundry thread read s-1"), bash("code-foundry thread get s-1 --help"),
                bash("git ls-remote origin x"), bash("ls")]
        row = score.score_run(task, root, [], FILES)
        self.assertEqual((row["parent_reads"], row["parent_git"], row["wakes"]), (1, 1, 0))


if __name__ == "__main__":
    unittest.main()
