#!/usr/bin/env bash
# Ausfalltest für den Objektspeicher (docs/spezifikation.md 10, Frage 2): RustFS in der Fassung des Charts als
# Verbund aus vier Knoten mit je einem Laufwerk, wie Pods mit je einem Volume, als Wegwerf-Container im Docker. Der Test spricht den Speicher wie
# die Anwendung an (signiertes PUT mit If-None-Match, GET, Auflisten, DELETE) und nimmt ihm Knoten weg: einen
# abgeschossen, einen eingefroren, zwei zugleich, einen mit leerem Laufwerk ersetzt. Aufruf: object-store-failover.sh
set -euo pipefail

# Die Fassung des Charts (images.objectStore in .infra/values.yaml).
image=$(awk '/^  objectStore:$/ { found = 1; next } found && /repository:/ { repository = $2 } found && /tag:/ { print repository ":" $2; exit }' \
  "$(dirname "$0")/../../.infra/values.yaml")
[[ $image == */rustfs:* ]] || { echo "Die Fassung von RustFS steht nicht in .infra/values.yaml unter images.objectStore." >&2; exit 1; }
run=$$
prefix=nacho-failover-$run
network=$prefix
# Gilt nur für die Wegwerf-Container dieses Laufs.
key=nacho-test
secret=nacho-test-object-store
bucket=failover
# So lange darf eine Anfrage dauern; länger gilt als hängen geblieben.
patience=30
# So lange hat ein Knoten, der zurückkommt, Zeit, nachzuholen, was er verpasst hat.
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

# Ein Knoten mit einem Laufwerk; das Volume bleibt, wenn er stirbt und wieder startet. Zwei Laufwerke in einem
# Container lägen auf derselben Platte, und das lässt RustFS nicht zu.
start_node() {
  docker run --detach --name "$(container "$1")" --network "$network" --network-alias "node$1" \
    --publish 127.0.0.1::9000 --volume /data \
    --env RUSTFS_VOLUMES="http://node{1...4}:9000/data" --env RUSTFS_ADDRESS=:9000 \
    --env RUSTFS_CONSOLE_ENABLE=false --env RUSTFS_ACCESS_KEY="$key" --env RUSTFS_SECRET_KEY="$secret" \
    "$image" >/dev/null
}

address() { docker port "$(container "$1")" 9000/tcp | head -1; }

# s3 <Knoten> <Methode> <Pfad> [curl-Argumente…]: gibt Status und Dauer in Sekunden aus, den Inhalt legt es in $work/body.
s3() {
  local node=$1 method=$2 path=$3
  shift 3
  curl --silent --output "$work/body" --write-out '%{http_code} %{time_total}' --max-time "$patience" \
    --aws-sigv4 "aws:amz:us-east-1:s3" --user "$key:$secret" --request "$method" "$@" \
    "http://$(address "$node")$path" || true
}

digest() { openssl dgst -sha256 -r "$1" | cut -d' ' -f1; }

# expect <Was> <erwartete Status als Muster> <Status und Dauer>
expect() {
  local what=$1 pattern=$2 status=${3%% *} seconds=${3##* }
  if [[ $status =~ ^($pattern)$ ]]; then
    printf '  ok          %-58s %s nach %ss\n' "$what" "$status" "$seconds"
  else
    printf '  ABWEICHUNG  %-58s %s nach %ss, erwartet %s\n' "$what" "$status" "$seconds" "$pattern"
    deviations=$((deviations + 1))
  fi
}

note() { printf '  %s\n' "$*"; }

wait_ready() {
  local node=$1 deadline=$((SECONDS + 120))
  until [[ $(s3 "$node" GET /) == 200* ]]; do
    if ((SECONDS > deadline)) || [[ $(docker inspect --format '{{.State.Running}}' "$(container "$node")") != true ]]; then
      echo "Knoten $node antwortet nicht" >&2
      docker logs --tail 30 "$(container "$node")" >&2 || true
      exit 1
    fi
    sleep 1
  done
}

# Legt ein Objekt aus zufälligen 256 KiB an, über den genannten Knoten, und merkt sich seinen Hash.
put() {
  local node=$1 name=$2
  head -c 262144 /dev/urandom >"$work/$name"
  digest "$work/$name" >"$work/$name.sha256"
  s3 "$node" PUT "/$bucket/$name" --header 'if-none-match: *' --header 'content-type: application/octet-stream' \
    --data-binary "@$work/$name"
}

# Liest ein Objekt und vergleicht es mit dem, was geschrieben wurde: 200 nur, wenn es Bit für Bit stimmt.
get() {
  local node=$1 name=$2 result
  result=$(s3 "$node" GET "/$bucket/$name")
  if [[ $result == 200* && $(digest "$work/body") != $(cat "$work/$name.sha256") ]]; then
    result="falsch ${result##* }"
  fi
  echo "$result"
}

read_all() {
  local node=$1 name
  shift
  for name in "$@"; do
    expect "$name über Knoten $node lesen" 200 "$(get "$node" "$name")"
  done
}

write_all() {
  local node=$1 pattern=$2 name
  shift 2
  for name in "$@"; do
    expect "$name über Knoten $node schreiben" "$pattern" "$(put "$node" "$name")"
  done
}

# Welche Objekte des Buckets das Laufwerk eines Knotens selbst hält, einer je Zeile.
held() { docker exec "$(container "$1")" sh -c "ls /data/$bucket 2>/dev/null || true"; }

# await_heal <Knoten> <Objekte…>: Wartet, bis das Laufwerk des Knotens genau diese Objekte hält, ohne dass jemand sie
# liest: Nachholen soll der Verbund von selbst, nicht erst, wenn eines gebraucht wird.
await_heal() {
  local node=$1 began=$SECONDS expected
  shift
  expected=$(printf '%s\n' "$@" | sort)
  note "Knoten $node hält $(held "$node" | grep -c . || true) von $# Objekten"
  until [[ $(held "$node" | sort) == "$expected" ]]; do
    if ((SECONDS - began > heal_patience)); then
      printf '  ABWEICHUNG  %-58s nach %ss: %s\n' "Knoten $node holt nach" "$heal_patience" \
        "$(diff <(echo "$expected") <(held "$node" | sort) | grep '^[<>]' | tr '\n' ' ')"
      deviations=$((deviations + 1))
      return
    fi
    sleep 5
  done
  printf '  ok          %-58s nach %ss\n' "Knoten $node hält genau die $# Objekte" "$((SECONDS - began))"
}

names() { local first=$1 last=$2 tag=$3; for ((i = first; i <= last; i++)); do printf '%s-%02d ' "$tag" "$i"; done; }

docker network create "$network" >/dev/null
for node in 1 2 3 4; do
  start_node "$node"
done
for node in 1 2 3 4; do
  wait_ready "$node"
done

echo "== Alle vier Knoten laufen"
expect "Bucket anlegen" 200 "$(s3 1 PUT "/$bucket")"
read -ra first <<<"$(names 1 10 a)"
for i in "${!first[@]}"; do
  expect "${first[$i]} über Knoten $((i % 4 + 1)) schreiben" 200 "$(put $((i % 4 + 1)) "${first[$i]}")"
done
cp "$work/a-01" "$work/again"
expect "a-01 ein zweites Mal schreiben (If-None-Match)" 412 "$(s3 2 PUT "/$bucket/a-01" --header 'if-none-match: *' \
  --data-binary "@$work/again")"
read_all 2 "${first[@]}"

echo "== Knoten 4 fällt aus (abgeschossen)"
docker kill "$(container 4)" >/dev/null
read_all 1 "${first[@]}"
read -ra second <<<"$(names 1 10 b)"
write_all 1 200 "${second[@]}"
expect "a-01 ein zweites Mal schreiben (If-None-Match)" 412 "$(s3 1 PUT "/$bucket/a-01" --header 'if-none-match: *' \
  --data-binary "@$work/again")"
expect "a-10 löschen" 204 "$(s3 1 DELETE "/$bucket/a-10")"
listing=$(s3 1 GET "/$bucket?list-type=2")
expect "Bucket auflisten" 200 "$listing"
note "gelistet: $(grep -o '<Key>' "$work/body" | grep -c . || true) Objekte, erwartet 19"
first=("${first[@]:0:9}")

echo "== Knoten 4 kommt zurück"
docker start "$(container 4)" >/dev/null
wait_ready 4
await_heal 4 "${first[@]}" "${second[@]}"
expect "das gelöschte a-10 über Knoten 4 lesen" 404 "$(s3 4 GET "/$bucket/a-10")"
read_all 4 "${second[@]}"

echo "== Knoten 4 hängt (eingefroren)"
docker pause "$(container 4)" >/dev/null
read_all 1 "${first[@]:0:5}"
read -ra third <<<"$(names 1 5 c)"
write_all 1 200 "${third[@]}"
docker unpause "$(container 4)" >/dev/null
await_heal 4 "${first[@]}" "${second[@]}" "${third[@]}"

echo "== Knoten 3 und 4 fallen aus"
docker kill "$(container 3)" "$(container 4)" >/dev/null
read_all 1 "${first[@]:0:5}" "${second[@]:0:5}"
read -ra fourth <<<"$(names 1 3 d)"
# Mit der Hälfte der Laufwerke lässt sich lesen, aber nicht schreiben.
write_all 1 503 "${fourth[@]}"
docker start "$(container 3)" "$(container 4)" >/dev/null
wait_ready 3
wait_ready 4
# Ein abgelehnter Versuch hat nichts hinterlassen: If-None-Match lässt dieselben Namen wieder zu.
write_all 3 200 "${fourth[@]}"

echo "== Knoten 4 wird mit leerem Laufwerk ersetzt"
docker rm --force --volumes "$(container 4)" >/dev/null
start_node 4
wait_ready 4
await_heal 4 "${first[@]}" "${second[@]}" "${third[@]}" "${fourth[@]}"
read_all 4 "${first[@]}" "${second[@]}" "${third[@]}" "${fourth[@]}"

if ((deviations > 0)); then
  echo "$deviations Abweichungen" >&2
  exit 1
fi
echo "Der Verbund hat alle Ausfälle wie erwartet überstanden."
