"""Plan project requests and publish the selected queue entries.

The workflow fetches open GitHub issues before calling this script. Issue replies
are posted only after the resulting project data has been pushed successfully.
"""

from __future__ import annotations

import argparse
import copy
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any


ROOT = Path(__file__).resolve().parent
REQUEST_PREFIX = re.compile(r"^\s*request\s*:\s*", re.IGNORECASE)


def clean(value: str) -> str:
    return " ".join(re.findall(r"[a-z0-9]+", value.casefold()))


def load_json(path: Path) -> Any:
    with path.open(encoding="utf-8") as stream:
        return json.load(stream)


def write_json_atomic(path: Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(
        "w", encoding="utf-8", dir=path.parent, delete=False
    ) as stream:
        json.dump(value, stream, ensure_ascii=False, indent=1)
        stream.write("\n")
        temporary = Path(stream.name)
    temporary.replace(path)


def request_name(title: str) -> str | None:
    match = REQUEST_PREFIX.match(title)
    return clean(title[match.end() :]) if match else None


def contains_name(request: str, name: str) -> bool:
    return f" {name} " in f" {request} "


def plan_requests(
    issues: list[dict[str, Any]],
    projects: list[dict[str, Any]],
    queue: list[dict[str, Any]],
    library: list[dict[str, Any]],
    auto_publish: bool = False,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
    """Return updated project data and one response record per request issue."""
    published = {clean(project["name"]) for project in projects + library}
    available = {clean(project["name"]) for project in queue}
    responses: list[dict[str, Any]] = []

    for issue in sorted(issues, key=lambda item: int(item.get("number", 0))):
        if issue.get("pull_request") or issue.get("state", "open") != "open":
            continue
        request = request_name(issue.get("title", ""))
        if request is None:
            continue

        all_names = published | available
        matches = sorted(name for name in all_names if contains_name(request, name))
        number = int(issue["number"])

        if len(matches) > 1:
            display = [
                project["name"]
                for project in queue + projects + library
                if clean(project["name"]) in matches
            ]
            responses.append(
                {
                    "number": number,
                    "kind": "clarify",
                    "message": (
                        "I found more than one project name in this request: "
                        + ", ".join(dict.fromkeys(display))
                        + ". Please open a new request with exactly one project name in the title."
                    ),
                }
            )
            continue

        if len(matches) == 1:
            name = matches[0]
            if name in published:
                queue[:] = [project for project in queue if clean(project["name"]) != name]
                project_name = next(
                    project["name"] for project in projects + library if clean(project["name"]) == name
                )
                responses.append(
                    {
                        "number": number,
                        "kind": "already",
                        "message": f"{project_name} is already available on the site.",
                    }
                )
                continue

            selected = next(project for project in queue if clean(project["name"]) == name)
            queue.remove(selected)
            projects.append(selected)
            available.remove(name)
            published.add(name)
            responses.append(
                {
                    "number": number,
                    "kind": "added",
                    "message": f"{selected['name']} was committed to the site project data and is being published.",
                }
            )
            continue

        names = [project["name"] for project in queue]
        responses.append(
            {
                "number": number,
                "kind": "unavailable",
                "message": (
                    "I could not find one queued project matching this title. Available projects: "
                    + (", ".join(names) if names else "the queue is empty")
                    + ". Please open a new request with one exact project name in the title."
                ),
            }
        )

    if auto_publish:
        published = {clean(project["name"]) for project in projects + library}
        selected = next(
            (project for project in queue if clean(project["name"]) not in published), None
        )
        if selected is not None:
            queue.remove(selected)
            projects.append(selected)

    return projects, queue, responses


def process_replies(results_path: Path) -> None:
    repository = os.environ.get("GITHUB_REPOSITORY")
    if not repository:
        raise RuntimeError("GITHUB_REPOSITORY is required to reply to issues")

    for result in load_json(results_path):
        number = result["number"]
        marker = f"<!-- projecthub-request:{number} -->"
        comments = gh_json(
            "api",
            "--paginate",
            "--slurp",
            f"repos/{repository}/issues/{number}/comments?per_page=100",
        )
        if isinstance(comments, list):
            pages = comments
            if pages and isinstance(pages[0], list):
                pages = [comment for page in pages for comment in page]
        else:
            pages = []
        if any(
            marker in str(comment.get("body", ""))
            and comment.get("user", {}).get("login") == "github-actions[bot]"
            for comment in pages
        ):
            close_issue(repository, number)
            continue

        body = f"{marker}\n{result['message']}"
        gh_json(
            "api",
            "--method",
            "POST",
            f"repos/{repository}/issues/{number}/comments",
            "-f",
            f"body={body}",
        )
        close_issue(repository, number)


def gh_json(*arguments: str) -> Any:
    completed = subprocess.run(
        ["gh", *arguments], check=True, capture_output=True, text=True, encoding="utf-8"
    )
    output = completed.stdout.strip()
    return json.loads(output) if output else None


def close_issue(repository: str, number: int) -> None:
    gh_json(
        "api",
        "--method",
        "PATCH",
        f"repos/{repository}/issues/{number}",
        "-f",
        "state=closed",
    )


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--issues", type=Path)
    parser.add_argument("--results", type=Path)
    parser.add_argument("--reply-results", type=Path)
    parser.add_argument("--auto-publish", action="store_true")
    args = parser.parse_args()

    if args.reply_results:
        process_replies(args.reply_results)
        return 0
    if not args.issues or not args.results:
        parser.error("--issues and --results are required unless using --reply-results")

    projects_path = ROOT / "projects.json"
    queue_path = ROOT / "queue.json"
    library_path = ROOT / "library.json"
    original_projects = load_json(projects_path)
    original_queue = load_json(queue_path)
    before_projects = copy.deepcopy(original_projects)
    before_queue = copy.deepcopy(original_queue)
    projects, queue, responses = plan_requests(
        load_json(args.issues),
        original_projects,
        original_queue,
        load_json(library_path),
        args.auto_publish,
    )
    if projects != before_projects:
        write_json_atomic(projects_path, projects)
    if queue != before_queue:
        write_json_atomic(queue_path, queue)
    write_json_atomic(args.results, responses)
    print(f"Prepared {len(projects) - len(before_projects)} project addition(s); {len(responses)} request(s) to reply to.")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (OSError, ValueError, subprocess.CalledProcessError, RuntimeError) as error:
        print(f"publish.py: {error}", file=sys.stderr)
        raise SystemExit(1)
