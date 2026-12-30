package ratelimit

import (
	"time"

	"github.com/prometheus/client_golang/prometheus"
)

// Class is a kind of action with a bucket of its own: a burst of searches does not cost messages.
type Class string

const (
	// Messages: sending, answering in a thread, editing and deleting, taking a file off a message or the composer.
	Messages Class = "messages"
	// Commands: slash commands, which can do what several routes do.
	Commands Class = "commands"
	// Search: the search over the messages of a space.
	Search Class = "search"
	// Reactions: setting and removing an emoji, pinning and unpinning a message, saving one, marking a conversation as a
	// favorite, changing the links of a conversation.
	Reactions Class = "reactions"
	// Members: the member list of a space and the search in it, asked again whenever the typing of a mention
	// rests. The files of a conversation and the search in their names count here as well.
	Members Class = "members"
	// MemberPages: the pages of the member list after the first. A client reads the list to the end to
	// search in the browser, up to a hundred pages for the largest space, and reads it again when it changes.
	// The pages of the audit log and of the files of a conversation after the first count here as well: both
	// reload every page they show.
	MemberPages Class = "member_pages"
	// Pictures: setting and removing an avatar, a member's picture in a space or an icon. Each is decoded and
	// written anew.
	Pictures Class = "pictures"
	// Notifications: level, push subscription and the text of a notification.
	Notifications Class = "notifications"
	// Drafts: saving and deleting what is being written. A device saves two seconds after the last key, and when the
	// composer loses the focus.
	Drafts Class = "drafts"
	// Exports: the information about an account and the export of a space. Each reads everything there is.
	Exports Class = "exports"
	// Webhooks: the calls of one incoming webhook, counted per webhook instead of per account.
	Webhooks Class = "webhooks"
	// Workflows: starting a workflow by hand. Each start is a run that sends as a bot.
	Workflows Class = "workflows"
	// WorkflowHooks: the calls of the address of a workflow that starts from a webhook, counted per address
	// (the activation) instead of per account.
	WorkflowHooks Class = "workflow_hooks"
	// Credentials: the changes of the sign-in in the account's settings and the proposal of a secret for one-time
	// codes. Each change checks the password with a hash that costs memory and time, and a new address gets an email.
	Credentials Class = "credentials"
	// DomainChecks: the questions of the owners to the DNS about a domain of a space, counted per space instead of per
	// account.
	DomainChecks Class = "domain_checks"
	// Administration: what platform admins look at and change (docs/specification.md 3.37). The search in the spaces asks
	// whenever the typing rests, and looking up addresses one after the other is not what it is for.
	Administration Class = "administration"
	// SignInFailures: what fails before there is a session, a wrong password, code, passkey, link or captcha, counted
	// per IP address instead of per account. What succeeds is given back (Return).
	SignInFailures Class = "sign_in_failures"
	// ClientErrors: the errors a web client reports, counted per session instead of per account: each device has
	// its own. StrangerErrors: those without a session, per IP address.
	ClientErrors   Class = "client_errors"
	StrangerErrors Class = "stranger_errors"
)

// Rules says what each class allows.
type Rules map[Class]Rule

// Defaults are generous for a person and tight for a script (docs/specification.md 5.7).
func Defaults() Rules {
	return Rules{
		Messages:      {Burst: 30, Every: time.Second},
		Commands:      {Burst: 10, Every: 3 * time.Second},
		Search:        {Burst: 20, Every: 3 * time.Second},
		Reactions:     {Burst: 30, Every: 500 * time.Millisecond},
		Members:       {Burst: 60, Every: 500 * time.Millisecond},
		MemberPages:   {Burst: 300, Every: 100 * time.Millisecond},
		Pictures:      {Burst: 10, Every: 30 * time.Second},
		Notifications: {Burst: 60, Every: 500 * time.Millisecond},
		Drafts:        {Burst: 60, Every: 500 * time.Millisecond},
		Exports:       {Burst: 5, Every: 5 * time.Minute},
		Webhooks:      {Burst: 10, Every: time.Second},
		Workflows:     {Burst: 5, Every: 2 * time.Second},
		WorkflowHooks: {Burst: 10, Every: time.Second},
		Credentials:   {Burst: 10, Every: time.Minute},
		// Each domain of a space once, and after that one of them every half minute.
		DomainChecks:   {Burst: 10, Every: 30 * time.Second},
		Administration: {Burst: 30, Every: 2 * time.Second},
		// Many people can be behind one address; whoever goes on failing gets thirty more in five minutes.
		SignInFailures: {Burst: 30, Every: 10 * time.Second},
		// A page reports ten errors at the most.
		ClientErrors:   {Burst: 20, Every: 30 * time.Second},
		StrangerErrors: {Burst: 60, Every: time.Second},
	}
}

// Scaled multiplies every rule by factor: factor times the burst and factor times as fast. Locally the
// browser tests fill long histories in seconds.
func (r Rules) Scaled(factor int) Rules {
	if factor <= 1 {
		return r
	}
	scaled := make(Rules, len(r))
	for class, rule := range r {
		scaled[class] = Rule{Burst: rule.Burst * factor, Every: rule.Every / time.Duration(factor)}
	}
	return scaled
}

// ForTokens is what the rules allow a bot's token: half the burst of a person, at least one, refilled at
// the same pace (docs/specification.md 5.7). A script needs no burst of a person who scrolls back.
func (r Rules) ForTokens() Rules {
	halved := make(Rules, len(r))
	for class, rule := range r {
		halved[class] = Rule{Burst: max(rule.Burst/2, 1), Every: rule.Every}
	}
	return halved
}

// Set holds one limiter per class, for accounts, and one per class for the tokens of bots. It counts what it
// refuses as a metric (prometheus.Collector).
type Set struct {
	limiters map[Class]*Limiter
	tokens   map[Class]*Limiter
	refused  *prometheus.CounterVec
}

// NewSet returns limiters for rules; now is the clock, nil for time.Now.
func NewSet(rules Rules, now func() time.Time) *Set {
	refused := prometheus.NewCounterVec(prometheus.CounterOpts{
		Name: "nacho_rate_limited_total",
		Help: "Requests this pod refused, or before sign-in held up, because their account, bot's token or IP address acted too often, by class of action.",
	}, []string{"class"})
	limiters := make(map[Class]*Limiter, len(rules))
	for class, rule := range rules {
		limiters[class] = New(rule, now)
		// Every class from the start: a rate over a counter that appears late misses its first increase.
		refused.WithLabelValues(string(class))
	}
	tokens := make(map[Class]*Limiter, len(rules))
	for class, rule := range rules.ForTokens() {
		tokens[class] = New(rule, now)
	}
	return &Set{limiters: limiters, tokens: tokens, refused: refused}
}

func (s *Set) Describe(ch chan<- *prometheus.Desc) { s.refused.Describe(ch) }

func (s *Set) Collect(ch chan<- prometheus.Metric) { s.refused.Collect(ch) }

// Allow takes one action of class for key, an account. A class without a rule is not limited.
func (s *Set) Allow(class Class, key string) (bool, time.Duration) {
	return s.allow(s.limiters, class, key)
}

// Return gives back an action of class that Allow took for key and that does not count after all.
func (s *Set) Return(class Class, key string) {
	if limiter, ok := s.limiters[class]; ok {
		limiter.Return(key)
	}
}

// AllowToken takes one action of class for key, a bot's token, in the buckets with half the burst.
func (s *Set) AllowToken(class Class, key string) (bool, time.Duration) {
	return s.allow(s.tokens, class, key)
}

func (s *Set) allow(limiters map[Class]*Limiter, class Class, key string) (bool, time.Duration) {
	limiter, ok := limiters[class]
	if !ok {
		return true, 0
	}
	allowed, wait := limiter.Allow(key)
	if !allowed {
		s.refused.WithLabelValues(string(class)).Inc()
	}
	return allowed, wait
}
