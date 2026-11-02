#!/bin/bash
# Provision a fresh AgentBox instance from the updated :latest image,
# then poll until running. Reads token from $GMI_TOKEN (compute/management
# token from console API keys — NOT the MaaS inference key).
set -e
: "${GMI_TOKEN:?export GMI_TOKEN='<compute-token>' first}"

SLUG="remote-dev-agent"
TEMPLATE="013b520d-8e2d-41d0-980b-79345a702140"
IDC="us-central-iowa1"
TYPE="gmi.container.intel.x4660.large"

echo "==> provisioning..."
RESP=$(curl -s -X POST "https://api.gmi-serving.com/v1/agents/deployments/$SLUG/tasks" \
  -H "Authorization: Bearer $GMI_TOKEN" -H 'Content-Type: application/json' \
  -d "{\"idc_name\":\"$IDC\",\"instance_type\":\"$TYPE\",\"template_id\":\"$TEMPLATE\"}")
TASK=$(echo "$RESP" | python3 -c "import sys,json; d=json.load(sys.stdin); print(d.get('id') or d.get('data',{}).get('id',''))")
[ -n "$TASK" ] || { echo "provision failed:"; echo "$RESP"; exit 1; }
echo "task: $TASK"

echo "==> polling until running (up to ~5 min)..."
for i in $(seq 1 60); do
  ST=$(curl -s "https://api.gmi-serving.com/v1/agents/tasks/$TASK" \
    -H "Authorization: Bearer $GMI_TOKEN")
  STATUS=$(echo "$ST" | python3 -c "import sys,json; print(json.load(sys.stdin).get('task_status','?'))")
  echo "[$i] $STATUS"
  [ "$STATUS" = "running" ] && break
  sleep 5
done
echo "==> done. Check dashboard Monitor -> instance $TASK -> View Detail for the public URL."
echo "Old task 643396d3-c072-4243-9b6b-18bee0859a68 still bills until terminated:"
echo "  curl -X DELETE 'https://api.gmi-serving.com/v1/agents/tasks/643396d3-c072-4243-9b6b-18bee0859a68' -H \"Authorization: Bearer \$GMI_TOKEN\""
