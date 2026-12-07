package storage

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"
)

// The signature of S3, version 4, carried in the query of the address ("presigned URL"): whoever has the
// address may send exactly the request it was made for until it runs out. The body is not part of the
// signature; what is, apart from method, path and query, are the headers given as signed.

const (
	signingAlgorithm = "AWS4-HMAC-SHA256"
	signingService   = "s3"
	signingTerminal  = "aws4_request"
	unsignedPayload  = "UNSIGNED-PAYLOAD"
	amzDateFormat    = "20060102T150405Z"
	amzDayFormat     = "20060102"
)

type credentials struct {
	accessKey string
	secretKey string
	region    string
}

const upperHex = "0123456789ABCDEF"

// uriEncode encodes as the signature wants it: everything but the unreserved characters of RFC 3986, with
// upper-case hex digits. The separators of a path stay.
func uriEncode(value string, path bool) string {
	var encoded strings.Builder
	for i := range len(value) {
		c := value[i]
		unreserved := (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-' || c == '.' || c == '_' || c == '~'
		if unreserved || (path && c == '/') {
			encoded.WriteByte(c)
			continue
		}
		encoded.WriteByte('%')
		encoded.WriteByte(upperHex[c>>4])
		encoded.WriteByte(upperHex[c&15])
	}
	return encoded.String()
}

func hmacSHA256(key []byte, data string) []byte {
	mac := hmac.New(sha256.New, key)
	mac.Write([]byte(data))
	return mac.Sum(nil)
}

// presign returns the address for one request to base (scheme and host) under path. headers are the
// headers the request must carry besides Host, by lower-case name; at is when the address starts to work.
func presign(creds credentials, method string, base *url.URL, path string, query url.Values, headers map[string]string, at time.Time, validity time.Duration) string {
	day := at.Format(amzDayFormat)
	scope := day + "/" + creds.region + "/" + signingService + "/" + signingTerminal

	signed := map[string]string{"host": base.Host}
	for name, value := range headers {
		signed[strings.ToLower(name)] = strings.TrimSpace(value)
	}
	names := make([]string, 0, len(signed))
	for name := range signed {
		names = append(names, name)
	}
	slices.Sort(names)
	var canonicalHeaders strings.Builder
	for _, name := range names {
		canonicalHeaders.WriteString(name + ":" + signed[name] + "\n")
	}
	signedHeaders := strings.Join(names, ";")

	all := url.Values{}
	for name, values := range query {
		all[name] = values
	}
	all.Set("X-Amz-Algorithm", signingAlgorithm)
	all.Set("X-Amz-Credential", creds.accessKey+"/"+scope)
	all.Set("X-Amz-Date", at.Format(amzDateFormat))
	all.Set("X-Amz-Expires", strconv.Itoa(int(validity.Seconds())))
	all.Set("X-Amz-SignedHeaders", signedHeaders)
	keys := make([]string, 0, len(all))
	for name := range all {
		keys = append(keys, name)
	}
	slices.Sort(keys)
	pairs := make([]string, 0, len(keys))
	for _, name := range keys {
		for _, value := range all[name] {
			pairs = append(pairs, uriEncode(name, false)+"="+uriEncode(value, false))
		}
	}
	canonicalQuery := strings.Join(pairs, "&")
	canonicalPath := uriEncode(path, true)

	request := strings.Join([]string{method, canonicalPath, canonicalQuery, canonicalHeaders.String(), signedHeaders, unsignedPayload}, "\n")
	digest := sha256.Sum256([]byte(request))
	toSign := strings.Join([]string{signingAlgorithm, at.Format(amzDateFormat), scope, hex.EncodeToString(digest[:])}, "\n")

	key := hmacSHA256([]byte("AWS4"+creds.secretKey), day)
	key = hmacSHA256(key, creds.region)
	key = hmacSHA256(key, signingService)
	key = hmacSHA256(key, signingTerminal)
	signature := hex.EncodeToString(hmacSHA256(key, toSign))

	return base.Scheme + "://" + base.Host + canonicalPath + "?" + canonicalQuery + "&X-Amz-Signature=" + signature
}
