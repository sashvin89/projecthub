import unittest
from unittest.mock import patch
from types import SimpleNamespace

import publish


def project(name):
    return {"name": name, "code": "void setup() {}"}


def issue(number, title):
    return {"number": number, "title": title, "state": "open"}


class RequestPlanningTests(unittest.TestCase):
    def test_capitalization_is_ignored_and_project_moves_from_queue(self):
        projects, queue, replies = publish.plan_requests(
            [issue(8, "rEqUeSt: esp32 light dashboard")],
            [],
            [project("ESP32 Light Dashboard")],
            [],
        )
        self.assertEqual([item["name"] for item in projects], ["ESP32 Light Dashboard"])
        self.assertEqual(queue, [])
        self.assertEqual(replies[0]["kind"], "added")

    def test_ambiguous_title_does_not_change_project_data(self):
        projects, queue, replies = publish.plan_requests(
            [issue(3, "Request: Radar Style Sweep and Parking Barrier")],
            [],
            [project("Radar Style Sweep"), project("Parking Barrier")],
            [],
        )
        self.assertEqual(projects, [])
        self.assertEqual(len(queue), 2)
        self.assertEqual(replies[0]["kind"], "clarify")

    def test_unknown_request_lists_queue_and_is_not_published(self):
        projects, queue, replies = publish.plan_requests(
            [issue(1, "Request: underwater toaster")],
            [],
            [project("Parking Barrier")],
            [],
        )
        self.assertEqual(projects, [])
        self.assertEqual(len(queue), 1)
        self.assertIn("Parking Barrier", replies[0]["message"])

    def test_duplicate_simultaneous_requests_only_publish_once(self):
        projects, queue, replies = publish.plan_requests(
            [issue(2, "Request: Room Thermometer"), issue(1, "Request: Room Thermometer")],
            [],
            [project("Room Thermometer")],
            [],
        )
        self.assertEqual([item["name"] for item in projects], ["Room Thermometer"])
        self.assertEqual(queue, [])
        self.assertEqual([reply["kind"] for reply in replies], ["added", "already"])

    def test_existing_project_and_non_request_are_handled_safely(self):
        projects, queue, replies = publish.plan_requests(
            [issue(4, "request: Traffic Light"), issue(5, "Comment: Nice project")],
            [project("Traffic Light")],
            [project("Parking Barrier")],
            [],
        )
        self.assertEqual(len(replies), 1)
        self.assertEqual(replies[0]["kind"], "already")
        self.assertEqual(len(projects), 1)
        self.assertEqual(len(queue), 1)

    def test_daily_auto_publish_still_moves_one_queued_project(self):
        projects, queue, replies = publish.plan_requests(
            [], [], [project("First"), project("Second")], [], auto_publish=True
        )
        self.assertEqual([item["name"] for item in projects], ["First"])
        self.assertEqual([item["name"] for item in queue], ["Second"])
        self.assertEqual(replies, [])


class ReplyTests(unittest.TestCase):
    def test_reply_is_posted_then_issue_is_closed(self):
        calls = []

        def run(command, **kwargs):
            calls.append(command)
            output = "[[]]" if "comments?per_page" in command[-1] else "{}"
            return SimpleNamespace(stdout=output)

        with patch.dict("os.environ", {"GITHUB_REPOSITORY": "owner/project"}), patch(
            "publish.subprocess.run", side_effect=run
        ), patch("publish.load_json", return_value=[{"number": 17, "message": "Added."}]), patch(
            "publish.Path.open"
        ):
            publish.process_replies(publish.Path("ignored.json"))

        self.assertEqual(sum("POST" in command for command in calls), 1)
        self.assertEqual(sum("PATCH" in command for command in calls), 1)


if __name__ == "__main__":
    unittest.main()
