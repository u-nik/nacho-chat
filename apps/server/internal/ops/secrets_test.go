package ops

import (
	"bytes"
	"context"
	"crypto/ecdh"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// fakeAPI answers the job's calls like the Kubernetes API: it creates a Secret whose name it does not know yet and
// answers 409 for one it knows. Every request it receives is kept.
type fakeAPI struct {
	existing map[string]bool
	created  map[string]secretObject
	paths    []string
	tokens   []string
	types    []string
	status   int
	message  string
	// echo refuses with a message that quotes the object, as an admission webhook may; refused keeps it.
	echo    bool
	refused secretObject
	// cut announces a body for its 201 and 409 that it never sends.
	cut bool
}

func (f *fakeAPI) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.paths = append(f.paths, r.Method+" "+r.URL.Path)
	f.tokens = append(f.tokens, r.Header.Get("Authorization"))
	f.types = append(f.types, r.Header.Get("Content-Type"))
	if f.status != 0 {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(f.status)
		_ = json.NewEncoder(w).Encode(map[string]any{"kind": "Status", "message": f.message})
		return
	}
	body, err := io.ReadAll(r.Body)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	var secret secretObject
	if err := json.Unmarshal(body, &secret); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	if f.cut {
		w.Header().Set("Content-Length", "100")
	}
	if f.existing[secret.Metadata.Name] {
		w.WriteHeader(http.StatusConflict)
		return
	}
	if f.echo {
		f.refused = secret
		quoted := "admission webhook denied " + string(body)
		for _, value := range secret.Data {
			quoted += " " + string(value)
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusUnprocessableEntity)
		_ = json.NewEncoder(w).Encode(map[string]any{"kind": "Status", "message": quoted})
		return
	}
	f.existing[secret.Metadata.Name] = true
	f.created[secret.Metadata.Name] = secret
	w.WriteHeader(http.StatusCreated)
}

func newFakeAPI(t *testing.T, existing ...string) (*fakeAPI, Cluster) {
	t.Helper()
	api := &fakeAPI{existing: map[string]bool{}, created: map[string]secretObject{}}
	for _, name := range existing {
		api.existing[name] = true
	}
	server := httptest.NewTLSServer(api)
	t.Cleanup(server.Close)
	base, err := url.Parse(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	return api, Cluster{Base: base, Token: "token-of-the-job", Namespace: "chat", Client: server.Client()}
}

// The plan the chart renders for its defaults, in short: a Secret with every kind of field.
const testPlan = `{
  "labels": {"app.kubernetes.io/name": "nacho", "app.kubernetes.io/component": "generated-secret"},
  "secrets": [
    {"name": "nacho-app", "type": "Opaque", "fields": {
      "NACHO_SECRET_KEYS": {"generate": "key"},
      "NACHO_OIDC_CLIENT_SECRET": {"generate": "chars", "length": 40}}},
    {"name": "nacho-db-app", "type": "kubernetes.io/basic-auth", "fields": {
      "username": {"value": "nacho_app"},
      "password": {"generate": "chars", "length": 40}}},
    {"name": "nacho-push", "type": "Opaque", "fields": {"vapidPrivateKey": {"generate": "vapid"}}}
  ]
}`

func mustPlan(t *testing.T, raw string) SecretPlan {
	t.Helper()
	plan, err := ParseSecretPlan(raw)
	if err != nil {
		t.Fatalf("ParseSecretPlan: %v", err)
	}
	return plan
}

// A missing Secret is created in the job's namespace with its type, the labels and a value of the right shape in every
// field: what the roles, CloudNativePG and Keycloak read from it at their start.
func TestEnsureSecretsCreatesWhatIsMissing(t *testing.T) {
	api, cluster := newFakeAPI(t)
	var out bytes.Buffer
	if err := EnsureSecrets(context.Background(), cluster, mustPlan(t, testPlan), rand.Reader, &out); err != nil {
		t.Fatalf("EnsureSecrets: %v", err)
	}
	if want := "created nacho-app\ncreated nacho-db-app\ncreated nacho-push\n"; out.String() != want {
		t.Errorf("output %q, want %q", out.String(), want)
	}
	for i, path := range api.paths {
		if path != "POST /api/v1/namespaces/chat/secrets" {
			t.Errorf("request %d: %s, want POST to the Secrets of the namespace chat", i, path)
		}
		if api.tokens[i] != "Bearer token-of-the-job" || api.types[i] != "application/json" {
			t.Errorf("request %d: authorization %q, content type %q", i, api.tokens[i], api.types[i])
		}
	}

	app := api.created["nacho-app"]
	if app.APIVersion != "v1" || app.Kind != "Secret" || app.Type != "Opaque" {
		t.Errorf("nacho-app: %s %s of type %s", app.APIVersion, app.Kind, app.Type)
	}
	if app.Metadata.Labels["app.kubernetes.io/component"] != "generated-secret" || len(app.Metadata.Labels) != 2 {
		t.Errorf("nacho-app: labels %v", app.Metadata.Labels)
	}
	// What apps/server/internal/config accepts: base64 keys of 32 bytes.
	if key, err := base64.StdEncoding.DecodeString(string(app.Data["NACHO_SECRET_KEYS"])); err != nil || len(key) != 32 {
		t.Errorf("NACHO_SECRET_KEYS: %d bytes, %v; want 32 in base64", len(key), err)
	}
	if client := app.Data["NACHO_OIDC_CLIENT_SECRET"]; !regexp.MustCompile(`^[A-Za-z0-9]{40}$`).Match(client) {
		t.Errorf("NACHO_OIDC_CLIENT_SECRET: want 40 letters and digits, got %d bytes", len(client))
	}

	db := api.created["nacho-db-app"]
	user, password := string(db.Data["username"]), db.Data["password"]
	if db.Type != "kubernetes.io/basic-auth" || user != "nacho_app" || len(password) != 40 {
		t.Errorf("nacho-db-app: type %s, username %q, password of %d bytes", db.Type, user, len(password))
	}

	// What the server accepts as NACHO_PUSH_VAPID_PRIVATE_KEY: a private key on P-256 in base64url.
	raw, err := base64.RawURLEncoding.DecodeString(string(api.created["nacho-push"].Data["vapidPrivateKey"]))
	if err != nil || len(raw) != 32 {
		t.Fatalf("vapidPrivateKey: %d bytes, %v", len(raw), err)
	}
	if _, err := ecdh.P256().NewPrivateKey(raw); err != nil {
		t.Errorf("vapidPrivateKey is no key on P-256: %v", err)
	}
}

// A Secret that is there already stays as it is, whatever it holds: the job neither reads nor changes it, and goes on
// with the next one. Two runs therefore never give an installation two values.
func TestEnsureSecretsLeavesExistingSecrets(t *testing.T) {
	api, cluster := newFakeAPI(t, "nacho-app", "nacho-push")
	var out bytes.Buffer
	if err := EnsureSecrets(context.Background(), cluster, mustPlan(t, testPlan), rand.Reader, &out); err != nil {
		t.Fatalf("EnsureSecrets: %v", err)
	}
	want := "exists nacho-app, left as it is\ncreated nacho-db-app\nexists nacho-push, left as it is\n"
	if out.String() != want {
		t.Errorf("output %q, want %q", out.String(), want)
	}
	if len(api.created) != 1 {
		t.Errorf("created %d Secrets, want only nacho-db-app", len(api.created))
	}
	for _, path := range api.paths {
		if !strings.HasPrefix(path, "POST ") {
			t.Errorf("request %s: the job only creates", path)
		}
	}
}

// A refusal of the API stops the job with the Secret's name and the API's reason; the generated values appear neither
// in the error nor in the output.
func TestEnsureSecretsStopsAtARefusal(t *testing.T) {
	api, cluster := newFakeAPI(t)
	api.status = http.StatusForbidden
	api.message = `secrets is forbidden: User "system:serviceaccount:chat:nacho-secrets" cannot create resource "secrets"`
	var out bytes.Buffer
	err := EnsureSecrets(context.Background(), cluster, mustPlan(t, testPlan), rand.Reader, &out)
	if err == nil || !strings.Contains(err.Error(), "nacho-app") || !strings.Contains(err.Error(), "status 403") ||
		!strings.Contains(err.Error(), "cannot create resource") {
		t.Errorf("error %v, want nacho-app, status 403 and the API's message", err)
	}
	if len(api.paths) != 1 || out.Len() != 0 {
		t.Errorf("%d requests and output %q after the refusal, want one and none", len(api.paths), out.String())
	}
}

// The status decides: a 201 or 409 whose body breaks off counts as created or there already.
func TestEnsureSecretsDecidesByTheStatus(t *testing.T) {
	api, cluster := newFakeAPI(t, "nacho-app")
	api.cut = true
	var out bytes.Buffer
	if err := EnsureSecrets(context.Background(), cluster, mustPlan(t, testPlan), rand.Reader, &out); err != nil {
		t.Fatalf("EnsureSecrets: %v", err)
	}
	want := "exists nacho-app, left as it is\ncreated nacho-db-app\ncreated nacho-push\n"
	if out.String() != want {
		t.Errorf("output %q, want %q", out.String(), want)
	}
}

// A webhook that quotes the refused object in its message does not bring the generated values into the error: they
// are redacted there, as they are and in base64, while the rest of the message stays, the user name as well.
func TestEnsureSecretsRedactsAQuotedRefusal(t *testing.T) {
	api, cluster := newFakeAPI(t, "nacho-app")
	api.echo = true
	err := EnsureSecrets(context.Background(), cluster, mustPlan(t, testPlan), rand.Reader, io.Discard)
	if err == nil || !strings.Contains(err.Error(), "nacho-db-app: status 422: admission webhook denied") ||
		!strings.Contains(err.Error(), "nacho_app") {
		t.Fatalf("error %v, want nacho-db-app, status 422 and the webhook's message with the user name", err)
	}
	if len(api.refused.Data) == 0 {
		t.Fatal("the webhook saw no values")
	}
	for key, value := range api.refused.Data {
		if key == "username" {
			continue
		}
		if strings.Contains(err.Error(), string(value)) ||
			strings.Contains(err.Error(), base64.StdEncoding.EncodeToString(value)) {
			t.Errorf("the error shows the value of %s", key)
		}
	}
}

// Without random bytes the job creates nothing rather than a weak value.
func TestEnsureSecretsNeedsRandomness(t *testing.T) {
	api, cluster := newFakeAPI(t)
	err := EnsureSecrets(context.Background(), cluster, mustPlan(t, testPlan), failingReader{}, io.Discard)
	if err == nil || !strings.Contains(err.Error(), "nacho-app") {
		t.Errorf("error %v, want one for nacho-app", err)
	}
	if len(api.paths) != 0 {
		t.Errorf("%d requests, want none", len(api.paths))
	}
}

type failingReader struct{}

func (failingReader) Read([]byte) (int, error) { return 0, errors.New("no entropy") }

// Letters and digits are drawn evenly: no character is favoured by folding the bytes above the last full alphabet.
func TestRandomCharsAreEven(t *testing.T) {
	// Every byte value once: those below 248 map onto the 62 characters exactly four times each, the rest are dropped.
	all := make([]byte, 256)
	for i := range all {
		all[i] = byte(i)
	}
	chars, err := randomChars(248, bytes.NewReader(all))
	if err != nil {
		t.Fatalf("randomChars: %v", err)
	}
	counts := map[byte]int{}
	for _, c := range chars {
		counts[c]++
	}
	if len(counts) != len(alphanumeric) {
		t.Errorf("%d different characters, want %d", len(counts), len(alphanumeric))
	}
	for c, n := range counts {
		if n != 4 {
			t.Errorf("%q drawn %d times, want 4", c, n)
		}
	}
}

// The plan comes from the chart, but the job checks it before it creates anything.
func TestParseSecretPlanRefusesWhatItCannotCreate(t *testing.T) {
	cases := map[string]string{
		"not JSON":    `secrets`,
		"unknown key": `{"secrets":[{"name":"a","type":"Opaque","fields":{"k":{"value":"v"}}}],"extra":1}`,
		"no Secret":   `{"secrets":[]}`,
		"bad name":    `{"secrets":[{"name":"Nacho_App","type":"Opaque","fields":{"k":{"value":"v"}}}]}`,
		"twice": `{"secrets":[{"name":"a","type":"Opaque","fields":{"k":{"value":"v"}}},
			{"name":"a","type":"Opaque","fields":{"k":{"value":"v"}}}]}`,
		"bad type":        `{"secrets":[{"name":"a","type":"kubernetes.io/tls","fields":{"k":{"value":"v"}}}]}`,
		"no field":        `{"secrets":[{"name":"a","type":"Opaque","fields":{}}]}`,
		"bad key":         `{"secrets":[{"name":"a","type":"Opaque","fields":{"a key":{"value":"v"}}}]}`,
		"value and kind":  `{"secrets":[{"name":"a","type":"Opaque","fields":{"k":{"value":"v","generate":"key"}}}]}`,
		"neither":         `{"secrets":[{"name":"a","type":"Opaque","fields":{"k":{}}}]}`,
		"unknown kind":    `{"secrets":[{"name":"a","type":"Opaque","fields":{"k":{"generate":"uuid"}}}]}`,
		"short chars":     `{"secrets":[{"name":"a","type":"Opaque","fields":{"k":{"generate":"chars","length":8}}}]}`,
		"length with key": `{"secrets":[{"name":"a","type":"Opaque","fields":{"k":{"generate":"key","length":40}}}]}`,
	}
	for name, raw := range cases {
		if _, err := ParseSecretPlan(raw); err == nil {
			t.Errorf("%s: accepted %s", name, raw)
		}
	}
	if _, err := ParseSecretPlan(testPlan); err != nil {
		t.Errorf("the chart's plan: %v", err)
	}
}

// In the pod, the job reaches the API server named by the environment with the service account's token and
// namespace, and trusts only the cluster's authority.
func TestInClusterReadsTheServiceAccount(t *testing.T) {
	server := httptest.NewTLSServer(http.NotFoundHandler())
	defer server.Close()
	dir := t.TempDir()
	authority := server.Certificate().Raw
	pem := "-----BEGIN CERTIFICATE-----\n" + base64.StdEncoding.EncodeToString(authority) + "\n-----END CERTIFICATE-----\n"
	for name, content := range map[string]string{"token": "token-of-the-job\n", "namespace": "chat", "ca.crt": pem} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	address, err := url.Parse(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	cluster, err := inCluster(address.Hostname(), address.Port(), dir)
	if err != nil {
		t.Fatalf("inCluster: %v", err)
	}
	if cluster.Base.String() != server.URL || cluster.Token != "token-of-the-job" || cluster.Namespace != "chat" {
		t.Errorf("cluster %s, token %q, namespace %q", cluster.Base, cluster.Token, cluster.Namespace)
	}
	// The TLS handshake succeeds with the authority from the directory alone; the server answers 404 to anything.
	response, err := cluster.Client.Get(server.URL)
	if err != nil {
		t.Fatalf("calling the API server: %v", err)
	}
	_ = response.Body.Close()
	if response.StatusCode != http.StatusNotFound {
		t.Errorf("status %d, want 404", response.StatusCode)
	}

	if _, err := inCluster("", "", dir); err == nil {
		t.Error("accepted a process outside a pod")
	}
	if err := os.WriteFile(filepath.Join(dir, "ca.crt"), []byte("no certificate"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := inCluster("10.43.0.1", "443", dir); err == nil {
		t.Error("accepted an authority without a certificate")
	}
}
