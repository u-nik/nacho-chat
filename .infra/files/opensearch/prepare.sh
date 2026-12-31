# Runs before the bundled OpenSearch, in the image's bash: puts its configuration together, and empties the volume where
# what lies on it does not fit any more. The index is made from PostgreSQL, so an empty volume costs the search the parts
# of words until worker has built it anew, and nothing else (docs/specification.md 5.11).
#
# From templates/opensearch.yaml: MEMORY_LIMIT (MiB, of the container opensearch), SEARCH_USER and SEARCH_PASSWORD.
set -euo pipefail
umask 077

home=/usr/share/opensearch
volume=/var/lib/opensearch
given=/etc/nacho-opensearch
config=/config

random() { head -c 32 /dev/urandom | sha256sum | cut -c 1-64; }

if [[ ! "$SEARCH_USER" =~ ^[A-Za-z0-9._-]+$ ]]; then
  echo "The user name in the Secret may hold only letters, digits and . _ -" >&2
  exit 1
fi

# The image's own configuration, with the chart's in place of the server's settings and of its demo users.
cp -r "$home/config/." "$config/"
rm -f "$config"/opensearch-security/*
cp "$given/config.yml" "$given/roles.yml" "$config/opensearch-security/"
for type in actiongroups:action_groups rolesmapping:roles_mapping tenants:tenants nodesdn:nodes_dn; do
  printf '_meta:\n  type: %s\n  config_version: 2\n' "${type%%:*}" >"$config/opensearch-security/${type#*:}.yml"
done

# Half of the memory for the heap, as OpenSearch recommends; Lucene reads the index through the other half. Without the
# image's log of the garbage collector and its dump of the heap, which would hold messages: neither has a place to go.
sed -E '/^-Xm[sx]|Xlog:gc|Xloggc|HeapDump|ErrorFile/d' "$home/config/jvm.options" >"$config/jvm.options"
printf -- '-Xms%dm\n-Xmx%dm\n' "$((MEMORY_LIMIT / 2))" "$((MEMORY_LIMIT / 2))" >"$config/jvm.options.d/nacho.options"

# The transport's certificate, which trusts only itself; its password goes into the server's store of secrets.
cp "$given/opensearch.yml" "$config/"
secret=$(random)
export secret
store=(-keystore "$config/transport.p12" -storetype PKCS12 -storepass:env secret)
keytool -genkeypair -alias node -keyalg EC -groupname secp256r1 -validity 3650 -dname CN=nacho-opensearch "${store[@]}"
keytool -exportcert -alias node "${store[@]}" | keytool -importcert -noprompt -alias trusted "${store[@]}"
printf '%s\n' "$secret" "$secret" | OPENSEARCH_PATH_CONF=$config "$home/bin/opensearch-keystore" add --force --stdin \
  plugins.security.ssl.transport.{keystore,truststore}_password_secure

# The server takes users and rights from these files only onto an empty volume, and it refuses one of a newer version or
# of one long past. So the volume starts anew with another password, other rights or another major version, and with an
# older version than the one that wrote it. It keeps a salted sum of what it was made with, not the password.
jars=("$home"/lib/opensearch-[0-9]*.jar)
version=$(basename "${jars[0]}" .jar)
version=${version#opensearch-}
sum() {
  { printf '%s\n' "$1" "$SEARCH_USER" "$SEARCH_PASSWORD" && cat "$config"/opensearch-security/*.yml; } |
    sha256sum | cut -c 1-64
}
salt='' made='' wrote=0
if [[ -f "$volume/nacho" ]]; then
  read -r salt made wrote <"$volume/nacho" || true
fi
older=$(printf '%s\n' "$version" "$wrote" | sort -V | head -1)
if [[ -z "$salt" || "$made" != "$(sum "$salt")" || "${wrote%%.*}" != "${version%%.*}" || "$older" != "$wrote" ]]; then
  echo "The volume is empty, or was made with another password, other rights or another version: the index starts anew."
  rm -rf "$volume/data"
  salt=$(random)
  made=$(sum "$salt")
fi
printf '%s %s %s\n' "$salt" "$made" "$version" >"$volume/nacho.new"
mv "$volume/nacho.new" "$volume/nacho"

# The rights come with the user, by name (security/roles.yml).
hash=$("$home/plugins/opensearch-security/tools/hash.sh" -env SEARCH_PASSWORD | tail -1)
cat >"$config/opensearch-security/internal_users.yml" <<YAML
_meta:
  type: internalusers
  config_version: 2
"$SEARCH_USER":
  hash: "$hash"
  opendistro_security_roles: [nacho]
YAML
