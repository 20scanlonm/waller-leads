"""Tell a person when something in the daily run breaks.

    python -m wl.alert        # in the daily run, after every other step

Problems come from two places: sources that failed several runs in a row (state/alerts.md, written by wl.run) and
steps of the run that failed (passed in by the workflow as STEP_<NAME>=failure). They're saved to state/problems.json,
which the app shows on its Results page and in the Monday summary.

With GH_TOKEN set (the workflow passes its own token), it also keeps one GitHub issue up to date, labeled
"lead-sources": opened when something breaks, commented when the problems change, closed when everything works again.
GitHub emails everyone watching the repository about new issues and comments, which by default includes its owner.
"""

from __future__ import annotations

import json
import os
import subprocess
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
STATE = ROOT / "state"
LABEL = "lead-sources"
TITLE = "Waller Leads: part of the daily run needs a look"
STEP_NAMES = {
    "COLLECT": "Collecting public records",
    "READER": "Reading new documents with AI",
    "SWEEP": "The weekly news sweep",
    "PLANSETS": "Reading names off plan drawings",
    "RESEARCH": "Researching who's behind the leads",
}
FIXES = ("How to fix: a source usually breaks because its website moved a page. Open the Actions tab, open the latest "
         "\"Collect public records\" run, and read the step that failed. The source list is collectors/sources.yaml.")


def problems(env: dict | None = None) -> list[str]:
    env = env if env is not None else dict(os.environ)
    out = []
    alerts = STATE / "alerts.md"
    if alerts.exists():
        for line in alerts.read_text().splitlines():
            line = line.strip().lstrip("-").strip().replace("**", "")
            if line and line != "No alerts.":
                out.append(line)
    # The checks run first; when they fail, every later step is skipped, so without this nobody would hear about it.
    if env.get("STEP_TESTS") == "failure":
        out.append("The checks that run before collecting failed, so nothing was collected today. The usual cause "
                   "is a mistake in collectors/sources.yaml or collectors/territory.yaml.")
    for key, name in STEP_NAMES.items():
        if env.get(f"STEP_{key}") == "failure":
            out.append(f"{name} failed in today's run.")
    return out


def gh(*args: str) -> str:
    return subprocess.run(["gh", *args], check=True, capture_output=True, text=True).stdout


def update_issue(found: list[str], run_url: str) -> str:
    gh("label", "create", LABEL, "--color", "D93F0B", "--description", "The daily lead run needs a look", "--force")
    open_issues = json.loads(gh("issue", "list", "--label", LABEL, "--state", "open", "--json", "number,body"))
    body = "\n".join([*(f"- {p}" for p in found), "", f"Latest run: {run_url}", "", FIXES])
    if found and not open_issues:
        gh("issue", "create", "--title", TITLE, "--label", LABEL, "--body", body)
        return "opened an issue"
    if found and open_issues:
        n = str(open_issues[0]["number"])
        last = json.loads(gh("issue", "view", n, "--json", "comments,body"))
        latest = (last.get("comments") or [{}])[-1].get("body") or last.get("body") or ""
        if sorted(found) != sorted(l[2:] for l in latest.splitlines() if l.startswith("- ")):
            gh("issue", "comment", n, "--body", body)
            return "commented on the open issue"
        return "no change since the last note"
    if not found and open_issues:
        n = str(open_issues[0]["number"])
        gh("issue", "close", n, "--comment", f"Everything worked in today's run. {run_url}")
        return "closed the issue"
    return "nothing to report"


def main() -> int:
    found = problems()
    (STATE / "problems.json").write_text(json.dumps(
        {"checked_at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "problems": found}, indent=1) + "\n")
    print("\n".join(found) if found else "No problems.")
    if os.environ.get("GH_TOKEN"):
        run_url = f"{os.environ.get('GITHUB_SERVER_URL', 'https://github.com')}/{os.environ.get('GITHUB_REPOSITORY', '')}" \
                  f"/actions/runs/{os.environ.get('GITHUB_RUN_ID', '')}"
        try:
            print("GitHub issue:", update_issue(found, run_url))
        except Exception as e:  # telling someone must never break the run
            print("Couldn't update the GitHub issue:", e)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
