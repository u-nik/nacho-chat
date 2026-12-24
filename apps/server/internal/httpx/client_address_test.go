package httpx

import (
	"net/http/httptest"
	"testing"
)

func TestTheAddressOfTheClientComesFromTheNamedProxies(t *testing.T) {
	for name, tc := range map[string]struct {
		proxies   int
		forwarded []string
		remote    string
		want      string
		certain   bool
	}{
		"no proxies named":                     {0, []string{"203.0.113.7"}, "10.0.0.5:4711", "10.0.0.5", false},
		"no proxies named, no header":          {0, nil, "203.0.113.7:4711", "203.0.113.7", false},
		"one proxy":                            {1, []string{"203.0.113.7"}, "10.0.0.5:4711", "203.0.113.7", true},
		"one proxy, the browser made one up":   {1, []string{"198.51.100.1, 203.0.113.7"}, "10.0.0.5:4711", "203.0.113.7", true},
		"two proxies":                          {2, []string{"203.0.113.7, 192.0.2.10"}, "10.0.0.5:4711", "203.0.113.7", true},
		"two proxies in two headers":           {2, []string{"198.51.100.1,203.0.113.7", "192.0.2.10"}, "10.0.0.5:4711", "203.0.113.7", true},
		"two proxies, only one wrote":          {2, []string{"203.0.113.7"}, "10.0.0.5:4711", "10.0.0.5", false},
		"past the proxies, inside the cluster": {1, nil, "10.0.0.9:4711", "10.0.0.9", false},
		"an entry that is no address":          {1, []string{"unknown"}, "10.0.0.5:4711", "10.0.0.5", false},
		"an empty entry":                       {1, []string{"203.0.113.7,"}, "10.0.0.5:4711", "10.0.0.5", false},
		"with a port":                          {1, []string{"203.0.113.7:52100"}, "10.0.0.5:4711", "203.0.113.7", true},
		"IPv6":                                 {1, []string{"2001:db8::7"}, "[fd00::5]:4711", "2001:db8::7", true},
		"IPv6 with a port":                     {1, []string{"[2001:db8::7]:52100"}, "[fd00::5]:4711", "2001:db8::7", true},
		"IPv4 written as IPv6":                 {1, []string{"::ffff:203.0.113.7"}, "10.0.0.5:4711", "203.0.113.7", true},
		"the connection over IPv6":             {0, nil, "[fe80::1%eth0]:4711", "fe80::1", false},
	} {
		t.Run(name, func(t *testing.T) {
			r := httptest.NewRequest("POST", "/auth/sign-ins", nil)
			r.RemoteAddr = tc.remote
			for _, value := range tc.forwarded {
				r.Header.Add("X-Forwarded-For", value)
			}
			address, certain := ClientAddress(r, tc.proxies)
			if address.String() != tc.want || certain != tc.certain {
				t.Errorf("%s, certain %v; want %s, %v", address, certain, tc.want, tc.certain)
			}
		})
	}
}
