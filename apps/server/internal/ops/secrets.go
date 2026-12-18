package ops

import (
	"bytes"
	"context"
	"crypto/ecdh"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

// The Secrets job of the chart (.infra/templates/secrets.yaml, docs/specification.md 7.6) runs `nacho secrets` before
// every installation and upgrade. The chart lists the Secrets that need nothing but random values and that its
// switches require; the job creates each one that is missing and leaves every other one as it is, without reading it.
// That is the whole contract: no Secret is ever changed, so a value once in use stays, under ArgoCD as well, which
// runs the job on every sync.

const (
	// secretsTimeout bounds one call to the Kubernetes API.
	secretsTimeout = 30 * time.Second
	// serviceAccountDir is where Kubernetes mounts the token, the authority and the namespace of the pod's service
	// account.
	serviceAccountDir = "/var/run/secrets/kubernetes.io/serviceaccount"
)

// SecretPlan is what the chart hands the job in NACHO_SECRETS, as JSON.
type SecretPlan struct {
	// Labels go on every Secret the job creates.
	Labels  map[string]string `json:"labels"`
	Secrets []PlannedSecret   `json:"secrets"`
}

// PlannedSecret is one Secret the installation needs: its name, its type and how each field gets its value.
type PlannedSecret struct {
	Name   string                  `json:"name"`
	Type   string                  `json:"type"`
	Fields map[string]PlannedField `json:"fields"`
}

// PlannedField is either a fixed value (a user name the chart creates the role under) or one to generate:
//
//	key    32 random bytes in standard base64, one of NACHO_SECRET_KEYS
//	vapid  the 32 bytes of a new private key on P-256 in base64url without padding, for Web Push
//	chars  Length random letters and digits: passwords, client secrets, keys of the object storage
type PlannedField struct {
	Value    string `json:"value,omitempty"`
	Generate string `json:"generate,omitempty"`
	Length   int    `json:"length,omitempty"`
}

var (
	// A Secret's name: a DNS subdomain (RFC 1123), as Kubernetes requires.
	secretNamePattern = regexp.MustCompile(`^[a-z0-9]([-a-z0-9]*[a-z0-9])?(\.[a-z0-9]([-a-z0-9]*[a-z0-9])?)*$`)
	// A key in a Secret's data.
	secretKeyPattern = regexp.MustCompile(`^[-._a-zA-Z0-9]+$`)
	secretTypes      = map[string]bool{"Opaque": true, "kubernetes.io/basic-auth": true}
)

// ParseSecretPlan reads and checks the plan: every name, type and field must be something the job can create.
func ParseSecretPlan(raw string) (SecretPlan, error) {
	var plan SecretPlan
	decoder := json.NewDecoder(strings.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&plan); err != nil {
		return SecretPlan{}, fmt.Errorf("secrets: NACHO_SECRETS is not a plan: %w", err)
	}
	if len(plan.Secrets) == 0 {
		return SecretPlan{}, errors.New("secrets: NACHO_SECRETS lists no Secret")
	}
	seen := map[string]bool{}
	for _, secret := range plan.Secrets {
		if len(secret.Name) > 253 || !secretNamePattern.MatchString(secret.Name) {
			return SecretPlan{}, fmt.Errorf("secrets: %q is not the name of a Secret", secret.Name)
		}
		if seen[secret.Name] {
			return SecretPlan{}, fmt.Errorf("secrets: %s is listed twice", secret.Name)
		}
		seen[secret.Name] = true
		if !secretTypes[secret.Type] {
			return SecretPlan{}, fmt.Errorf("secrets: %s: type %q, want Opaque or kubernetes.io/basic-auth",
				secret.Name, secret.Type)
		}
		if len(secret.Fields) == 0 {
			return SecretPlan{}, fmt.Errorf("secrets: %s has no field", secret.Name)
		}
		for key, field := range secret.Fields {
			if len(key) > 253 || !secretKeyPattern.MatchString(key) {
				return SecretPlan{}, fmt.Errorf("secrets: %s: %q is not a key of a Secret", secret.Name, key)
			}
			if err := checkField(field); err != nil {
				return SecretPlan{}, fmt.Errorf("secrets: %s.%s: %w", secret.Name, key, err)
			}
		}
	}
	return plan, nil
}

func checkField(field PlannedField) error {
	if (field.Value == "") == (field.Generate == "") {
		return errors.New("either a value or what to generate")
	}
	switch field.Generate {
	case "", "key", "vapid":
		if field.Length != 0 {
			return errors.New("a length only with chars")
		}
	case "chars":
		if field.Length < 16 || field.Length > 128 {
			return fmt.Errorf("length %d, want 16 to 128", field.Length)
		}
	default:
		return fmt.Errorf("cannot generate %q, only key, vapid or chars", field.Generate)
	}
	return nil
}

// Cluster is the Kubernetes API of the namespace the job runs in.
type Cluster struct {
	// Base is the API server, https://<host>:<port>.
	Base      *url.URL
	Token     string
	Namespace string
	Client    *http.Client
}

// InCluster is the API server and the namespace as the pod's service account sees them.
func InCluster() (Cluster, error) {
	return inCluster(os.Getenv("KUBERNETES_SERVICE_HOST"), os.Getenv("KUBERNETES_SERVICE_PORT"), serviceAccountDir)
}

func inCluster(host, port, dir string) (Cluster, error) {
	if host == "" || port == "" {
		return Cluster{}, errors.New(
			"secrets: not in a pod (KUBERNETES_SERVICE_HOST and KUBERNETES_SERVICE_PORT are missing)")
	}
	token, err := os.ReadFile(filepath.Join(dir, "token"))
	if err != nil {
		return Cluster{}, fmt.Errorf("secrets: the service account's token: %w", err)
	}
	namespace, err := os.ReadFile(filepath.Join(dir, "namespace"))
	if err != nil {
		return Cluster{}, fmt.Errorf("secrets: the service account's namespace: %w", err)
	}
	authority, err := os.ReadFile(filepath.Join(dir, "ca.crt"))
	if err != nil {
		return Cluster{}, fmt.Errorf("secrets: the cluster's certificate authority: %w", err)
	}
	roots := x509.NewCertPool()
	if !roots.AppendCertsFromPEM(authority) {
		return Cluster{}, errors.New("secrets: the cluster's certificate authority holds no certificate")
	}
	// Straight to the API server: a proxy from the environment is meant for calls outside the cluster.
	transport := &http.Transport{
		Proxy:               nil,
		TLSClientConfig:     &tls.Config{RootCAs: roots, MinVersion: tls.VersionTLS12},
		TLSHandshakeTimeout: 10 * time.Second,
	}
	return Cluster{
		Base:      &url.URL{Scheme: "https", Host: net.JoinHostPort(host, port)},
		Token:     strings.TrimSpace(string(token)),
		Namespace: strings.TrimSpace(string(namespace)),
		Client:    &http.Client{Transport: transport},
	}, nil
}

// EnsureSecrets creates every Secret of the plan that is missing, one after the other, with values from random (the
// Web Push key comes from crypto/rand whatever random is: crypto/ecdh ignores the reader since Go 1.26), and
// writes one line per Secret to out: created, or there already and left as it is. It never reads an existing Secret
// and writes no generated value anywhere but into the Secret it creates; a refusal of the API comes back with them
// redacted, while the values given in the plan (user names) may appear in it. At the first call that fails it stops
// and returns why; the job tries again, and what it created stays.
func EnsureSecrets(ctx context.Context, cluster Cluster, plan SecretPlan, random io.Reader, out io.Writer) error {
	for _, planned := range plan.Secrets {
		data, err := generateFields(planned.Fields, random)
		if err != nil {
			return fmt.Errorf("secrets: %s: %w", planned.Name, err)
		}
		created, err := createSecret(ctx, cluster, planned, plan.Labels, data)
		if err != nil {
			return fmt.Errorf("secrets: %s: %w", planned.Name, err)
		}
		line := "exists " + planned.Name + ", left as it is\n"
		if created {
			line = "created " + planned.Name + "\n"
		}
		if _, err := io.WriteString(out, line); err != nil {
			return fmt.Errorf("secrets: %w", err)
		}
	}
	return nil
}

func generateFields(fields map[string]PlannedField, random io.Reader) (map[string][]byte, error) {
	data := make(map[string][]byte, len(fields))
	for key, field := range fields {
		value, err := generateField(field, random)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", key, err)
		}
		data[key] = value
	}
	return data, nil
}

func generateField(field PlannedField, random io.Reader) ([]byte, error) {
	switch field.Generate {
	case "":
		return []byte(field.Value), nil
	case "key":
		key := make([]byte, 32)
		if _, err := io.ReadFull(random, key); err != nil {
			return nil, err
		}
		return []byte(base64.StdEncoding.EncodeToString(key)), nil
	case "vapid":
		key, err := ecdh.P256().GenerateKey(random)
		if err != nil {
			return nil, err
		}
		return []byte(base64.RawURLEncoding.EncodeToString(key.Bytes())), nil
	case "chars":
		return randomChars(field.Length, random)
	}
	return nil, fmt.Errorf("cannot generate %q", field.Generate)
}

const alphanumeric = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"

// randomChars draws length letters and digits, each equally likely: a byte at or above the largest multiple of the
// alphabet's size is dropped instead of folded, which would favour the first characters.
func randomChars(length int, random io.Reader) ([]byte, error) {
	limit := byte(256 - 256%len(alphanumeric))
	chars := make([]byte, 0, length)
	buffer := make([]byte, length)
	for len(chars) < length {
		if _, err := io.ReadFull(random, buffer); err != nil {
			return nil, err
		}
		for _, b := range buffer {
			if b < limit && len(chars) < length {
				chars = append(chars, alphanumeric[int(b)%len(alphanumeric)])
			}
		}
	}
	return chars, nil
}

type secretObject struct {
	APIVersion string            `json:"apiVersion"`
	Kind       string            `json:"kind"`
	Metadata   secretMetadata    `json:"metadata"`
	Type       string            `json:"type"`
	Data       map[string][]byte `json:"data"`
}

type secretMetadata struct {
	Name   string            `json:"name"`
	Labels map[string]string `json:"labels,omitempty"`
}

// createSecret creates the Secret and reports whether it did; false means one of that name was already there.
func createSecret(
	ctx context.Context, cluster Cluster, planned PlannedSecret, labels map[string]string, data map[string][]byte,
) (bool, error) {
	body, err := json.Marshal(secretObject{
		APIVersion: "v1",
		Kind:       "Secret",
		Metadata:   secretMetadata{Name: planned.Name, Labels: labels},
		Type:       planned.Type,
		// encoding/json writes []byte in standard base64, as the API expects data.
		Data: data,
	})
	if err != nil {
		return false, err
	}
	target := cluster.Base.JoinPath("api", "v1", "namespaces", cluster.Namespace, "secrets")
	ctx, cancel := context.WithTimeout(ctx, secretsTimeout)
	defer cancel()
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, target.String(), bytes.NewReader(body))
	if err != nil {
		return false, err
	}
	request.Header.Set("Authorization", "Bearer "+cluster.Token)
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Accept", "application/json")
	response, err := cluster.Client.Do(request)
	if err != nil {
		return false, err
	}
	defer func() { _ = response.Body.Close() }()
	// The status decides; the body of a 201 or 409 is not needed, and a failure to read it changes nothing.
	switch response.StatusCode {
	case http.StatusCreated:
		return true, nil
	case http.StatusConflict:
		return false, nil
	}
	answer, err := io.ReadAll(io.LimitReader(response.Body, 64<<10))
	if err != nil {
		return false, fmt.Errorf("status %d, reading the answer: %w", response.StatusCode, err)
	}
	// The API's Status names what went wrong (no right to create, an invalid name). An admission webhook may quote the
	// object it refused, so the generated values are taken out first.
	var status struct {
		Message string `json:"message"`
	}
	if json.Unmarshal(answer, &status) == nil && status.Message != "" {
		return false, fmt.Errorf("status %d: %s", response.StatusCode, redactGenerated(status.Message, planned, data))
	}
	return false, fmt.Errorf("status %d", response.StatusCode)
}

// redactGenerated replaces every generated value of the Secret in message, as it is and in base64, the form of the
// request. The values given in the plan (user names) are no secrets and stay.
func redactGenerated(message string, planned PlannedSecret, data map[string][]byte) string {
	for key, field := range planned.Fields {
		if field.Generate == "" || len(data[key]) == 0 {
			continue
		}
		for _, form := range []string{string(data[key]), base64.StdEncoding.EncodeToString(data[key])} {
			message = strings.ReplaceAll(message, form, "[redacted]")
		}
	}
	return message
}
