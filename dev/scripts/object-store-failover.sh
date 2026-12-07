#!/usr/bin/env bash
# Failure test for the object storage (docs/specification.md 10, question 2): RustFS in the chart's version as a
# distributed setup of four nodes with one drive each, like pods with one volume each, as throwaway containers in
# Docker. The test talks to the storage like the application does (signed PUT with If-None-Match, GET, listing,
# DELETE) and takes nodes away from it: one killed, one frozen, two at once, one replaced with an empty drive.
# Usage: object-store-failover.sh
set -euo pipefail

# The chart's version (image.objectStore in .infra/values.yaml).
image=$(awk '/^  objectStore:$/ { found = 1; next } found && /repository:/ { repository = $2 } found && /tag:/ { print repository ":" $2; exit }' \
  "$(dirname "$0")/../../.infra/values.yaml")
[[ $image == */rustfs:* ]] || { echo "The RustFS version is not in .infra/values.yaml under image.objectStore." >&2; exit 1; }
run=$$
prefix=nacho-failover-$run
network=$prefix
# Applies only to the throwaway containers of this run.
key=nacho-test
secret=nacho-test-object-store
bucket=failover
# How long a request may take; longer counts as hung.
patience=30
# How long a node that comes back has to catch up on what it missed.
heal_patience=300
work=$(mktemp -d)
deviations=0

cleanup() {
  docker rm --force --volumes "$prefix-node1" "$prefix-node2" "$prefix-node3" "$prefix-node4" >/dev/null 2>&1 || true
  docker network rm "$network" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

container() { echo "$prefix-node$1"; }

# A node with one drive; the volume stays when it dies and starts again. Two drives in one container would be
# on the same disk, and RustFS does not allow that.
start_node() {
  docker run --detach --name "$(container "$1")" --network "$network" --network-alias "node$1" \
    --publish 127.0.0.1::9000 --volume /data \
    --env RUSTFS_VOLUMES="http://node{1...4}:9000/data" --env RUSTFS_ADDRESS=:9000 \
    --env RUSTFS_CONSOLE_ENABLE=false --env RUSTFS_ACCESS_KEY="$key" --env RUSTFS_SECRET_KEY="$secret" \
    "$image" >/dev/null
}

address() { docker port "$(container "$1")" 9000/tcp | head -1; }

# s3 <node> <method> <path> [curl arguments…]: prints status and duration in seconds, puts the content in $work/body.
s3() {
  local node=$1 method=$2 path=$3
  shift 3
  curl --silent --output "$work/body" --write-out '%{http_code} %{time_total}' --max-time "$patience" \
    --aws-sigv4 "aws:amz:us-east-1:s3" --user "$key:$secret" --request "$method" "$@" \
    "http://$(address "$node")$path" || true
}

digest() { openssl dgst -sha256 -r "$1" | cut -d' ' -f1; }

# expect <what> <expected statuses as a pattern> <status and duration>
expect() {
  local what=$1 pattern=$2 status=${3%% *} seconds=${3##* }
  if [[ $status =~ ^($pattern)$ ]]; then
    printf '  ok          %-58s %s after %ss\n' "$what" "$status" "$seconds"
  else
    printf '  DEVIATION   %-58s %s after %ss, expected %s\n' "$what" "$status" "$seconds" "$pattern"
    deviations=$((deviations + 1))
  fi
}

note() { printf '  %s\n' "$*"; }

wait_ready() {
  local node=$1 deadline=$((SECONDS + 120))
  until [[ $(s3 "$node" GET /) == 200* ]]; do
    if ((SECONDS > deadline)) || [[ $(docker inspect --format '{{.State.Running}}' "$(container "$node")") != true ]]; then
      echo "Node $node does not respond" >&2
      docker logs --tail 30 "$(container "$node")" >&2 || true
      exit 1
    fi
    sleep 1
  done
}

# Creates an object of 256 random KiB through the given node and remembers its hash.
put() {
  local node=$1 name=$2
  head -c 262144 /dev/urandom >"$work/$name"
  digest "$work/$name" >"$work/$name.sha256"
  s3 "$node" PUT "/$bucket/$name" --header 'if-none-match: *' --header 'content-type: application/octet-stream' \
    --data-binary "@$work/$name"
}

# Reads an object and compares it with what was written: 200 only if it matches bit for bit.
get() {
  local node=$1 name=$2 result
  result=$(s3 "$node" GET "/$bucket/$name")
  if [[ $result == 200* && $(digest "$work/body") != $(cat "$work/$name.sha256") ]]; then
    result="wrong ${result##* }"
  fi
  echo "$result"
}

read_all() {
  local node=$1 name
  shift
  for name in "$@"; do
    expect "read $name through node $node" 200 "$(get "$node" "$name")"
  done
}

write_all() {
  local node=$1 pattern=$2 name
  shift 2
  for name in "$@"; do
    expect "write $name through node $node" "$pattern" "$(put "$node" "$name")"
  done
}

# Which objects of the bucket a node's drive holds itself, one per line.
held() { docker exec "$(container "$1")" sh -c "ls /data/$bucket 2>/dev/null || true"; }

# await_heal <node> <objects…>: waits until the node's drive holds exactly these objects, without anyone reading
# them: the distributed setup should catch up by itself, not only when one of them is needed.
await_heal() {
  local node=$1 began=$SECONDS expected
  shift
  expected=$(printf '%s\n' "$@" | sort)
  note "node $node holds $(held "$node" | grep -c . || true) of $# objects"
  until [[ $(held "$node" | sort) == "$expected" ]]; do
    if ((SECONDS - began > heal_patience)); then
      printf '  DEVIATION   %-58s after %ss: %s\n' "node $node catches up" "$heal_patience" \
        "$(diff <(echo "$expected") <(held "$node" | sort) | grep '^[<>]' | tr '\n' ' ')"
      deviations=$((deviations + 1))
      return
    fi
    sleep 5
  done
  printf '  ok          %-58s after %ss\n' "node $node holds exactly the $# objects" "$((SECONDS - began))"
}

names() { local first=$1 last=$2 tag=$3; for ((i = first; i <= last; i++)); do printf '%s-%02d ' "$tag" "$i"; done; }

docker network create "$network" >/dev/null
for node in 1 2 3 4; do
  start_node "$node"
done
for node in 1 2 3 4; do
  wait_ready "$node"
done

echo "== All four nodes are running"
expect "create bucket" 200 "$(s3 1 PUT "/$bucket")"
read -ra first <<<"$(names 1 10 a)"
for i in "${!first[@]}"; do
  expect "write ${first[$i]} through node $((i % 4 + 1))" 200 "$(put $((i % 4 + 1)) "${first[$i]}")"
done
cp "$work/a-01" "$work/again"
expect "write a-01 a second time (If-None-Match)" 412 "$(s3 2 PUT "/$bucket/a-01" --header 'if-none-match: *' \
  --data-binary "@$work/again")"
read_all 2 "${first[@]}"

echo "== Node 4 fails (killed)"
docker kill "$(container 4)" >/dev/null
read_all 1 "${first[@]}"
read -ra second <<<"$(names 1 10 b)"
write_all 1 200 "${second[@]}"
expect "write a-01 a second time (If-None-Match)" 412 "$(s3 1 PUT "/$bucket/a-01" --header 'if-none-match: *' \
  --data-binary "@$work/again")"
expect "delete a-10" 204 "$(s3 1 DELETE "/$bucket/a-10")"
listing=$(s3 1 GET "/$bucket?list-type=2")
expect "list bucket" 200 "$listing"
note "listed: $(grep -o '<Key>' "$work/body" | grep -c . || true) objects, expected 19"
first=("${first[@]:0:9}")

echo "== Node 4 comes back"
docker start "$(container 4)" >/dev/null
wait_ready 4
await_heal 4 "${first[@]}" "${second[@]}"
expect "read the deleted a-10 through node 4" 404 "$(s3 4 GET "/$bucket/a-10")"
read_all 4 "${second[@]}"

echo "== Node 4 hangs (frozen)"
docker pause "$(container 4)" >/dev/null
read_all 1 "${first[@]:0:5}"
read -ra third <<<"$(names 1 5 c)"
write_all 1 200 "${third[@]}"
docker unpause "$(container 4)" >/dev/null
await_heal 4 "${first[@]}" "${second[@]}" "${third[@]}"

echo "== Nodes 3 and 4 fail"
docker kill "$(container 3)" "$(container 4)" >/dev/null
read_all 1 "${first[@]:0:5}" "${second[@]:0:5}"
read -ra fourth <<<"$(names 1 3 d)"
# With half of the drives, reading works but writing does not.
write_all 1 503 "${fourth[@]}"
docker start "$(container 3)" "$(container 4)" >/dev/null
wait_ready 3
wait_ready 4
# A rejected attempt left nothing behind: If-None-Match allows the same names again.
write_all 3 200 "${fourth[@]}"

echo "== Node 4 is replaced with an empty drive"
docker rm --force --volumes "$(container 4)" >/dev/null
start_node 4
wait_ready 4
await_heal 4 "${first[@]}" "${second[@]}" "${third[@]}" "${fourth[@]}"
read_all 4 "${first[@]}" "${second[@]}" "${third[@]}" "${fourth[@]}"

if ((deviations > 0)); then
  echo "$deviations deviations" >&2
  exit 1
fi
echo "The distributed setup survived all failures as expected."
