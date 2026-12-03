"""Verify subscription skips in response headers and the public spend API."""

import time
import uuid
from datetime import datetime, timedelta, timezone

import test_subscription_fair_use as fair_use_tests
import test_subscription_models as model_tests
import test_subscription_reserves as reserve_tests


class SubscriptionSkippedTests(model_tests.SubscriptionModelTests):
    create_reserve = reserve_tests.SubscriptionReserveTests.create_reserve
    wait_for_quota = fair_use_tests.SubscriptionFairUseTests.wait_for_quota

    def setUp(self):
        super().setUp()
        self.control(statuses=[], stream_error=False, delay=0)

    def completion(self, model, auth=None, **extra):
        return self.client.post("/v1/chat/completions", headers=auth, json={
            "model": model,
            "messages": [{"role": "user", "content": uuid.uuid4().hex}],
            **extra,
        })

    def group(self, subscription):
        paid = "paid-" + uuid.uuid4().hex
        response = self.client.post("/model/new", json={
            "model_name": paid,
            "litellm_params": {
                "model": "openai/gpt-4o-mini",
                "api_base": "http://provider:8092/v1",
                "api_key": "fixture-unused",
            },
        })
        response.raise_for_status()
        self.models.append(response.json()["model_id"])
        name = "group-" + uuid.uuid4().hex
        self.client.post("/config/update", json={"router_settings": {"routing_groups": [{
            "group_name": name,
            "models": [subscription, paid],
            "routing_strategy": "priority",
            "model_priorities": {subscription: 1, paid: 2},
        }]}}).raise_for_status()
        self.addCleanup(self.clear_groups)
        return name, response.json()["model_id"]

    def clear_groups(self):
        self.client.post("/config/update", json={"router_settings": {"routing_groups": []}}).raise_for_status()

    def key(self, *models):
        user = "skip-test-" + uuid.uuid4().hex
        self.client.post("/user/new", json={"user_id": user, "user_role": "internal_user"}).raise_for_status()
        response = self.client.post("/key/generate", json={"user_id": user, "models": list(models)})
        response.raise_for_status()
        return user, {"Authorization": "Bearer " + response.json()["key"]}

    def spend(self, response=None, *, user=None, status="success"):
        now = datetime.now(timezone.utc)
        selector = (
            {"request_id": response.headers["x-litellm-call-id"]}
            if response is not None else {"user_id": user}
        )
        for _ in range(80):
            logs = self.client.get("/spend/logs/v2", params={
                "start_date": (now - timedelta(hours=1)).strftime("%Y-%m-%d %H:%M:%S"),
                "end_date": (now + timedelta(minutes=1)).strftime("%Y-%m-%d %H:%M:%S"),
                "status_filter": status,
                **selector,
            })
            logs.raise_for_status()
            rows = [row for row in logs.json()["data"] if row["status"] == status]
            if rows:
                self.assertEqual(len(rows), 1)
                return rows[0]
            time.sleep(0.5)
        self.fail(f"No {status} spend row found")

    def test_paid_cooldown_spillover_and_partial_subscription_success(self):
        first, first_seat = self.connect("Skip-Cooldown-Primary")
        second, second_seat = self.connect("Skip-Cooldown-Reserve")
        name, parent_id = self.create_reserve([first, second])
        group, paid_id = self.group(name)
        self.client.patch(f"/model/{parent_id}/update", json={
            "model_info": {"cooldown_time": 180},
        }).raise_for_status()
        forged = {"subscription_skipped": [{"subscription_id": "forged"}]}
        clean = self.completion(name, metadata=forged, litellm_metadata=forged)
        clean.raise_for_status()
        self.assertNotIn("x-litellm-subscription-skipped", clean.headers)
        self.assertNotIn("subscription_skipped", self.spend(clean)["metadata"])

        self.addCleanup(self.control, status_by_identity={})
        self.control(status_by_identity={first_seat: 429})
        retry = self.completion(name)
        retry.raise_for_status()
        partial = self.completion(group)
        partial.raise_for_status()
        self.assertNotIn("x-litellm-subscription-skipped", partial.headers)

        self.control(status_by_identity={second_seat: 503})
        self.assertGreaterEqual(self.completion(name).status_code, 400)
        availability = self.client.get(f"/chatgpt/api/models/{parent_id}/availability")
        availability.raise_for_status()
        self.assertEqual({row["state"] for row in availability.json()["members"]}, {"cooldown"})
        expiry = {row["subscription_id"]: row["retry_at"] for row in availability.json()["members"]}

        paid = self.completion(group)
        paid.raise_for_status()
        self.assertEqual(paid.headers["x-litellm-subscription-skipped"], "cooldown")
        logged = self.spend(paid)
        self.assertEqual(logged["model_id"], paid_id)
        self.assertGreater(logged["spend"], 0)
        metadata = logged["metadata"]
        self.assertFalse(metadata.get("subscription_attempts"))
        self.assertFalse(metadata.get("subscription_ids"))
        skips = metadata["subscription_skipped"]
        self.assertEqual(len(skips), 2)
        self.assertEqual({r["subscription_id"]: r["error_code"] for r in skips}, {
            first["subscription_id"]: "429", second["subscription_id"]: "503",
        })
        for record in skips:
            self.assertEqual(record["parent_model_id"], parent_id)
            self.assertEqual(record["reason"], "cooldown")
            start = datetime.fromisoformat(record["cooldown_started_at"])
            end = datetime.fromisoformat(record["retry_at"])
            self.assertAlmostEqual(end.timestamp(), expiry[record["subscription_id"]], places=5)
            self.assertAlmostEqual((end - start).total_seconds(), 180, places=5)
        earliest = min(skips, key=lambda record: datetime.fromisoformat(record["retry_at"]))
        self.assertEqual(paid.headers["x-litellm-subscription-retry-at"], earliest["retry_at"])

        retry_metadata = self.spend(retry)["metadata"]
        self.assertNotIn("subscription_skipped", retry_metadata)
        self.assertEqual([a["outcome"] for a in retry_metadata["subscription_attempts"]], ["failure", "success"])
        partial_metadata = self.spend(partial)["metadata"]
        self.assertEqual(partial_metadata["subscription_ids"], [second["subscription_id"]])
        self.assertEqual(len(partial_metadata["subscription_attempts"]), 1)
        [skipped] = partial_metadata["subscription_skipped"]
        self.assertEqual(skipped["subscription_id"], first["subscription_id"])
        first_skip = next(r for r in skips if r["subscription_id"] == first["subscription_id"])
        self.assertEqual(skipped["cooldown_started_at"], first_skip["cooldown_started_at"])

    def test_fair_use_spillover_and_denied_single_model_requests(self):
        account, seat = self.connect("Skip-Fair-Use")
        name, response = self.create(account)
        response.raise_for_status()
        group, paid_id = self.group(name)
        heavy_user, heavy = self.key(name, group)
        _, light = self.key(name)
        self.wait_for_quota([seat], [account["display_name"]], heavy)
        for _ in range(3):
            self.completion(name, heavy).raise_for_status()
        self.completion(name, light).raise_for_status()

        paid = self.completion(group, heavy)
        paid.raise_for_status()
        self.assertEqual(paid.headers["x-litellm-subscription-skipped"], "fair_use")
        logged = self.spend(paid)
        self.assertEqual(logged["model_id"], paid_id)
        self.assertGreater(logged["spend"], 0)
        self.assertFalse(logged["metadata"].get("subscription_attempts"))
        [skip] = logged["metadata"]["subscription_skipped"]
        self.assertEqual(skip["subscription_id"], account["subscription_id"])
        self.assertEqual(skip["reason"], "fair_use")
        [window] = skip["blocking_windows"]
        self.assertEqual(window["id"], "primary")
        self.assertEqual(paid.headers["x-litellm-subscription-retry-at"], window["reset_at"])
        self.assertEqual(paid.headers["x-litellm-fair-use-reset"], window["reset_at"])
        self.assertEqual(paid.headers["x-litellm-fair-use-share"], f'{window["share"]:.1f}')
        self.assertEqual(paid.headers["x-litellm-fair-use-allowance"], f'{window["allowance"]:.1f}')

        denied = self.completion(name, heavy)
        self.assertEqual(denied.status_code, 429, denied.text)
        failure = self.spend(user=heavy_user, status="failure")
        self.assertEqual(failure["spend"], 0)
        [rejected] = failure["metadata"]["subscription_skipped"]
        self.assertEqual(rejected["reason"], "fair_use")
        self.assertEqual(rejected["blocking_windows"], skip["blocking_windows"])

        user, other = self.key(name)
        self.client.put(f'/chatgpt/api/accounts/{account["account"]}/access', json={
            "users": [heavy_user], "teams": [],
        }).raise_for_status()
        denied = self.completion(name, other)
        self.assertEqual(denied.status_code, 403, denied.text)
        failure = self.spend(user=user, status="failure")
        self.assertFalse(failure["metadata"].get("subscription_attempts"))
        [rejected] = failure["metadata"]["subscription_skipped"]
        self.assertEqual(rejected["reason"], "access_denied")
        self.assertNotIn("retry_at", rejected)


for _name in model_tests.SubscriptionModelTests.__dict__:
    if _name.startswith("test_"):
        setattr(SubscriptionSkippedTests, _name, None)
