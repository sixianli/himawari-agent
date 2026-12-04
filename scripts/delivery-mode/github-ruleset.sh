#!/bin/sh
set -eu

repository=sixianli/himawari-agent
ruleset_id=22256403
up_to_date_ruleset_name="main 直接合并前分支必须最新"
queue_app_slug=himawari-merge-queue-andy

case "${1:-}" in
  fast)
    rules='[
      {"type": "deletion"},
      {"type": "non_fast_forward"},
      {"type": "required_status_checks", "parameters": {
        "strict_required_status_checks_policy": false,
        "do_not_enforce_on_create": false,
        "required_status_checks": [
          {"context": "ci/required", "integration_id": 15368},
          {"context": "apple/iphone", "integration_id": 15368},
          {"context": "eval-integrity", "integration_id": 15368}
        ]
      }}
    ]'
    ;;
  full)
    rules='[
      {"type": "deletion"},
      {"type": "non_fast_forward"},
      {"type": "pull_request", "parameters": {
        "required_approving_review_count": 0,
        "dismiss_stale_reviews_on_push": false,
        "required_reviewers": [],
        "require_code_owner_review": false,
        "require_last_push_approval": false,
        "required_review_thread_resolution": true,
        "require_extra_approval_for_unattributed_changes": true,
        "allowed_merge_methods": ["merge", "squash", "rebase"]
      }},
      {"type": "required_status_checks", "parameters": {
        "strict_required_status_checks_policy": true,
        "do_not_enforce_on_create": false,
        "required_status_checks": [
          {"context": "ci/required", "integration_id": 15368},
          {"context": "apple/iphone", "integration_id": 15368},
          {"context": "eval-integrity", "integration_id": 15368}
        ]
      }}
    ]'
    ;;
  *)
    echo "usage: $0 fast|full" >&2
    exit 2
    ;;
esac

printf '{"rules": %s}\n' "$rules" |
  gh api --method PUT "repos/$repository/rulesets/$ruleset_id" --input - \
    --jq '"\(.name) \(.enforcement): " + ([.rules[].type] | join(", "))'

queue_app_id="$(gh api "apps/$queue_app_slug" --jq .id)"
up_to_date_ruleset='{
  "name": "'"$up_to_date_ruleset_name"'",
  "target": "branch",
  "enforcement": "active",
  "conditions": {"ref_name": {"include": ["refs/heads/main"], "exclude": []}},
  "bypass_actors": [
    {"actor_id": '"$queue_app_id"', "actor_type": "Integration", "bypass_mode": "always"}
  ],
  "rules": [
    {"type": "required_status_checks", "parameters": {
      "strict_required_status_checks_policy": true,
      "do_not_enforce_on_create": false,
      "required_status_checks": [
        {"context": "ci/required", "integration_id": 15368}
      ]
    }}
  ]
}'
existing_id="$(gh api "repos/$repository/rulesets" --jq '.[] | select(.name == "'"$up_to_date_ruleset_name"'") | .id')"
if [ -n "$existing_id" ]; then
  method=PUT
  endpoint="repos/$repository/rulesets/$existing_id"
else
  method=POST
  endpoint="repos/$repository/rulesets"
fi
printf '%s\n' "$up_to_date_ruleset" |
  gh api --method "$method" "$endpoint" --input - \
    --jq '"\(.name) \(.enforcement): " + ([.rules[].type] | join(", ")) + "；可跳过: " + ([.bypass_actors[].actor_type] | join(", "))'
