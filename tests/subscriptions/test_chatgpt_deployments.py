import sys
import unittest
from pathlib import Path

from litellm.proxy.extensions.chatgpt_subscriptions.admin import catalog, resolve_deployments

CREDENTIALS = {
    "chatgpt-default": {"api_key": "chatgpt-account:default"},
    "chatgpt-account-a": {"api_key": "chatgpt-account:account-a"},
    "azure-main": {"api_key": "sk-azure", "api_base": "https://example"},
}


def deployment(name, id_, credential=None, api_key=None, model="chatgpt/gpt-6-sol"):
    params = {"model": model}
    if credential:
        params["litellm_credential_name"] = credential
    if api_key:
        params["api_key"] = api_key
    return {"model_name": name, "model_info": {"id": id_}, "litellm_params": params}


class ResolveTests(unittest.TestCase):
    def test_usage_is_grouped_by_model_id_across_subscriptions(self):
        accounts = {"a": "first", "b": "second", "c": "third"}
        models = []
        for mode, ids in [("fixed", ["a"]), ("priority", ["a", "b"]), ("distribution", ["b", "c"])]:
            model = deployment(mode, mode + "-id")
            model["model_info"]["subscription_assignment"] = {"mode": mode, "subscription_ids": ids}
            models.append(model)
        snapshot = resolve_deployments(models, CREDENTIALS.get, set(accounts.values()), accounts)
        for account, modes in [("first", ["fixed", "priority"]), ("second", ["priority", "distribution"]),
                               ("third", ["distribution"])]:
            own = [d for d in snapshot if d["account"] == account]
            row = catalog([{"slug": "gpt-6-sol", "visible": True}], own, snapshot)["models"][0]
            self.assertEqual([m["mode"] for m in row["used_here"]], modes)
            self.assertCountEqual(row["used_here"] + row["used_elsewhere"], [
                {"model_id": mode + "-id", "model_name": mode, "mode": mode, "subscription_count": count}
                for mode, count in [("fixed", 1), ("priority", 2), ("distribution", 2)]
            ])

    def resolve(self, *deployments, known=("default", "account-a")):
        return resolve_deployments(list(deployments), CREDENTIALS.get, set(known))

    def test_subscription_comes_from_the_credential_or_api_key(self):
        found = self.resolve(
            deployment("sol-sub", "sol.default", credential="chatgpt-default"),
            deployment("sol-sub", "sol.account-a", credential="chatgpt-account-a"),
            deployment("sol-sub", "sol.direct", api_key="chatgpt-account:account-a"),
            deployment("sol-azure", "azure", credential="azure-main", model="azure/gpt-6-sol"),
        )
        self.assertEqual(
            [(d["id"], d["account"], d["credential"], d["problem"]) for d in found],
            [("sol.default", "default", "chatgpt-default", None),
             ("sol.account-a", "account-a", "chatgpt-account-a", None),
             ("sol.direct", "account-a", None, None)],
        )
        self.assertEqual([d["slug"] for d in found], ["gpt-6-sol"] * 3)

    def test_broken_deployments_are_reported(self):
        found = self.resolve(
            deployment("typo-sub", "t", credential="chatgpt-account-b"),
            deployment("bare-sub", "b"),
            deployment("foreign-sub", "f", credential="azure-main"),
            deployment("unknown-sub", "u", api_key="chatgpt-account:nobody"),
        )
        self.assertEqual(
            [(d["model_name"], d["account"], d["problem"]) for d in found],
            [("typo-sub", None, "credential_missing"),
             ("bare-sub", None, "no_subscription"),
             ("foreign-sub", None, "no_subscription"),
             ("unknown-sub", "nobody", "unknown_subscription")],
        )


if __name__ == "__main__":
    unittest.main()
